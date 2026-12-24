"""THALAMUS core: one reading of a query for the board's search actions.

Ported from vetka_live_03 main `src/thalamus/core/search_query.py` (d51f74281).
"Eta" may be a callsign or a word: results stay the literal answer, and the
other reading comes beside it in `clusters`. `role:` and `word:` force one.
eta.py and eval_delta are identifiers, never a request for Eta or Delta.

Callsigns come from `EnginePorts.valid_roles_provider`, spoken aliases (a local
setting) from `EnginePorts.role_alias_provider(token, domain) -> {domain: callsign}`.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

_TOKEN = re.compile(r"(?:[\w.-]+/)+[\w.-]+|\w+(?:\.\w+)*", re.UNICODE)
_CAMEL_CASE = re.compile(r"[a-z0-9][A-Z][a-z]")
_DIRECTIVE = re.compile(r"^(role|word):\s*", re.IGNORECASE)
_FTS_OPERATORS = {"AND", "OR", "NOT"}
_ROLE_FIELDS = ("assigned_to", "created_by", "report_to", "owner_agent", "role")


@dataclass(frozen=True)
class RoleTerm:
    callsign: str
    domains: Tuple[str, ...] = ()


@dataclass(frozen=True)
class SearchQuery:
    raw: str
    mode: str  # "auto" | "role" | "word"
    text: str
    role_topic: str
    roles: Tuple[RoleTerm, ...]
    identifiers: Tuple[str, ...]
    words: Tuple[str, ...]

    def interpretation(self) -> Dict[str, Any]:
        roles = list(dict.fromkeys(term.callsign for term in self.roles))
        if self.mode == "role":
            summary = f"Role {roles[0]} explicitly requested"
        elif roles:
            summary = (
                f"Read as role {', '.join(roles)}; literal matches are listed separately"
            )
        elif self.mode == "word":
            summary = "Literal reading explicitly requested"
        else:
            summary = "Text or code search"
        return {
            "mode": self.mode,
            "text_query": self.text,
            "roles": roles,
            "role_terms": [
                {"role": t.callsign, "domains": list(t.domains)} for t in self.roles
            ],
            "identifiers": list(self.identifiers),
            "words": list(self.words),
            "summary": summary,
        }


def _role_term(
    token: str, domain: str, callsigns: Dict[str, str], aliases: Any
) -> Optional[RoleTerm]:
    key = token.casefold()
    if key in callsigns:
        return RoleTerm(callsigns[key])
    targets = (aliases(key, domain) or {}) if aliases is not None else {}
    if len(set(targets.values())) == 1:
        callsign = callsigns.get(next(iter(targets.values())).casefold())
        if callsign:
            return RoleTerm(callsign, tuple(sorted(targets)))
    return None


def _is_identifier(token: str) -> bool:
    return any(char in token for char in "._/") or bool(_CAMEL_CASE.search(token))


def parse(board: Any, query: str, domain: str = "") -> SearchQuery:
    """Read a query. Raises ValueError on an empty or unknown directive value."""
    raw = query.strip()
    domain = (domain or "").strip().casefold()
    directive = _DIRECTIVE.match(raw)
    mode = directive.group(1).lower() if directive else "auto"
    body = raw[directive.end():].strip() if directive else raw
    if directive and not body:
        raise ValueError(f"{mode}: requires a value")
    ports = getattr(board, "ports", None)
    provider = getattr(ports, "valid_roles_provider", None)
    aliases = getattr(ports, "role_alias_provider", None)
    names = provider() if provider is not None and mode != "word" else []
    callsigns = {name.casefold(): name for name in names or []}
    roles: List[RoleTerm] = []
    topic = body
    if mode == "role":
        token, *rest = body.split(maxsplit=1)
        role = _role_term(token, domain, callsigns, aliases)
        if not role:
            raise ValueError(f"unknown role {token!r} for role: query")
        roles, topic = [role], rest[0] if rest else ""
    identifiers: List[str] = []
    words: List[str] = []
    topic_terms: List[str] = []
    for token in _TOKEN.findall(topic):
        if token in _FTS_OPERATORS:
            continue
        if _is_identifier(token):
            identifiers.append(token)
        else:
            role = _role_term(token, domain, callsigns, aliases) if mode == "auto" else None
            if role:
                roles.append(role)
                continue
            words.append(token)
        topic_terms.append(token)
    return SearchQuery(
        raw,
        mode,
        "" if mode == "role" else body,
        topic if mode == "role" else " ".join(topic_terms),
        tuple(dict.fromkeys(roles)),
        tuple(dict.fromkeys(identifiers)),
        tuple(dict.fromkeys(words)),
    )


def _matched_fields(task: Dict[str, Any], callsign: str) -> List[str]:
    expected = callsign.casefold()
    fields = []
    for field in _ROLE_FIELDS:
        value = task.get(field)
        if field == "report_to" and not isinstance(value, list):
            value = str(value or "").split(",")
        entries = value if isinstance(value, list) else [value]
        if any(isinstance(e, str) and e.strip().casefold() == expected for e in entries):
            fields.append(field)
    return fields


def exact_code_matches(board: Any, query: SearchQuery, limit: int) -> List[Dict[str, Any]]:
    """FTS5 splits punctuation, so use it for candidates and check the spelling."""
    patterns = []
    for token in query.identifiers:
        # A module name may appear in a dotted reference; a requested filename
        # must not match a file with an extra suffix.
        suffix = r"(?![\w./])" if "." in token or "/" in token else r"(?!\w)"
        patterns.append(re.compile(r"(?<!\w)" + re.escape(token) + suffix, re.IGNORECASE))
    phrases = [re.sub(r"[^\w]|_", " ", token).strip() for token in query.identifiers]
    search = " ".join([*(f'"{p}"' for p in phrases), *query.words])
    results = []
    for hit in board.search_fts(search, -1):
        task = board._load_task(hit["task_id"]) or {}
        texts = [
            str(task.get(key) or "")
            for key in ("title", "description", "commit_message", "tags")
        ]
        if all(any(p.search(text) for text in texts) for p in patterns):
            results.append(hit)
    return results if limit < 0 else results[:limit]


def role_clusters(
    board: Any, query: SearchQuery, arguments: Dict[str, Any], limit: int
) -> List[Dict[str, Any]]:
    """Tasks each named role holds, made, owns or receives reports on."""
    if not query.roles:
        return []
    project = str(arguments.get("project_id") or "")
    status = str(arguments.get("filter_status") or "")
    domain = str(arguments.get("domain") or "")
    columns = ("id", "title", "status", "domain", *_ROLE_FIELDS)
    # Current ownership comes from SQLite: other processes assign tasks too.
    scoped: Dict[str, Dict[str, Any]] = {}
    for row in board.db.execute(
        """
        SELECT id, title, status, domain, assigned_to, created_by,
               json_extract(meta, '$.report_to'), json_extract(meta, '$.owner_agent'),
               json_extract(meta, '$.role')
        FROM (
            SELECT *, CASE WHEN json_valid(extra) THEN extra ELSE '{}' END AS meta FROM tasks
        )
        WHERE id != ? AND (? = '' OR project_id = ? COLLATE NOCASE)
          AND (? = '' OR status = ?) AND (? = '' OR domain = ? COLLATE NOCASE)
        ORDER BY created_at DESC, id DESC
        """,
        (str(arguments.get("task_id") or ""), project, project, status, status, domain, domain),
    ):
        task = dict(zip(columns, row))
        report_to = task["report_to"]
        if isinstance(report_to, str) and report_to.startswith("["):
            try:
                task["report_to"] = json.loads(report_to)
            except ValueError:
                pass
        scoped[task["id"]] = task
    if query.role_topic:
        lexical = (
            exact_code_matches(board, query, -1)
            if query.identifiers
            else board.search_fts(query.role_topic, -1)
        )
        candidates = [scoped[h["task_id"]] for h in lexical if h["task_id"] in scoped]
    else:
        candidates = list(scoped.values())
    clusters = []
    for role in query.roles:
        results = []
        for task in candidates:
            if role.domains and (task.get("domain") or "").casefold() not in role.domains:
                continue
            fields = _matched_fields(task, role.callsign)
            if fields:
                results.append(
                    {"task_id": task["id"], "title": task["title"],
                     "status": task.get("status") or "", "matched_fields": fields}
                )
        clusters.append(
            {"role": role.callsign, "count": len(results), "results": results[: max(0, limit)]}
        )
    return clusters


def _read(board: Any, arguments: Dict[str, Any], key: str) -> SearchQuery:
    value = str(arguments.get(key) or "")
    if not value.strip():
        raise ValueError(f"{key} is required for {arguments.get('action')}")
    return parse(board, value, str(arguments.get("domain") or ""))


def _annotate(
    result: Dict[str, Any], query: SearchQuery, roles: List[Any], text: List[Any]
) -> Dict[str, Any]:
    return {
        **result,
        "interpretation": query.interpretation(),
        "clusters": {"role_tasks": roles, "text_matches": text},
    }


def fts_door(board: Any, arguments: Dict[str, Any]) -> Dict[str, Any]:
    try:
        query = _read(board, arguments, "query")
    except ValueError as exc:
        return {"success": False, "error": str(exc)}
    limit = int(arguments.get("limit", 20))
    roles = role_clusters(board, query, arguments, limit)
    if query.mode == "role":
        hits, text = roles[0]["results"], []
    else:
        literal = board.search_fts(query.text, limit)
        text = exact_code_matches(board, query, limit) if query.identifiers else literal
        hits = text if query.mode == "word" else literal
    return _annotate(
        {"success": True, "results": hits, "count": len(hits), "query": arguments["query"]},
        query, roles, text,
    )


def semantic_door(board: Any, arguments: Dict[str, Any]) -> Dict[str, Any]:
    try:
        query = _read(board, arguments, "query")
    except ValueError as exc:
        return {"success": False, "error": str(exc)}
    limit = min(int(arguments.get("limit", 10)), 50)
    roles = role_clusters(board, query, arguments, limit)
    diag: Dict[str, Any] = {}
    if query.mode == "role":
        diag = {"participated": False, "status": "role_only", "candidates": 0,
                "provider": None, "elapsed_ms": 0}
        hits, text = roles[0]["results"], []
    else:
        options = {}
        if arguments.get("min_score") is not None:
            options["min_score"] = float(arguments["min_score"])
        hits = text = board.search_semantic(
            query.text,
            limit=limit,
            exclude_task_id=arguments.get("task_id"),
            filter_status=arguments.get("filter_status"),
            filter_project_id=arguments.get("project_id"),
            diagnostics=diag,
            **options,
        )["rows"]
    return _annotate(
        {"success": True, "results": hits, "count": len(hits),
         "query": arguments["query"], "semantic": diag},
        query, roles, text,
    )


def precheck_door(board: Any, arguments: Dict[str, Any]) -> Dict[str, Any]:
    try:
        query = _read(board, arguments, "title")
    except ValueError as exc:
        return {"success": False, "error": str(exc)}
    roles = role_clusters(board, query, arguments, 8)
    if query.mode == "role":
        return _annotate(
            {"success": True, "possible_duplicates": None,
             "message": "Role tasks are context. Use a candidate title to check for duplicates."},
            query, roles, [],
        )
    result = board.precheck_dedup(
        query.text,
        project_id=arguments.get("project_id"),
        limit=int(arguments.get("limit", 8)),
    )
    found = (result.get("possible_duplicates") or {}).get("tasks") or []
    return _annotate(result, query, roles, found)
