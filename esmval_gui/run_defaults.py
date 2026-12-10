"""Account-local submission defaults, independent of a browser or ARE URL."""
from __future__ import annotations

import json
import os
from pathlib import Path
import tempfile

from .remote import RemoteSettings


def read(state: Path) -> dict:
    path = state / "run-defaults.json"
    if not path.exists():
        return {}
    # Keep only explicitly saved fields; do not replace browser fallbacks with
    # model defaults when an administrator has provisioned a partial profile.
    value = RemoteSettings.model_validate_json(path.read_text(encoding="utf-8"))
    return value.model_dump(include=value.model_fields_set)


def save(state: Path, settings: RemoteSettings) -> dict:
    value = settings.model_dump(include=settings.model_fields_set)
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor, name = tempfile.mkstemp(prefix=".run-defaults-", dir=state)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            json.dump(value, stream, indent=2)
            stream.write("\n")
        os.replace(name, state / "run-defaults.json")
    finally:
        Path(name).unlink(missing_ok=True)
    return value
