//! Leaves a note when the app dies, for the next launch to say so (`is_crashed_recently`): on a Rust
//! panic, which ends a release build at once, and on a crash in native code.
//!
//! The note says where it happened and never what the app was working on: a panic message can quote
//! the text it failed on, a transcript included, so only one that is fixed in the code is kept.

use std::any::Any;
use std::fmt::{Arguments, Display};
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const BUILD: &str = concat!("DIBE ", env!("CARGO_PKG_VERSION"), " ", env!("COMMIT_HASH"));

/// Where the note goes, known in advance: a crash is no time to look for a folder.
static NOTE: OnceLock<PathBuf> = OnceLock::new();

/// The note of a crash. Beside the settings and the logs, which are there at the next launch whatever
/// day that is.
pub fn note_path(config_dir: &Path) -> PathBuf {
    config_dir.join("crash.txt")
}

/// From here on, and for as long as the app runs, a panic or a crash leaves its note in `config_dir`.
pub fn watch(config_dir: &Path) {
    if NOTE.set(note_path(config_dir)).is_err() {
        return;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic| {
        let thread = std::thread::current();
        let line = describe_panic(thread.name(), panic.location(), panic.payload());
        note(format_args!("{line}"));
        tracing::error!("{line}");
        previous(panic);
    }));
    native::watch();
}

fn describe_panic(thread: Option<&str>, at: Option<impl Display>, payload: &dyn Any) -> String {
    let at = at.map_or_else(|| "an unknown place".to_string(), |at| at.to_string());
    let message = payload
        .downcast_ref::<&'static str>()
        .unwrap_or(&"(the message may hold the user's text, so it is left out)");
    format!("thread {} panicked at {at}: {message}", thread.unwrap_or("without a name"))
}

/// Adds a line to the note: the abort that follows a panic must not take the panic's away. Called from
/// a signal handler too, so it takes no lock and nothing from the heap.
fn note(line: Arguments) {
    let file = NOTE.get().map(|path| File::options().create(true).append(true).open(path));
    if let Some(Ok(mut file)) = file {
        let _ = writeln!(file, "{BUILD}: {line}");
    }
}

#[cfg(target_os = "macos")]
mod native {
    // Not with the `crash-handler` crate, as on the other systems: here it takes the Mach exceptions,
    // the programs the app starts (vibe-server, ffmpeg) inherit that, and one of those that crashes
    // would then hang for good instead of ending. A signal handler is not inherited.
    use std::ffi::c_int;

    /// `struct sigaction` of <sys/signal.h>.
    #[repr(C)]
    struct SigAction {
        handler: extern "C" fn(c_int),
        mask: u32,
        flags: c_int,
    }

    extern "C" {
        fn sigaction(signal: c_int, action: *const SigAction, previous: *mut SigAction) -> c_int;
    }

    /// On the thread's spare stack: its own may be what ran out.
    const SA_ONSTACK: c_int = 0x1;
    /// Once: when the handler is done the crash happens again, and ends the app the usual way, with
    /// the system's own crash report.
    const SA_RESETHAND: c_int = 0x4;
    /// SIGILL, SIGTRAP, SIGABRT, SIGFPE, SIGBUS and SIGSEGV.
    const CRASHES: [c_int; 6] = [4, 5, 6, 8, 10, 11];

    extern "C" fn on_signal(signal: c_int) {
        super::note(format_args!("crashed with signal {signal}"));
    }

    pub fn watch() {
        CRASHES.into_iter().for_each(catch);
    }

    pub fn catch(signal: c_int) {
        let action = SigAction {
            handler: on_signal,
            mask: 0,
            flags: SA_ONSTACK | SA_RESETHAND,
        };
        // SAFETY: `action` is laid out as the system wants it and is only read during the call; the
        // handler does nothing a signal handler may not.
        if unsafe { sigaction(signal, &action, std::ptr::null_mut()) } != 0 {
            tracing::error!("signal {signal} will leave no note: {}", std::io::Error::last_os_error());
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    use crash_handler::{make_crash_event, CrashContext, CrashEventResult, CrashHandler};

    pub fn watch() {
        // SAFETY: the handler only appends a line to a file.
        let on_crash = unsafe {
            make_crash_event(|crash: &CrashContext| {
                #[cfg(windows)]
                super::note(format_args!("crashed with exception {:#x}", crash.exception_code));
                #[cfg(target_os = "linux")]
                super::note(format_args!("crashed with signal {}", crash.siginfo.ssi_signo));
                CrashEventResult::Handled(true)
            })
        };
        match CrashHandler::attach(on_crash) {
            // Dropped, it would stop watching: it stays for as long as the app.
            Ok(handler) => std::mem::forget(handler),
            Err(error) => tracing::error!("a crash will leave no note: {error}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panic_is_described_without_what_it_quotes() {
        let fixed: Box<dyn Any> = Box::new("the slot is empty");
        let line = describe_panic(Some("wav-writer"), Some("src/a.rs:1:2"), fixed.as_ref());
        assert_eq!(line, "thread wav-writer panicked at src/a.rs:1:2: the slot is empty");

        // What slicing a transcript in the middle of a letter panics with.
        let quoting: Box<dyn Any> = Box::new("byte index 1 is not a char boundary of `סוד`".to_string());
        let line = describe_panic(None, None::<&str>, quoting.as_ref());
        assert!(!line.contains("סוד"), "{line}");
        assert!(
            line.starts_with("thread without a name panicked at an unknown place"),
            "{line}"
        );
    }

    /// The whole way of a crash on this system, with signals that do no harm: the default for
    /// SIGURG (16) and SIGWINCH (28) is to be ignored.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_signal_leaves_a_note_for_the_next_launch() {
        extern "C" {
            fn raise(signal: std::ffi::c_int) -> std::ffi::c_int;
        }
        let dir = std::env::temp_dir().join(format!("vibe-crash-{}", crate::ffmpeg::random_string(8)));
        std::fs::create_dir_all(&dir).expect("temp dir");
        NOTE.set(note_path(&dir)).expect("no other test sets it");
        for signal in [16, 28] {
            native::catch(signal);
            assert_eq!(unsafe { raise(signal) }, 0);
            // Caught once: the second time is the system's.
            assert_eq!(unsafe { raise(signal) }, 0);
        }

        let note = std::fs::read_to_string(note_path(&dir)).expect("a note");
        assert_eq!(
            note,
            format!("{BUILD}: crashed with signal 16\n{BUILD}: crashed with signal 28\n")
        );
        std::fs::remove_dir_all(dir).ok();
    }
}
