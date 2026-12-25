"""Checks that setup.py skips versions that already failed, and only those. Run: python3 test_failed_upgrade.py"""
import json
import sys
import tempfile
import time
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import setup  # noqa: E402

BROKEN = [("3.15", {"torch": "2.16.0", "idna": "3.10"}), ("3.14", {"torch": "2.16.0", "idna": "3.10"})]
MINOR_CHANGE = [(py, {**res, "idna": "3.11"}) for py, res in BROKEN]
NEW_TORCH = [(py, {**res, "torch": "2.16.1"}) for py, res in BROKEN]

with tempfile.TemporaryDirectory() as folder:
    setup.DATA = Path(folder)
    assert not setup.failed_recently("voice", BROKEN), "nothing has failed yet"

    setup.remember_failure("voice", BROKEN)
    assert setup.failed_recently("voice", BROKEN)
    assert setup.failed_recently("voice", MINOR_CHANGE), "a dependency outside KEY_PACKAGES waits for RETRY_DAYS"
    assert not setup.failed_recently("voice", NEW_TORCH), "a new key release is tried at once"
    assert not setup.failed_recently("voice", BROKEN[:1]), "a different set of Pythons is tried at once"
    assert not setup.failed_recently("render", BROKEN), "each stack is remembered on its own"

    file = setup.DATA / "failed.json"
    failures = json.loads(file.read_text())
    failures["voice"]["time"] = time.time() - (setup.RETRY_DAYS + 1) * 86400
    file.write_text(json.dumps(failures))
    assert not setup.failed_recently("voice", BROKEN), "the wait ends after RETRY_DAYS"
print("ok")
