#!/usr/bin/env python3
"""Set OpenWhispr localStorage preferences.

OpenWhispr keeps its settings in Chromium's localStorage (LevelDB) and exposes
no settings file, so the only way to manage them declaratively is to write the
keys directly. Chromium holds the database lock while the app runs, hence the
skip when it is open: run the switch again with the app quit.

Format: key `_<origin>\\x00\\x01<name>`, value `\\x01<string>` (0x01 is
Chromium's "utf8 string" marker).
"""

import os
import subprocess
import sys

import plyvel

ORIGIN = b"_file://"  # every app window loads from file://, so one shared origin
STRING = b"\x01"


def app_running():
    return subprocess.run(["/usr/bin/pgrep", "-x", "OpenWhispr"], capture_output=True).returncode == 0


def main():
    if len(sys.argv) < 3:
        sys.exit("usage: set-prefs.py <leveldb-dir> key=value ...")
    db_dir, pairs = sys.argv[1], sys.argv[2:]

    if app_running():
        print("openwhispr: app is running, preferences left as they are (quit it, switch again)")
        return
    if not os.path.isdir(db_dir):
        print("openwhispr: no localStorage yet (app never launched), nothing to set")
        return

    try:
        db = plyvel.DB(db_dir)
    except plyvel.Error as error:
        print(f"openwhispr: could not open localStorage ({error}), preferences not set")
        return

    try:
        for pair in pairs:
            key, _, value = pair.partition("=")
            full_key = ORIGIN + b"\x00\x01" + key.encode()
            encoded = STRING + value.encode()
            if db.get(full_key) != encoded:
                db.put(full_key, encoded)
                print(f"openwhispr: {key}={value}")
    finally:
        db.close()


if __name__ == "__main__":
    main()
