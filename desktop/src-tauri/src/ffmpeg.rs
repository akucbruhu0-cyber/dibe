use chrono::Local;
use eyre::{bail, Context, ContextCompat, Result};
use rand::distr::Alphanumeric;
use rand::Rng;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use which::which;

pub fn get_local_time() -> String {
    let now = Local::now();
    now.format("%Y-%m-%d %H-%M-%S").to_string()
}

pub fn random_string(length: usize) -> String {
    rand::rng().sample_iter(&Alphanumeric).take(length).map(char::from).collect()
}

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(not(windows))]
const EXECUTABLE_NAME: &str = "ffmpeg";

#[cfg(windows)]
const EXECUTABLE_NAME: &str = "ffmpeg.exe";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub fn get_vibe_temp_folder() -> PathBuf {
    use chrono::Local;
    let current_datetime = Local::now();
    let formatted_datetime = current_datetime.format("%Y-%m-%d").to_string();
    let dir = std::env::temp_dir().join(format!("dibe_temp_{}", formatted_datetime));
    if std::fs::create_dir_all(&dir).is_ok() {
        return dir;
    }
    std::env::temp_dir()
}

pub fn find_ffmpeg_path() -> Option<PathBuf> {
    if let Ok(path) = which(EXECUTABLE_NAME) {
        return Some(path);
    }

    let cwd = std::env::current_dir().ok()?;
    let ffmpeg_in_cwd = cwd.join(EXECUTABLE_NAME);
    if ffmpeg_in_cwd.is_file() && ffmpeg_in_cwd.exists() {
        return Some(ffmpeg_in_cwd);
    }

    if let Ok(exe_path) = std::env::current_exe() {
        let exe_folder = exe_path.parent()?;
        let ffmpeg_in_exe_folder = exe_folder.join(EXECUTABLE_NAME);
        if ffmpeg_in_exe_folder.exists() {
            return Some(ffmpeg_in_exe_folder);
        }
        #[cfg(target_os = "macos")]
        {
            let resources_folder = exe_folder.join("../Resources");
            let ffmpeg_in_resources = resources_folder.join(EXECUTABLE_NAME);
            if ffmpeg_in_resources.exists() {
                return Some(ffmpeg_in_resources);
            }
        }
    }

    None
}

