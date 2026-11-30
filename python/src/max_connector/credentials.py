"""Where the command line keeps a machine credential: one file only its owner can read.

Trading Max keeps its credential in the operating system's credential store instead.
"""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import asdict
from pathlib import Path

from .device import MachineCredential


def default_credential_path() -> Path:
    """`$XDG_CONFIG_HOME/max-connector/machine-credential`, or the same under ~/.config."""
    config = Path(os.environ.get("XDG_CONFIG_HOME", ""))
    root = config if config.is_absolute() else Path.home() / ".config"
    return root / "max-connector" / "machine-credential"


def prepare_credential_file(path: Path) -> None:
    """Create the file's folder, private to its owner, and check the file can be written.

    The gateway hands over a credential only once, so check before asking for a code.
    """
    _private_folder(path.parent)
    if path.is_dir() or not os.access(path.parent, os.W_OK | os.X_OK):
        raise PermissionError(f"Cannot write a credential to {path}.")


def save_credential(credential: MachineCredential, path: Path | None = None) -> Path:
    """Replace the file in one step, readable only by its owner. Returns its path."""
    path = path or default_credential_path()
    _private_folder(path.parent)
    descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as file:
            os.fchmod(file.fileno(), 0o600)
            file.write(json.dumps(asdict(credential), indent=2) + "\n")
            file.flush()
            os.fsync(file.fileno())
        Path(temporary).replace(path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise
    return path


def load_credential(path: Path | None = None) -> MachineCredential | None:
    """The saved credential, or None if there is no file. ValueError if the file is not one."""
    path = path or default_credential_path()
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    try:
        saved = json.loads(text)
        return MachineCredential(saved["access_token"], saved["machine_id"], saved["link_uri"])
    except (KeyError, TypeError, ValueError):
        raise ValueError(f"{path} does not hold a machine credential.") from None


def _private_folder(folder: Path) -> None:
    """Create a missing folder that only its owner can open. Existing folders stay as they are."""
    if not folder.is_dir():
        folder.parent.mkdir(parents=True, exist_ok=True)
        folder.mkdir(mode=0o700, exist_ok=True)
        folder.chmod(0o700)
