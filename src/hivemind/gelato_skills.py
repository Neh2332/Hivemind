from __future__ import annotations

import json
import os
import re
import stat
from datetime import UTC, datetime
from itertools import islice
from pathlib import Path

from hivemind.scan import HIDDEN_CHARS

SKILL_MAX = 64 * 1024
PLUGINS_MAX = 1024 * 1024
SETTINGS_MAX = 1024 * 1024
CATALOG_MAX = 8 * 1024 * 1024
HOME_FILE_MAX = 64 * 1024
MAX_SKILLS = 200
MAX_SKILL_ENTRIES = 500
MAX_PLUGINS = 50
PREFIX = "gelato-connect"
APIS = "gelato-connect-apis"
CATALOG_PATH = ("gelato_connect_api", "api", "catalog.json")
GELATO_HOME_FILES = ("installed.json", "latest.json")
GELATO_HOME_DENY = re.compile(r"(?i)session|token|secret|credential|cookie|auth|\.env|key")
VERSION_RE = re.compile(r"\d{1,4}\.\d{1,4}\.\d{1,4}")
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$")
UPDATE_NAMES = (("gelato-connect-apis", "APIs"), ("gelato-connect-product-knowledge", "Product Knowledge"))
CONTROL_CHARS = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")
NO_APIS = "The Gelato APIs plugin isn't installed."
APIS_GONE = "The Gelato APIs plugin folder is missing."

_AREA_SKILLS = {
    "orders": ("gcw-orders", "gcw-print-jobs", "gcw-packages", "gcw-preflight", "gcw-error-reports", "gcw-postbacks", "gcw-connector-requests"),
    "setup": ("gcw-workflows", "gcw-triggers", "gcw-templates", "gcw-impositions", "gcw-matching-rules", "gcw-batching-rules",
              "gcw-product-models", "gcw-catalogs", "gcw-customer-products", "gcw-lookups", "gcw-machine-park", "gcw-print-plates",
              "gcw-connectors"),
    "inventory": ("gcp-inventory", "gcp-warehouses", "gcp-suppliers", "gcp-supplier-products", "gcp-procurement-orders",
                  "gcp-replenishment-rules", "gcp-consumption-rules"),
    "quotes": ("estimate-quotes", "estimate-customers", "estimate-quote-products", "estimate-calculations", "identity-customers",
               "gcl-carriers", "gcl-shipping", "gcl-shipping-methods", "gcl-package-templates", "gcl-packaging-rules"),
    "account": ("api-core", "identity-facilities", "help-center", "setup"),
    "knowledge": ("gcp-supplier-product-intake", "gcw-imposition-editor", "gcw-order-builder", "gcw-workflow-builder"),
}
SKILL_AREA = {skill: area for area, names in _AREA_SKILLS.items() for skill in names}

_CATALOG: dict = {}


def _read(path: Path, root: Path) -> str | None:
    try:
        resolved = path.resolve()
        if not resolved.is_relative_to(root) or not stat.S_ISREG(os.stat(resolved).st_mode):
            return None
        with open(resolved, "rb") as f:
            return f.read(SKILL_MAX).decode("utf-8", errors="replace")
    except OSError:
        return None


def _front(text: str) -> tuple[dict[str, str], str]:
    lines = text.lstrip("\ufeff").splitlines()
    if not lines or lines[0].strip() != "---":
        return {}, text
    meta: dict[str, str] = {}
    for i, line in enumerate(lines[1:], 1):
        if line.strip() == "---":
            return meta, "\n".join(lines[i + 1 :])
        key, sep, value = line.partition(":")
        if sep and key.strip():
            meta[key.strip().lower()] = value.strip().strip("\"'")
    return {}, text


