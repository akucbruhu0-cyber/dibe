# /// script
# requires-python = ">=3.11"
# ///
"""Writes the update manifest DIBE reads: `latest.json` beside a release's downloads.

    uv run scripts/release/latest_json.py v1.5.0 <folder with the packages and their .sig files>
    uv run scripts/release/latest_json.py --self-test
"""

import json
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

REPOSITORY = "akucbruhu0-cyber/dibe"
# Each platform's updater package. The names the website links to are built from the same version.
PACKAGES = {
    "darwin-aarch64": "DIBE-{version}-macos-arm64.app.tar.gz",
    "darwin-x86_64": "DIBE-{version}-macos-intel.app.tar.gz",
    "windows-x86_64": "DIBE-{version}-windows-x64-setup.exe",
}


def manifest(tag: str, folder: Path, now: datetime) -> dict:
    version = tag.removeprefix("v")
    platforms = {}
    for platform, pattern in PACKAGES.items():
        name = pattern.format(version=version)
        signature = folder / f"{name}.sig"
        # A manifest naming a package that is missing or unsigned would break updating for everyone on it.
        if not (folder / name).is_file() or not signature.is_file() or not signature.read_text().strip():
            raise SystemExit(f"missing package or signature: {name}")
        platforms[platform] = {
            "signature": signature.read_text().strip(),
            "url": f"https://github.com/{REPOSITORY}/releases/download/{tag}/{name}",
        }
    return {"version": version, "pub_date": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "platforms": platforms}


def self_test() -> None:
    with tempfile.TemporaryDirectory() as temporary:
        folder = Path(temporary)
        for pattern in PACKAGES.values():
            name = pattern.format(version="1.5.0")
            (folder / name).write_bytes(b"x")
            (folder / f"{name}.sig").write_text(f"sig of {name}\n")
        result = manifest("v1.5.0", folder, datetime(2026, 11, 27, tzinfo=timezone.utc))
        assert result["version"] == "1.5.0" and result["pub_date"] == "2026-11-27T00:00:00Z"
        assert set(result["platforms"]) == set(PACKAGES)
        windows = result["platforms"]["windows-x86_64"]
        assert windows["url"].endswith("/releases/download/v1.5.0/DIBE-1.5.0-windows-x64-setup.exe")
        assert windows["signature"] == "sig of DIBE-1.5.0-windows-x64-setup.exe"
        (folder / "DIBE-1.5.0-macos-arm64.app.tar.gz.sig").write_text("  ")
        try:
            manifest("v1.5.0", folder, datetime.now(timezone.utc))
        except SystemExit:
            print("self-test passed")
            return
        raise AssertionError("an empty signature must be refused")


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        self_test()
    elif len(sys.argv) == 3:
        print(json.dumps(manifest(sys.argv[1], Path(sys.argv[2]), datetime.now(timezone.utc)), indent=2))
    else:
        raise SystemExit(__doc__)
