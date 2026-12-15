"""THALAMUS module (Class 2): Wake Pulse & Pluggable Wake Dispatcher.

Portable extraction of the wake-pulse liveness mechanism and notification
wake routing, using an injectable `pulse_dir` (default `~/.thalamus/wake`)
and pluggable transport callbacks — zero hardcoded tmux launch scripts or
local machine paths.
"""

from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from ..core.ports import EnginePorts

PULSE_FRESH_SECONDS = 60.0
ROLE_NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_.-]{0,31}$")
_REQUIRED_FIELDS = ("role", "mechanism", "client", "ts")

WakeTransport = Callable[[str, str], bool]
"""Transport callback `(target_role, message) -> delivered_bool`."""


@dataclass(frozen=True)
class WakePulse:
    """Liveness snapshot for a role's wake mechanism (`fresh|stale|missing|broken`)."""

    status: str
    path: Path
    mechanism: Optional[str] = None
    client: Optional[str] = None
    age_seconds: Optional[float] = None
    error: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "status": self.status,
            "path": str(self.path),
            "mechanism": self.mechanism,
            "client": self.client,
            "age_seconds": self.age_seconds,
            "error": self.error,
        }


def default_pulse_dir() -> Path:
    return Path.home() / ".thalamus" / "wake"


def pulse_path(role: str, *, pulse_dir: Optional[Path] = None) -> Path:
    base = Path(pulse_dir) if pulse_dir is not None else default_pulse_dir()
    return base / f"{role}.json"


def write_pulse(
    role: str,
    *,
    mechanism: str,
    client: str,
    pulse_dir: Optional[Path] = None,
    pid: Optional[int] = None,
    cwd: str = "",
    now: Optional[float] = None,
) -> Path:
    """Write a wake pulse file atomically (tmp + replace)."""
    if not ROLE_NAME_RE.match(role or ""):
        raise ValueError(f"Invalid role name for wake pulse: {role!r}")
    if not str(mechanism or "").strip():
        raise ValueError("mechanism must be non-empty")
    path = pulse_path(role, pulse_dir=pulse_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "role": role,
        "mechanism": str(mechanism).strip(),
        "client": str(client or "unknown").strip(),
        "pid": pid,
        "cwd": cwd,
        "ts": time.time() if now is None else float(now),
    }
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload), encoding="utf-8")
    tmp.replace(path)
    return path


def read_pulse(
    role: str,
    *,
    pulse_dir: Optional[Path] = None,
    now: Optional[float] = None,
    fresh_seconds: float = PULSE_FRESH_SECONDS,
) -> WakePulse:
    """Read a role's wake pulse. Fail-loud: corrupt files report `status='broken'`."""
    path = pulse_path(role, pulse_dir=pulse_dir)
    if not ROLE_NAME_RE.match(role or ""):
        return WakePulse("missing", path)
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return WakePulse("missing", path)
    except OSError as exc:
        return WakePulse("broken", path, error=str(exc) or type(exc).__name__)

    try:
        data = json.loads(raw)
    except ValueError as exc:
        return WakePulse("broken", path, error=f"invalid JSON ({exc})")
    if not isinstance(data, dict):
        return WakePulse("broken", path, error="pulse root is not a JSON object")

    missing = [f for f in _REQUIRED_FIELDS if f not in data]
    if missing:
        return WakePulse("broken", path, error=f"missing fields: {', '.join(missing)}")
    ts = data["ts"]
    if isinstance(ts, bool) or not isinstance(ts, (int, float)):
        return WakePulse("broken", path, error="ts is not numeric")
    if data["role"] != role:
        return WakePulse(
            "broken",
            path,
            error=f"role mismatch in pulse: got '{data['role']}', expected '{role}'",
        )
    mechanism = str(data["mechanism"] or "").strip()
    if not mechanism:
        return WakePulse("broken", path, error="empty mechanism")

    clock = time.time() if now is None else float(now)
    age = max(0.0, clock - float(ts))
    status = "fresh" if age <= fresh_seconds else "stale"
    return WakePulse(
        status=status,
        path=path,
        mechanism=mechanism,
        client=str(data.get("client") or ""),
        age_seconds=round(age, 3),
    )


class WakeDispatcher:
    """Pluggable wake & bounce dispatcher wired into `EnginePorts`."""

    def __init__(
        self,
        *,
        pulse_dir: Optional[Path] = None,
        fresh_seconds: float = PULSE_FRESH_SECONDS,
    ) -> None:
        self.pulse_dir = Path(pulse_dir) if pulse_dir is not None else default_pulse_dir()
        self.fresh_seconds = float(fresh_seconds)
        self._transports: Dict[str, WakeTransport] = {}
        self.signals_log: List[Dict[str, Any]] = []

    def register_transport(self, name: str, callback: WakeTransport) -> None:
        self._transports[str(name).strip()] = callback

    def record_signal(self, payload: Dict[str, Any]) -> None:
        self.signals_log.append(dict(payload))

    def dispatch_wake(self, target_role: str, message: str) -> List[str]:
        """Try registered transports in insertion order; return names that delivered."""
        delivered: List[str] = []
        for name, cb in self._transports.items():
            if cb(target_role, message):
                delivered.append(name)
        return delivered

    def check_bounce(
        self,
        target_role: str,
        source_role: str,
        message: str,
        *,
        now: Optional[float] = None,
    ) -> Optional[Dict[str, Any]]:
        """Return None if role has a fresh wake pulse; else return an honest BOUNCE dict."""
        pulse = read_pulse(
            target_role,
            pulse_dir=self.pulse_dir,
            now=now,
            fresh_seconds=self.fresh_seconds,
        )
        if pulse.status == "fresh":
            return None
        reason = pulse.error or f"wake pulse {pulse.status} ({pulse.path})"
        return {
            "bounced": True,
            "target_role": target_role,
            "source_role": source_role,
            "pulse_status": pulse.status,
            "reason": reason,
        }

    def wire_ports(self, ports: EnginePorts) -> EnginePorts:
        if ports.on_wake is None:
            ports.on_wake = lambda target, msg: self.dispatch_wake(target, msg)
        if ports.on_check_bounce is None:
            ports.on_check_bounce = self.check_bounce
        if ports.on_notify_signal is None:
            ports.on_notify_signal = self.record_signal
        return ports


def wake_manifest_entry(dispatcher: Optional[WakeDispatcher] = None) -> Dict[str, Any]:
    return {
        "module": "wake",
        "layer": "thalamus_module",
        "optional": True,
        "enabled": dispatcher is not None,
        "transports": sorted(dispatcher._transports.keys()) if dispatcher is not None else [],
        "ports_wired": ["on_wake", "on_check_bounce", "on_notify_signal"],
    }


__all__ = [
    "PULSE_FRESH_SECONDS",
    "WakeDispatcher",
    "WakePulse",
    "default_pulse_dir",
    "pulse_path",
    "read_pulse",
    "wake_manifest_entry",
    "write_pulse",
]