def _flag(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", re.sub(r"(?<!^)(?=[A-Z])", "-", name).lower()).strip("-")


def _clean(value, limit: int) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(HIDDEN_CHARS.sub("", CONTROL_CHARS.sub("", value)).split())[:limit]


def _json_file(path: Path, cap: int):
    try:
        st = os.stat(path)
        if not stat.S_ISREG(st.st_mode) or st.st_size > cap:
            return None
        with open(path, "rb") as f:
            raw = f.read(cap + 1)
        if len(raw) > cap:
            return None
        return json.loads(raw.decode("utf-8-sig"))
    except (OSError, ValueError, RecursionError):
        return None


def _safe_path(text) -> Path | None:
    if not isinstance(text, str) or not text or text.replace("/", "\\").startswith("\\\\"):
        return None
    path = Path(text)
    return path if path.is_absolute() and not path.drive.startswith("\\\\") else None


def plugin_roots(home: Path) -> list[dict]:
    data = _json_file(Path(home) / "plugins" / "installed_plugins.json", PLUGINS_MAX)
    plugins = data.get("plugins") if isinstance(data, dict) else None
    if not isinstance(plugins, dict):
        return []
    out = []
    for key, entries in plugins.items():
        name, _, marketplace = key.partition("@")
        entry = entries[0] if isinstance(entries, list) and entries else entries
        if not name.startswith(PREFIX) or not isinstance(entry, dict):
            continue
        path = _safe_path(entry.get("installPath"))
        if path is None:
            continue
        out.append({"key": _clean(key, 120), "name": _clean(name, 80), "marketplace": _clean(marketplace, 80),
                    "version": _clean(entry.get("version"), 40), "installed_at": _clean(entry.get("installedAt"), 40),
                    "updated_at": _clean(entry.get("lastUpdated"), 40), "path": str(path), "present": path.is_dir()})
        if len(out) >= MAX_PLUGINS:
            break
    return out


def _settings_plugins(path: Path) -> dict[str, bool]:
    data = _json_file(path, SETTINGS_MAX)
    plugins = data.get("enabledPlugins") if isinstance(data, dict) else None
    return {k: v for k, v in plugins.items() if isinstance(k, str) and isinstance(v, bool)} if isinstance(plugins, dict) else {}


def enabled_map(root: Path, home: Path) -> dict[str, bool]:
    merged: dict[str, bool] = {}
    for path in (Path(home) / "settings.json", Path(root) / ".claude" / "settings.json", Path(root) / ".claude" / "settings.local.json"):
        merged.update(_settings_plugins(path))
    return merged


def skills(home: Path) -> list[dict]:
    out: list[dict] = []
    for plugin in plugin_roots(home):
        if not plugin["present"]:
            continue
        try:
            base = Path(plugin["path"]).resolve()
            with os.scandir(base / "skills") as it:
                dirs = sorted(e.name for e in islice(it, MAX_SKILL_ENTRIES) if e.is_dir())
        except OSError:
            continue
        for dirname in dirs:
            text = _read(base / "skills" / dirname / "SKILL.md", base)
            if text is None:
                continue
            meta, _ = _front(text)
            name = meta.get("name", "")
            name = name if NAME_RE.match(name) else dirname
            if not NAME_RE.match(name):
                continue
            out.append({"plugin": plugin["name"], "name": name, "description": _clean(meta.get("description"), 600),
                        "area": SKILL_AREA.get(name, "other")})
            if len(out) >= MAX_SKILLS:
                return out
    return out


def _apis(home: Path) -> dict | None:
    return next((p for p in plugin_roots(home) if p["name"] == APIS and p["present"]), None)


def catalog(home: Path) -> dict | None:
    apis = _apis(home)
    if apis is None:
        return None
    root = Path(apis["path"]).resolve()
    path = root.joinpath(*CATALOG_PATH)
    try:
        if not path.resolve().is_relative_to(root):
            return None
        st = os.stat(path)
    except OSError:
        return None
    if not stat.S_ISREG(st.st_mode) or st.st_size > CATALOG_MAX:
        return None
    key = (str(path), st.st_mtime_ns, st.st_size, apis["version"])
    if _CATALOG.get("key") == key:
        return _CATALOG["value"]
    data = _json_file(path, CATALOG_MAX)
    raw_ops = data.get("operations") if isinstance(data, dict) else None
    if not isinstance(raw_ops, dict):
        return None
    ops: dict[str, dict] = {}
    for op_key, op in raw_ops.items():
        permission = op.get("permission") if isinstance(op, dict) else None
        if permission not in ("query", "commit", "delete"):
            continue
        item = {"permission": permission, "summary": _clean(op.get("summary"), 200)}
        if permission != "query":
            params = op.get("parameters")
            names = [p["name"] for p in params if isinstance(p, dict) and isinstance(p.get("name"), str) and p["name"]] if isinstance(params, list) else []
            item["flags"] = tuple(sorted(_flag(n) for n in names))
            item["has_body"] = op.get("body_schema") is not None
            item["body_required"] = bool(op.get("body_required"))
        ops[op_key] = item
    value = {"version": apis["version"], "checked_at": _clean(data.get("checked_at"), 40), "ops": ops}
    _CATALOG.clear()
    _CATALOG.update(key=key, value=value)
    return value


def permissions(home: Path) -> dict[str, str]:
    cat = catalog(home)
    return {k: v["permission"] for k, v in cat["ops"].items()} if cat else {}


def gelato_home() -> Path:
    env = os.environ.get("GELATO_CONNECT_HOME")
    return Path(env) if env else Path.home() / ".gelato-connect-skills"


def _home_file(home: Path, name: str) -> dict | None:
    if GELATO_HOME_DENY.search(name) or name not in GELATO_HOME_FILES:
        return None
    path = Path(home) / name
    try:
        if not stat.S_ISREG(os.lstat(path).st_mode):
            return None
    except OSError:
        return None
    data = _json_file(path, HOME_FILE_MAX)
    return data if isinstance(data, dict) else None


def _versions(data: dict | None) -> dict[str, str]:
    if not isinstance(data, dict):
        return {}
    return {name: data[name] for name, _ in UPDATE_NAMES if isinstance(data.get(name), str) and VERSION_RE.fullmatch(data[name])}


def _tuple(version: str) -> tuple[int, ...]:
    return tuple(int(x) for x in version.split("."))


def update_info(home: Path, plugins: list[dict] | None = None) -> dict:
    installed = _versions(_home_file(home, "installed.json"))
    latest_data = _home_file(home, "latest.json")
    latest = _versions(latest_data.get("versions") if latest_data else None)
    available = [f"{label} {latest[name]}" for name, label in UPDATE_NAMES
                 if name in installed and name in latest and _tuple(latest[name]) > _tuple(installed[name])]
    try:
        checked_at = datetime.fromtimestamp(os.lstat(Path(home) / "latest.json").st_mtime, UTC).strftime("%Y-%m-%dT%H:%M:%SZ") if latest_data else ""
    except OSError:
        checked_at = ""
    have = {p["name"]: p["version"] for p in plugins or []}
    restart = any(name in have and have[name] != version for name, version in installed.items())
    return {"installed": installed, "latest": latest, "checked_at": checked_at, "available": available, "restart": restart}


def snapshot(root: Path, home: Path) -> dict:
    plugins = plugin_roots(home)
    enabled = enabled_map(root, home)
    rows = [{**{k: p[k] for k in ("key", "name", "marketplace", "version", "installed_at", "updated_at", "present")},
             "enabled": "unset" if p["key"] not in enabled else "on" if enabled[p["key"]] else "off"} for p in plugins]
    cat = catalog(home)
    by_skill: dict[str, list[dict]] = {}
    for key, op in (cat["ops"] if cat else {}).items():
        skill, _, command = key.partition("/")
        by_skill.setdefault(skill, []).append({"command": command, "tier": op["permission"], "summary": op["summary"]})
    items = [{**s, "ops": sorted(by_skill.get(s["name"], []), key=lambda o: o["command"])} for s in skills(home)]
    apis = next((p for p in plugins if p["name"] == APIS), None)
    problem = NO_APIS if apis is None else "" if apis["present"] else APIS_GONE
    return {"plugins": rows, "skills": items, "update": update_info(gelato_home(), plugins),
            "catalog": {"version": cat["version"], "checked_at": cat["checked_at"], "operations": len(cat["ops"])} if cat else None,
            "problem": problem}
