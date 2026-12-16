#!/usr/bin/env python3
"""Rebuild the warnet-management-system files from the warnet-backup/*.b64
archive stored in this repository.

How to use (after cloning or downloading this repository):
    python restore.py            -> extracts into the current folder
    python restore.py D:\\somewhere -> extracts into that folder

The checksum is verified before extracting, so a broken download is
reported instead of silently writing half the files.
"""
import base64
import hashlib
import io
import pathlib
import sys
import tarfile


def main() -> int:
    here = pathlib.Path(__file__).resolve().parent
    parts_dir = here / "warnet-backup"
    parts = sorted(parts_dir.glob("warnet-backup.*.b64"))
    if not parts:
        print("No warnet-backup.*.b64 files found next to restore.py.")
        print("Run this inside a clone/download of the backup repository.")
        return 1

    blob = b"".join(p.read_bytes() for p in parts)
    data = base64.b64decode(blob)  # newlines in the parts are ignored

    checksum_file = parts_dir / "warnet-backup.sha256"
    if checksum_file.exists():
        expected = checksum_file.read_text().split()[0].strip().lower()
        got = hashlib.sha256(data).hexdigest()
        if got != expected:
            print("CHECKSUM MISMATCH - the downloaded archive is corrupted.")
            print(f"  expected: {expected}")
            print(f"  got:      {got}")
            print("Re-download or re-clone this repository and try again.")
            return 1
        print(f"[ok] checksum matches ({got[:16]}...)")

    target = pathlib.Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else here
    target.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:xz") as tf:
        try:
            tf.extractall(target, filter="data")
        except TypeError:  # Python < 3.12 has no filter argument
            tf.extractall(target)
        count = sum(1 for m in tf.getmembers() if m.isfile())

    print(f"[ok] restored {count} files into: {target}")
    print("Next: open the folder and run START-HERE.bat (Windows) or setup.sh (Linux).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