/// ffmpeg, set to overwrite its output and to print errors only. Nothing on its command line comes
/// from a list file, so a path may hold spaces, quotes or Hebrew.
fn ffmpeg() -> Result<Command> {
    let ffmpeg_path = find_ffmpeg_path().context("ffmpeg not found")?;
    tracing::debug!("ffmpeg path is {}", ffmpeg_path.display());
    let mut cmd = Command::new(ffmpeg_path);
    cmd.args(["-hide_banner", "-y", "-loglevel", "error"]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    Ok(cmd)
}

/// Runs `cmd` to its end; what it printed is in the error when it fails.
fn run(mut cmd: Command) -> Result<()> {
    tracing::debug!("cmd: {:?}", cmd);
    // `output` reads the pipes while it waits: a program that fills one nobody reads never ends.
    let output = cmd.stdin(Stdio::null()).output()?;
    if !output.status.success() {
        let printed = String::from_utf8_lossy(&output.stderr);
        let reason: String = printed.trim().chars().take(1000).collect();
        bail!("{} ({}) args: {:?}", reason, output.status, cmd.get_args());
    }
    Ok(())
}

pub fn normalize(input: PathBuf, output: PathBuf, additional_ffmpeg_args: Option<Vec<String>>) -> Result<()> {
    let mut cmd = ffmpeg()?;
    cmd.arg("-i").arg(&input);
    cmd.args(["-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le"]);
    cmd.args(additional_ffmpeg_args.unwrap_or_default());
    cmd.arg(&output);
    run(cmd).context("unable to convert file")?;

    if !output.exists() {
        bail!("seems like ffmpeg failed for some reason. output not exists");
    }
    Ok(())
}

/// The filter graph that joins each device's parts end to end (`parts` files per device, the inputs
/// in that order) and mixes the devices.
fn mix_graph(parts: &[usize]) -> String {
    let (mut chains, mut devices, mut next_input) = (Vec::new(), String::new(), 0);
    for (device, &count) in parts.iter().enumerate() {
        let inputs: String = (next_input..next_input + count).map(|input| format!("[{input}:a]")).collect();
        next_input += count;
        if count == 1 {
            devices += &inputs;
        } else {
            chains.push(format!("{inputs}concat=n={count}:v=0:a=1[d{device}]"));
            devices += &format!("[d{device}]");
        }
    }
    let mix = match parts.len() {
        1 => "anull".to_string(),
        // amix averages by default, which costs 6 dB on a two-input mix, and `-ac 2` used to
        // add another 3 dB of mono->stereo rematrix on top -- 9 dB thrown away on every
        // recording that had system audio selected. Sum instead, and let normalize() do the
        // single downmix to mono rather than producing stereo here just to collapse it later.
        // Summing can clip when the mic and the meeting are both loud, so cap the peaks.
        count => format!("amix=inputs={count}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.97"),
    };
    chains.push(format!("{devices}{mix}"));
    chains.join(";")
}

/// Makes one WAV, `dst`, of a recording: every device's files joined in order, the devices mixed.
pub fn merge_wav_files(devices: &[Vec<PathBuf>], dst: &Path) -> Result<()> {
    let mut cmd = ffmpeg()?;
    for file in devices.iter().flatten() {
        cmd.arg("-i").arg(file);
    }
    let parts: Vec<usize> = devices.iter().map(Vec::len).collect();
    cmd.arg("-filter_complex").arg(mix_graph(&parts));
    // A WAV ends at 4 GiB, about 6 h of what comes out here; RF64 is what ffmpeg reads back beyond it.
    cmd.args(["-rf64", "auto"]).arg(dst);
    run(cmd).context("unable to merge files")?;

    if !dst.exists() {
        bail!("ffmpeg merged the files into nothing");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_chatty_ffmpeg_is_read_while_it_runs_and_its_error_is_cut_between_letters() {
        // More than a pipe holds (64 KiB): nobody reading it leaves the program stuck in a write.
        let mut chatty = Command::new("sh");
        chatty.args([
            "-c",
            "printf 'a' >&2; i=0; while [ $i -lt 9000 ]; do printf 'שגיאה ' >&2; i=$((i+1)); done; exit 1",
        ]);
        let (done, finished) = std::sync::mpsc::channel();
        std::thread::spawn(move || done.send(run(chatty).expect_err("exit code 1").to_string()));

        let error = finished
            .recv_timeout(std::time::Duration::from_secs(20))
            .expect("never came back");

        assert!(error.contains("שגיאה"), "{error}");
        assert!(!error.contains('\u{fffd}'), "a letter was cut in half: {error}");
        assert!(error.chars().count() < 1_500, "the whole output is no message");
    }

    #[test]
    fn a_failed_merge_says_why() {
        let dir = std::env::temp_dir().join(format!("vibe-merge-why-{}", random_string(8)));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let broken = dir.join("broken.wav");
        std::fs::write(&broken, "not audio").expect("write");

        let error = merge_wav_files(&[vec![broken.clone()], vec![broken]], &dir.join("out.wav")).expect_err("not audio");

        assert!(format!("{error:#}").contains("Invalid data"), "{error:#}");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_devices_parts_are_joined_before_the_devices_are_mixed() {
        assert_eq!(mix_graph(&[2]), "[0:a][1:a]concat=n=2:v=0:a=1[d0];[d0]anull");
        assert!(mix_graph(&[1, 1]).starts_with("[0:a][1:a]amix=inputs=2:"));
        assert!(mix_graph(&[1, 3]).starts_with("[1:a][2:a][3:a]concat=n=3:v=0:a=1[d1];[0:a][d1]amix=inputs=2:"));
    }
}
