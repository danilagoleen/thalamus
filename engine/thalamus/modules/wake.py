"""THALAMUS module (Class 2): Wake Pulse & Pluggable Wake Dispatcher.

Portable extraction of the wake-pulse liveness mechanism and notification
wake routing, using an injectable `pulse_dir` (default `~/.thalamus/wake`)
and pluggable transport callbacks — zero hardcoded tmux launch scripts or
local machine paths.
"""

from __future__ import annotations

import json
import os
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from ..core.ports import EnginePorts

PULSE_FRESH_SECONDS = 60.0
ROLE_NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_.-]{0,31}$")
_REQUIRED_FIELDS = ("role", "mechanism", "client", "ts")

_ARMED_REQUIRED_FIELDS = ("role", "pid", "conversation_id", "started_at")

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


@dataclass(frozen=True)
class ArmedStamp:
    """An idle client's own watcher process (`armed|dead|missing|broken`)."""

    status: str
    path: Path
    pid: Optional[int] = None
    conversation_id: str = ""
    started_at: Optional[float] = None
    error: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        fields = {
            "status": self.status,
            "path": str(self.path),
            "pid": self.pid,
            "conversation_id": self.conversation_id,
            "started_at": self.started_at,
            "error": self.error,
        }
        return {k: v for k, v in fields.items() if v not in (None, "")}


def inbox_signal_path(role: str, data_dir: Path) -> Path:
    return Path(data_dir) / "wake_signals" / f"{role}.signal"


def armed_stamp_path(role: str, data_dir: Path) -> Path:
    return Path(data_dir) / "wake_armed" / f"{role}.json"


def touch_inbox_signal(role: str, notif_id: str, data_dir: Path) -> Optional[Path]:
    """Replace the role's signal file so a blocked watcher wakes without polling.

    It lies beside the board DB: a sandboxed watcher can reach it, and a test
    board never touches the live one. None when it could not be written.
    """
    if not ROLE_NAME_RE.match(role or ""):
        return None
    path = inbox_signal_path(role, data_dir)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_text(
            json.dumps({"role": role, "notification_id": notif_id, "ts": time.time()}),
            encoding="utf-8",
        )
        os.replace(tmp, path)
    except OSError:
        return None
    return path


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except PermissionError:
        return True
    except (OSError, OverflowError):
        return False
    return True


def read_armed_stamp(
    role: str,
    data_dir: Path,
    *,
    pid_alive: Callable[[int], bool] = _pid_alive,
) -> ArmedStamp:
    """Read a role's self-wake stamp. Fail-loud: a corrupt file is `broken`."""
    path = armed_stamp_path(role, data_dir)
    if not ROLE_NAME_RE.match(role or ""):
        return ArmedStamp("missing", path)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return ArmedStamp("missing", path)
    except (OSError, ValueError) as exc:
        return ArmedStamp("broken", path, error=str(exc) or type(exc).__name__)
    if not isinstance(data, dict):
        return ArmedStamp("broken", path, error="stamp root is not a JSON object")
    missing = [f for f in _ARMED_REQUIRED_FIELDS if f not in data]
    if missing:
        return ArmedStamp("broken", path, error=f"missing fields: {', '.join(missing)}")
    pid, started = data["pid"], data["started_at"]
    problem = None
    if data["role"] != role:
        problem = f"role mismatch in stamp: got '{data['role']}', expected '{role}'"
    elif type(pid) is not int or pid <= 0:
        problem = "pid is not a positive integer"
    elif isinstance(started, bool) or not isinstance(started, (int, float)):
        problem = "started_at is not numeric"
    elif not isinstance(data["conversation_id"], str):
        problem = "conversation_id is not a string"
    if problem:
        return ArmedStamp("broken", path, error=problem)
    return ArmedStamp(
        "armed" if pid_alive(pid) else "dead",
        path,
        pid=pid,
        conversation_id=data["conversation_id"],
        started_at=float(started),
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
        # Set by record_signal, which notify calls just before the bounce check.
        self.data_dir: Optional[Path] = None
        self._transports: Dict[str, WakeTransport] = {}
        self.signals_log: List[Dict[str, Any]] = []

    def register_transport(self, name: str, callback: WakeTransport) -> None:
        self._transports[str(name).strip()] = callback

    def record_signal(self, payload: Dict[str, Any]) -> None:
        self.signals_log.append(dict(payload))
        board_db = payload.get("board_db")
        if board_db:
            self.data_dir = Path(board_db).parent
            touch_inbox_signal(
                str(payload.get("target_role") or ""),
                str(payload.get("notification_id") or ""),
                self.data_dir,
            )

    def _armed(self, role: str) -> Optional[ArmedStamp]:
        return read_armed_stamp(role, self.data_dir) if self.data_dir else None

    def notify_result(self, target_role: str, notif_id: str) -> Dict[str, Any]:
        """Successful notify answer that names what will wake the addressee."""
        out: Dict[str, Any] = {
            "success": True,
            "notification_id": notif_id,
            "target_role": target_role,
        }
        armed = self._armed(target_role)
        if armed is not None and armed.status == "armed":
            return {**out, "delivery": "delivered, self-wake armed", "self_wake": armed.to_dict()}
        pulse = read_pulse(
            target_role, pulse_dir=self.pulse_dir, fresh_seconds=self.fresh_seconds
        )
        if pulse.status == "fresh":
            out["delivery"] = f"delivered, woken by {pulse.mechanism}"
        return out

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
        armed = self._armed(target_role)
        if pulse.status == "fresh" or (armed is not None and armed.status == "armed"):
            return None
        reason = pulse.error or f"wake pulse {pulse.status} ({pulse.path})"
        stale_watcher = armed is not None and armed.status in ("dead", "broken")
        if stale_watcher:
            reason += f"; self-wake stamp {armed.status} ({armed.path})"
        return {
            **({"self_wake": armed.to_dict()} if stale_watcher else {}),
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
        if ports.on_notify_result is None:
            ports.on_notify_result = self.notify_result
        return ports


def wake_manifest_entry(dispatcher: Optional[WakeDispatcher] = None) -> Dict[str, Any]:
    return {
        "module": "wake",
        "layer": "thalamus_module",
        "optional": True,
        "enabled": dispatcher is not None,
        "transports": sorted(dispatcher._transports.keys()) if dispatcher is not None else [],
        "ports_wired": ["on_wake", "on_check_bounce", "on_notify_signal", "on_notify_result"],
    }


__all__ = [
    "ArmedStamp",
    "armed_stamp_path",
    "inbox_signal_path",
    "read_armed_stamp",
    "touch_inbox_signal",
    "PULSE_FRESH_SECONDS",
    "WakeDispatcher",
    "WakePulse",
    "default_pulse_dir",
    "pulse_path",
    "read_pulse",
    "wake_manifest_entry",
    "write_pulse",
]
