from __future__ import annotations

import fnmatch
import hashlib
import json
import os
import posixpath
import re
import shlex
import stat
import time
from datetime import UTC, datetime
from itertools import islice
from pathlib import Path, PurePosixPath
from urllib.parse import urlparse

from hivemind import trust
from hivemind.paths import account_dirs, accounts_file, global_home

FULL_WEB_ROLES = {"researcher", "reviewer"}
PROTECTED_FILES = {
    ".hivemind/team.yaml",
    ".hivemind/state.json",
    ".hivemind/security.jsonl",
    ".hivemind/security-resolved.json",
    ".hivemind/session.json",
    ".hivemind/generated.json",
    ".hivemind/policy.json",
    ".hivemind/index.db",
    ".hivemind/events.jsonl",
    ".hivemind/runtime.json",
    ".hivemind/taskstate.json",
    ".hivemind/client-session.json",
    ".hivemind/routing.json",
    "CLAUDE.md",
    "CLAUDE.local.md",
    ".gitattributes",
}
PROTECTED_DIRS = (".claude/", ".hivemind/archive/", ".hivemind/compactions/", ".hivemind/quarantine/")
TOOL_FILES = ("mcp.json", "toolkit.json", "autopilot.json", "ambient.json", "resume.json")
LOCKED_FILES = {".hivemind/ui-heartbeat", ".hivemind/gelato/contract.md", *(f".hivemind/{name}" for name in TOOL_FILES)}
LOCKED_DIRS = (".hivemind/approvals/", ".hivemind/watch/", ".hivemind/workers/", ".hivemind/locks/", ".hivemind/reviews/", ".hivemind/usage/", ".hivemind/chat/", ".hivemind/gelato/decisions/")
LOCKED_REASON = ("Hivemind: agents can read Hivemind's folders but cannot change the approval queue, the window heartbeat, the watcher, "
                 "worker manifests, lock files, review comments, Claude usage snapshots, chat state, the Gelato station's confirmations or tool settings "
                 "(mcp.json, toolkit.json, autopilot.json, ambient.json, resume.json). "
                 "Only the user answers approvals, in the Hivemind window.")
LOCKED_CMD_RE = re.compile(r"\.hivemind/+(approvals|watch|workers|locks|reviews|chat)\b|\.hivemind/+usage(?![\w-])|\.hivemind/+gelato/+(decisions\b|contract\.md\b)|ui-heartbeat|\.hivemind/+(mcp|toolkit|autopilot|ambient|resume)\.json\b")
LOCKED_PATH_RE = re.compile(r"/\.hivemind/(approvals|watch|workers|locks|reviews|usage|chat|gelato/+decisions)(/|$)|/\.hivemind/gelato/+contract\.md$")
GELATO_REASON = "Hivemind: only the manager writes the Gelato station's files in .hivemind/gelato/."
GELATO_PATH_RE = re.compile(r"/\.hivemind/gelato(/|$)")
GELATO_CMD_RE = re.compile(r"\.hivemind/+gelato(?![\w-])", re.I)
GELATO_NAMES = ("gelato",)
GELATO_ROOT = ".hivemind/gelato"
GELATO_SKILLS_DIR = ".gelato-connect-skills"
GELATO_SECRET_DIRS = (GELATO_SKILLS_DIR, ".gelato-connect-apis")
GELATO_SECRET_CMD_RE = re.compile(
    r"\.gelato-connect-skills(?:/+(?!venv/|installed\.json(?=$|[\s'\";&|)])|latest\.json(?=$|[\s'\";&|)]))[^\s'\";&|)]*)?(?=$|[\s'\";&|)])"
    r"|\.gelato-connect-[^/\s]*[*?\[{]|gelato_connect_home")
GELATO_PLUGINS_CACHE: dict = {}
GELATO_PLUGIN = "gelato-connect-apis"
GELATO_VERSION_RE = re.compile(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}")
GELATO_BAD_CHARS = frozenset("\n\r;&|<>`$%^(){}!@*?[]")
GELATO_PY_FLAGS = frozenset({"-I", "-u", "-B", "-E", "-s"})
GELATO_PY_NAMES = ("python", "python3")
GELATO_VENV_PY = ("Scripts", "python.exe") if os.name == "nt" else ("bin", "python")
GELATO_CLI_MAX = 2000
GELATO_DRAFT_ID_RE = re.compile(r"[a-z0-9][a-z0-9-]{2,47}")
GELATO_DECISIONS_REL = ".hivemind/gelato/decisions/"
GELATO_BODY_SUFFIX = ".body.json"
GELATO_USED_SUFFIX = ".used"
GELATO_CLI_NAMES = ("gelato-connect-api", "gelato_connect_api")
GELATO_WRITE_RE = re.compile(
    r"(gelato\.py|gelato_connect_api|gelato-connect-api)['\"]?\s[^\n;&|'\"]{0,400}?\b(commit|delete)\s+([a-z0-9][a-z0-9-]{1,59})\s+([a-z0-9][a-z0-9-]{1,79})", re.I)
GELATO_WRITE_REASON = "It changes your Gelato Connect account ({skill} {command}) without a draft you confirmed in Hivemind's Gelato station."
GELATO_SEPARATORS = frozenset({"&&", "||", ";", "|", "&"})
GELATO_SEG_END_RE = re.compile(r"[;&|()<>]")
GELATO_READS = ("auth", "query")
GELATO_CONT_RE = re.compile(r"[\\`^]\r?\n")
GELATO_TEXT_MAX = 20000
GELATO_RUNS_MAX = 20
GELATO_NEST_MAX = 4
GELATO_FRESH_S = 3600
GELATO_SKEW_S = 60
GELATO_SCAN_MAX = 2000
GELATO_CHECK_MAX = 200
GELATO_DECISION_MAX = 300_000
CHAT_WRITE_REASON = "Hivemind: the chat tier may only write to .hivemind/channels/."
LOGIN_NAMES = (".credentials.json", ".device-keys.json")
LOGIN_REASON = ("Hivemind: agents cannot read, copy, search or change Claude login files (.credentials.json, .device-keys.json) "
                "or a whole Claude folder. Name a narrower folder, or ask the user.")
LOGIN_TOKEN_CAP = 64
LOGIN_LISTERS = {"ls", "dir", "gci", "get-childitem", "tree", "test-path", "get-item", "stat", "cd", "set-location", "pushd",
                 "echo", "printf", "write-output", "write-host"}
SEARCH_PROGS = {"rg", "ag", "ack", "grep", "egrep", "fgrep", "findstr", "select-string", "sls"}
RECURSIVE_RE = re.compile(r"/s|-r|--recursive|-rec\w*|-recurse:\$?true|-depth", re.I)
BRACED_ENV_RE =re.compile(r"\$\{env:(\w+)\}", re.I)
HOME_VAR_RE = re.compile(r"\$(?:\{home(?:[^\w}][^}]*)?\}|env:home\b|home\b)", re.I)
MSYS_DRIVE_RE = re.compile(r"^/((?:cygdrive|mnt)/)?([a-zA-Z])(?=/|$)")
TEXT_FILTERS = {"tr", "cut", "awk", "sed", "sort", "jq", "df", "du"}
INLINE_RUNNERS = {"python", "python3", "py", "node"}
LOGIN_STRIP_RE = re.compile(r"['\"`^\\]")
REDIRECT_PREFIX_RE = re.compile(r"^\d?[<>]+")
CD_REASON = ("Hivemind: agents cannot change into .hivemind or its control folders. Work from the workspace root, "
             "or from your own .hivemind/wt or .hivemind/refs folder.")
HOOK_RUN_REASON = "Hivemind: agents cannot run Hivemind's hook or its modules directly."
HM_SUB_REASON = "Hivemind: agents may only use 'hm task', 'hm msg', 'hm mem', 'hm refs' and 'hm watch list'."
PLAIN_REASON = "Hivemind: write the note as one plain command in single quotes, without ; & | < > ( ) $ % or backticks."
SHORT_WRITE_REASON = "Hivemind: a command that changes files cannot use Windows short (8.3) names like HIVEMI~1. Write the full path."
ENC_REASON = "Hivemind: agents cannot run PowerShell with -EncodedCommand. Write the command out in plain text."
NEST_REASON = "Hivemind: this command nests too many shells for Hivemind to check. Run the inner command directly."
USER_ONLY_REASON = "Only the user can do this, from Hivemind Desktop."
MANAGER_ONLY_REASON = "Hivemind: only the manager runs 'hm worker' and 'hm watch note' or 'clear'."
SHELL_DEPTH = 3
POSIX_SHELLS = {"bash", "sh", "zsh", "dash", "ksh", "fish", "ash", "mksh", "tcsh", "csh"}
PS_SHELLS = {"pwsh", "powershell"}
PS_CODE_RE = re.compile(r"^[-/]c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$", re.I)
PS_FILE_RE = re.compile(r"^[-/]f(?:i(?:l(?:e)?)?)?$", re.I)
PS_ENC_RE = re.compile(r"^[-/](?:e|ec|ea|en|enc|enco|encod|encode|encoded\w*)$", re.I)
PS_VALUE_FLAGS = {"-executionpolicy", "-ep", "-ex", "-windowstyle", "-w", "-version", "-v", "-configurationname", "-config", "-outputformat",
                  "-of", "-o", "-inputformat", "-if", "-i", "-workingdirectory", "-wd", "-settingsfile", "-psconsolefile", "-custompipename"}
POSIX_CODE_FLAG_RE = re.compile(r"^-[A-Za-z]*c[A-Za-z]*$")
POSIX_VALUE_FLAGS = {"-o", "+o", "-O", "+O", "--rcfile", "--init-file"}
WSL_VALUE_FLAGS = {"-d", "--distribution", "-u", "--user", "--cd", "--shell-type", "--distribution-id"}
HM_RAW = r"\b(?:hm|hivemind)(?:\.exe)?\b[\W_]{1,8}"
RAW_USER_ONLY_RE = re.compile(HM_RAW + r"watch[\W_]{1,8}(?:on|off)\b", re.I)
HM_BRANCH_RAW_RE = re.compile(HM_RAW + r"task[\W_]{1,8}(?:worktree\b|new\b[^\n;&|]{0,2000}?--branch\b)", re.I)
TASK_NO_BRANCH_SUBS = {"new", "list", "show", "log", "status", "comments", "reply", "resolve"}
TASK_NEW_FLAGS = {"-h", "--help", "--assignee", "--kind", "--goal", "--criteria", "--"}
ESCAPE_CHARS_RE = re.compile(r"[\\`'\"]")
BARE_RE = re.compile(r"[/\\`'\"]")
SAPS_NAMES = {"start-process", "saps"}
SAPS_SWITCHES = ("wait", "passthru", "nonewwindow", "loaduserprofile", "usenewenvironment")
HM_SHORT_RE = re.compile(r"(?<![\w~])(?:hivemi|hi[0-9a-f]{4})~\d{1,2}(?![\w~])|(?:^|/)\.hivemind/+[a-z0-9_$-]{1,6}~\d", re.I)
TEXT_PROGRAMS = {"echo", "printf", "write-output", "write-host"}
WRITE_WORD_RE = re.compile(
    r"(\btee\b|\bsed\s+-i|\bperl\s+-p?i|\brm\b|\bdel\b|\bmv\b|\bmove\b|\bcp\b|\bcopy\b|\bset-content\b|\badd-content\b|\bout-file\b|\bremove-item\b|"
    r"\bmove-item\b|\bcopy-item\b|\bnew-item\b|\brename-item\b|\btruncate\b|\bchmod\b|\btouch\b)",
    re.I,
)
PS_BLOCK_WRITE_RE = re.compile(r"^(set|add|new|remove|move|copy|rename|clear|out|export|start|invoke|tee|foreach)-|^(sc|ac|ni|ri|mi|cpi|rni|ii|iex|saps|%)$")
PS_BLOCK_READERS = {"where-object", "select-object", "sort-object", "format-table", "format-list", "measure-object", "convertto-json"}
JSON_TOOL_VALUE_FLAGS = {"--indent"}
GIT_READ_SUBS = {"log", "show", "diff", "status"}
PKG_DIR_FLAGS = {"-C", "--dir", "--filter", "--prefix", "-F"}
PKG_MANAGERS = {"npm", "pnpm", "yarn", "bun"}
NO_EDIT_EDITORS = {"ed", "red", "ex", "vim", "vi", "nvim", "gvim", "view", "emacs", "nano"}
SNAPSHOT_FLAGS = {"--snapshot-update", "--update-snapshots", "--update-snapshot", "--updatesnapshot"}
SNAPSHOT_PROGS = {"vitest", "jest", "hm-dev", "pytest", "playwright", "npm", "pnpm", "yarn", "bun"}
IO_WRITE_RE = re.compile(
    r"\[\s*(?:system\.)?io\.(?:file|directory|fileinfo|directoryinfo)\s*\]\s*::\s*(?:write|append|create|delete|move|copy|replace|open(?!read|text)|set|encrypt|decrypt)|"
    r"\bio\.(?:streamwriter|filestream)\b",
    re.I,
)
BRANCH_WRITE_FLAGS = {"-d", "-D", "-m", "-M", "-c", "-C", "--delete", "--move", "--copy", "-f", "--force", "-u", "--set-upstream-to",
                      "--unset-upstream", "--edit-description", "-t", "--track", "--no-track", "--create-reflog"}
RAW_MANAGER_RE = re.compile(HM_RAW + r"(?:worker\b|watch[\W_]{1,8}(?:note|clear)\b)", re.I)
NULL_REDIRECT_RE = re.compile(r"\d?>>?\s*(?:/dev/null|nul:?|\$null)(?![\w/.:])|\d?>&\d", re.I)
FD_DUP_RE = re.compile(r"(?:(?<![^\s;&|()])[\d*])?>&(?:\d+|-)(?![^\s;&|()<>])")
FD_WORD_RE = re.compile(r"(?:\d+|-)(?![^\s;&|()<>])")
PLAIN_FLAGS = {"--brief", "--note", "--reason", "--goal", "--criteria"}
PLAIN_VALUE_RE = re.compile(r"^(--[a-z]+=)?('[^']*'|\"[^\"]*\")$")
SMART_QUOTES = "‘’‚‛“”„"
FIND_WRITE_ACTIONS = {"-delete", "-fprint", "-fprint0", "-fprintf", "-fls", "-exec", "-execdir", "-ok", "-okdir"}
WILD_CHARS = "*?[{$%"
PATH_TOKEN_RE = re.compile(r"[^\s'\"<>|;&()=,`]+")
REDIRECT_HINT_RE = re.compile(r">|\btee\b", re.I)
VAR_REF_RE = re.compile(r"\$\{[^}]*\}?|\$env:\w+|\$\w+|%[^%/\s]*%", re.I)
CONTROL_FILES = trust.CONTROL_FILES
CONTROL_LOCKED = trust.CONTROL_ONLY
LOCKED_NAMES = ("approvals", "watch", "workers", "locks", "reviews", "usage", "chat", "ui-heartbeat", *TOOL_FILES)
CD_VERBS = {"cd", "pushd", "chdir", "set-location", "sl", "push-location"}
CD_UP_RE = re.compile(r"(^|[/\s=])\.\.(/|\s|$)")
CD_LOCKED_NAME_RE = re.compile(r"/(approvals|watch|workers|locks)(/|\s|$)")
CD_LOCKED_SEQ_RE = re.compile(r"(^|/)\.hivemind/(approvals|watch|workers|locks)(/|$)")
CD_WORK_RE = re.compile(r"(^|/)\.hivemind/(wt|refs)(/|$)")
PARENT_SEG_RE = re.compile(r"(?<![^/\s;&|<>])([^/\s;&|<>]+)/\.\./")
WATCH_MANAGER = {"note", "clear"}
WATCH_USER_ONLY = {"on", "off"}
UV_RUNNERS = {"uv", "uv.exe", "uvx", "uvx.exe", "pipx", "pipx.exe"}
RUNNER_WORDS = {"run", "tool", "exec", "call", "start", "x", "--", "/c", "/k"}
UV_VALUE_FLAGS = {"--with", "--python", "--from", "-p", "--project", "--directory", "--with-editable", "--with-requirements", "--package",
                  "--extra", "--group", "--env-file", "--index"}
ENV_VALUE_FLAGS = {"-u", "--unset", "-C", "--chdir"}
PLAIN_BAD_RE = re.compile(r"[;&|<>()`$%\r\n]")
WATCH_NOTE_RAW_RE = re.compile(r"(?i)\b(hm|hivemind)(\.exe)?\b.*\bwatch\s+note\b", re.S)
PY_PROG_RE = re.compile(r"^(python3?(\.\d+)?|py|pythonw)$")
HM_IMPORT_RE = re.compile(r"\b(import|from)\s+hivemind\b|(__import__|\bimport_module|\brun_module)\(\s*['\"]hivemind")
PY_CODE_FLAG_RE = re.compile(r"(?:^|\s)-[bBdEhiIOPqRsSuvx]*c")
NO_EDIT_PROGRAMS = {"tee", "rm", "del", "erase", "mv", "move", "cp", "copy", "set-content", "add-content", "out-file", "remove-item", "ri",
                    "move-item", "mi", "copy-item", "cpi", "new-item", "ni", "rename-item", "rni", "ren", "rename", "truncate", "chmod",
                    "touch", "rmdir", "rd", "mkdir", "md", "unlink", "shred", "sc", "ac", "patch", "install", "ln", "link", "mklink",
                    "xcopy", "robocopy", "rsync", "ditto", "gcp", "gmv", "set-item", "si", "clear-content", "clc", "tee-object",
                    "export-csv", "export-clixml", "expand-archive", "compress-archive", "tar", "unzip", "zip", "gzip", "gunzip",
                    "7z", "chown", "chgrp", "dos2unix", "unix2dos", "split", "pip", "pip3"}
NO_EDIT_INTERPRETERS = {"node", "ruby", "perl", "php", "lua", "rscript", "julia", "tsx", "ts-node", "osascript", "cscript", "wscript"}
NO_EDIT_TOOLS = {"npm", "pnpm", "yarn", "bun", "deno", "make", "cargo", "go", "dotnet", "gradle", "gradlew", "mvn", "mvnw", "just",
                 "task", "nx", "turbo", "tox", "nox"}
NO_EDIT_TEST_WORDS = {"test", "t", "check", "vet", "vitest", "jest", "mocha", "typecheck", "ls", "list", "why", "outdated", "tree",
                      "clippy", "version"}
NO_EDIT_UV_WRITES = {"sync", "add", "remove", "lock", "venv", "init", "build", "publish", "pip", "export", "format"}
GREYMAN_BLOCKED = {"install", "uninstall", "config", "save"}
GREYMAN_BLOCKED_FLAGS = ("--setconfig", "--purge", "-o")
GREYMAN_UP_BLOCKED_FLAGS = ("--proxy", "--image", "--platform")
DOCKER_ALLOWED = (["desktop", "start"], ["desktop", "stop"], ["desktop", "status"])
VERSION_FLAGS = {"--version", "-v", "-V", "--help", "-h"}
SCRIPT_RUN_EXTS = {".py", ".pyw", ".js", ".mjs", ".cjs", ".ts", ".mts", ".sh", ".bash", ".ps1", ".psm1", ".rb", ".pl", ".php", ".bat",
                   ".cmd", ".vbs", ".lua"}
NO_EDIT_PY_MODULES = {"pytest"}
NO_EDIT_GIT = {"add", "commit", "checkout", "switch", "reset", "restore", "stash", "apply", "clean", "rm", "mv", "merge", "rebase",
               "cherry-pick", "revert", "push", "pull", "am", "tag"}
NO_EDIT_FORMATTERS = {"black", "prettier", "isort", "autopep8", "autoflake"}
NO_EDIT_PKG_RUNNERS = {"npx", "pnpx", "bunx", "uvx", "pipx"}
GIT_VALUE_FLAGS = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"}
NULL_TARGETS = {"/dev/null", "nul", "$null", "nul:"}
SECRET_NAME_RE = re.compile(
    r"(^|[/\\])(\.env(\.[^/\\]*)?|id_rsa[^/\\]*|id_ed25519[^/\\]*|id_ecdsa[^/\\]*|id_dsa[^/\\]*|[^/\\]*\.pem|[^/\\]*\.key|[^/\\]*\.p12|[^/\\]*\.pfx|[^/\\]*\.kdbx|"
    r"\.?credentials(\.[^/\\]*)?|\.device-keys\.json|\.git-credentials|\.npmrc|\.netrc|_netrc|\.pypirc|secrets?\.(json|ya?ml|toml))$",
    re.I,
)
SECRET_PATH_PARTS = ("/.ssh/", "/.aws/", "/.azure/", "/.gnupg/", "/.kube/", "/.docker/config.json", "/github cli/hosts.yml",
                     "/gh/hosts.yml", "/.config/gcloud/", "/.claude/.credentials.json", "/.git-credentials",
                     "/.gelato-connect-apis/", "/.gelato-connect-skills/session.json")
SECRET_CMD_PARTS = (".ssh/", ".aws/", ".azure/", ".gnupg/", ".kube/", ".docker/config.json", "hosts.yml", "gcloud/",
                    ".credentials.json", ".device-keys.json", ".git-credentials",
                    ".gelato-connect-apis", ".gelato-connect-skills/session.json")
CONTROL_CMD_PARTS = (".claude/", "claude.md", "claude.local.md", "team.yaml", ".hivemind/state.json", "policy.json", ".gitattributes",
                     ".hivemind/approvals", "ui-heartbeat", "security.jsonl", "security-resolved.json", "events.jsonl", "taskstate.json", "runtime.json",
                     ".hivemind/session.json", "client-session.json", "generated.json", ".hivemind/index.db",
                     "routing.json", ".hivemind/workers")
GLOBAL_CMD_PARTS = (".claude.json", "/.hivemind/workspaces.yaml", "/.hivemind/ui.yaml", "/.hivemind/defaults.yaml", "/.hivemind/backups",
                    "/.local/bin/", "zed/settings.json", "zed/tasks.json", "zed/keymap.json", "claude_desktop_config.json",
                    "/programs/startup", "profile.ps1", ".bashrc", ".bash_profile", ".zshrc", ".zprofile", "/.profile", ".gitconfig",
                    ".ssh/authorized_keys", ".ssh/config")
SAFE_READERS = {"ls", "dir", "cat", "type", "head", "tail", "grep", "rg", "find", "findstr", "get-childitem", "gci", "get-content", "gc",
                "select-string", "sls", "wc", "tree", "stat", "file", "less", "more", "diff", "hm", "hivemind", "test-path", "get-item",
                "jq", "yq", "md5sum", "sha256sum", "get-filehash", "sort", "uniq", "cut", "tr", "select-object", "convertfrom-json",
                "convertto-json", "format-table", "format-list", "measure-object", "where-object", "sort-object", "out-null", "out-host",
                "out-string", "echo", "printf", "write-output", "write-host"}
FALLBACK_SAFE = SAFE_READERS | {"git", "echo", "printf", "write-output", "write-host", "select-object", "sort-object", "measure-object",
                                "format-table", "format-list", "out-string", "uniq", "cut"}
INLINE_CODE_RE = re.compile(
    r"\b(python3?|py|node|deno|bun|ruby|perl|php|pwsh|powershell)(\.exe)?\b[^\n;&|]*\s(-c|-e|-command|-r|eval)\b|"
    r"\[(system\.)?io\.file\]::|\bset-content\b|\badd-content\b|\bout-file\b|\bnew-item\b|\bcopy-item\b|\bmove-item\b|\bremove-item\b",
    re.I,
)
LINK_RE = re.compile(
    r"\bmklink\b|\bnew-item\b[^\n;&|]*-itemtype\s+['\"]?(junction|symboliclink|hardlink)|\bln\s+(-\w+\s+)*-\w*s\w*\b|"
    r"\bfsutil\b[^\n;&|]*\bhardlink\b|\bcreatesymboliclink\b|os\.symlink|\.symlink_to\(",
    re.I,
)
OBFUSCATED_RE = re.compile(
    r"\b(pwsh|powershell)(\.exe)?\b[^\n;&|]*\s-(e|ec|enc|enco|encod|encode|encoded|encodedcommand)\b|"
    r"\biex\b|\binvoke-expression\b|\bfrombase64string\b|\[scriptblock\]::create|\binvoke-command\b|[&.]\s*\(\s*(gcm|get-command|get-alias|gal)\b|"
    r"\b(gcm|get-command)\s+[^\s;|]*[*?]|\$executioncontext|\.invokecommand\b|<<\s*['\"]?\w+",
    re.I,
)
SHORT_NAME_RE = re.compile(r"(?<![\w~])[A-Za-z0-9_$-]{1,6}~\d{1,2}(?=[\\/.:\"'\s]|$)", re.I)
GIT_DANGEROUS_KEY = (r"(core\.(fsmonitor|hookspath|sshcommand|pager|editor|askpass|gitproxy|alternaterefscommand|attributesfile|worktree)|"
                     r"[\w.-]*\.(clean|smudge|process|textconv|command|cmd|tool|helper)|diff\.external|protocol\.|include|uploadpack\.|"
                     r"credential|http\.|https\.|url\.|remote\.|alias\.|sequence\.editor|gpg\.program|ssh\.variant)")
GIT_CONFIG_WRITE_RE = re.compile(
    r"\bgit\b[^\n;&|]*\s-c\s*['\"]?" + GIT_DANGEROUS_KEY + r"|\bgit\b[^\n;&|]*\s--config-env|\bgit\b[^\n;&|]*\bconfig\b(?![^\n;&|]*\s(--get|--get-all|--get-regexp|--list|-l)\b)[^\n;&|]*\s[\w.-]+\.[\w.-]+\s+\S|"
    r"\bgit\b[^\n;&|]*\bconfig\b[^\n;&|]*\s(--add|--replace-all|--unset|--unset-all|--edit|-e|--file|-f)\b|"
    r"\bgit\b[^\n;&|]*\b(update-index\s+--(no-)?assume|submodule\b|ls-remote\b|archive\s+--remote|daemon\b|credential\b)",
    re.I,
)
CD_INTO_RE = re.compile(r"\b(cd|pushd|chdir|set-location|sl)\s+['\"]?[^\s;&|'\"]*(\.hivemind|\.claude|\.git)\b", re.I)
NET_API_RE = re.compile(r"\[(system\.)?net\.|\bsystem\.net\.|\bnet\s+use\b|\bnet\.sockets\b|\bxmlhttp|\bwinhttp|\bmsxml2\b|\bbitsadmin\b", re.I)
HM_MSG_RE = re.compile(r"\b(?:hm|hivemind)(?:\.exe)?\s+msg\s+send\s+['\"]?([\w-]+)", re.I)
HM_PY_RE = re.compile(r"\bpy(thon3?)?(\.exe)?\s+(-\w+\s+)*-m\s+hivemind\s+(\S+)", re.I)
WRAPPERS = {"sudo", "env", "command", "exec", "time", "nohup", "&", "timeout", "nice", "stdbuf", "xargs", "call", "start", "doas", "ionice", "watch"}
SHELLS = {"bash", "sh", "zsh", "dash", "ksh", "fish", "cmd", "wsl", "busybox", "pwsh", "powershell"}
SHELL_CODE_FLAGS = {"-c", "/c", "/k", "/r", "-e", "-command", "-encodedcommand"}
LAUNCHERS = {"mshta", "rundll32", "regsvr32", "cscript", "wscript", "forfiles", "pcalua", "conhost", "start-process", "saps",
             "invoke-item", "ii", "msiexec", "installutil", "regasm", "regsvcs", "odbcconf", "cmstp"}
VARIABLE_CMD_RE = re.compile(
    r"(^|[;&|\n]\s*|\bthen\s+|\bdo\s+)[\"']?\$\{?[\w:]+\}?[\"']?\s+(?![=+*/|;)\-]|in\b|$)|(^|[\s;(|])&\s*[\"'(]?\$|\$\(\s*[\"']?\$",
    re.I,
)
SECRET_GLOB_TARGETS = (".env", "id_rsa", "id_ed25519", "id_ecdsa", ".credentials.json", ".device-keys.json", ".git-credentials", "credentials", ".npmrc",
                       ".netrc", ".pypirc", "secrets.json", "hosts.yml")
DELETE_CMDS = {"rm", "del", "erase", "rd", "rmdir", "remove-item", "ri", "unlink", "shred", "rimraf"}
SYSTEM_DANGER_RE = re.compile(
    r"\bformat(\.com)?\s+[a-z]:|\bcipher\s+/w|\bdiskpart\b|\bvssadmin\b|\bbcdedit\b|\bshutdown\b|\bstop-computer\b|"
    r"\brestart-computer\b|\btakeown\b|\bicacls\b|\battrib\b[^\n;&|]*\+[hs]|getfolderpath|\bclear-recyclebin\b",
    re.I,
)
EXEC_TARGET_RE = re.compile(r"(?<![\w.-])[\w.-]+\.(exe|com|cmd|bat|scr|pif|lnk|hta|vbs|vbe|wsf|jse|cpl|dll|msc)\b", re.I)
EXTRA_NETWORK_CMDS = {"nslookup", "resolve-dnsname", "dig", "host", "ping", "tracert", "traceroute", "test-netconnection", "tnc", "gh",
                      "hub", "az", "aws", "gcloud", "gsutil", "kubectl", "docker", "podman", "tftp", "smbclient", "mstsc", "msedge", "chrome",
                      "firefox", "iexplore", "wget2", "send-mailmessage", "new-pssession", "enter-pssession", "invoke-command", "ngrok",
                      "cloudflared", "tailscale", "scp", "rclone", "s3cmd", "mail", "sendmail", "socat"}
SECRET_ENV_RE = re.compile(
    r"\bprintenv\b|(^|[;&|]\s*)env\s*($|[|>;&])|\b(get-childitem|gci|dir|ls|get-item)\s+env:|\[environment\]::getenvironmentvariables|"
    r"\bset\s*\|\s*|\bexport\s+-p\b|\bdeclare\s+-x\b|\bcompgen\s+-e\b",
    re.I,
)
ENV_FILE_RE = re.compile(r"(^|[\s'\"=/\\:<])\.[\"']*e[\"']*n[\"']*v[\"']*(\.[\w-]+)?(?=$|[\s'\";&|)<>])", re.I)
EXECUTABLE_EXTS = {".exe", ".com", ".cmd", ".bat", ".scr", ".pif", ".msi", ".lnk", ".hta", ".vbs", ".vbe", ".wsf", ".jse", ".cpl", ".dll"}
HIJACK_NAMES = {"hivemind-hook", "hivemind", "hm", "claude", "git", "zed", "code", "cursor", "cmd", "wt", "powershell", "pwsh", "python",
                "python3", "py", "node", "npm", "npx", "uv", "uvx", "bash", "sh", "where", "conhost", "ssh", "gh", "pip"}
SCRIPT_EXTS = {".ps1", ".psm1", ".sh"}
PERSIST_RE = re.compile(
    r"\breg(\.exe)?\s+(add|import|load|copy|restore)\b|\bschtasks\b|\bregister-scheduledtask\b|\bnew-scheduledtask|"
    r"\bnew-service\b|\bsc(\.exe)?\s+(create|config)\b|\bset-itemproperty\b|\bnew-itemproperty\b|\bwmic\b|"
    r"\bcrontab\b|\blaunchctl\b|\bsystemctl\b[^\n;&|]*\benable\b|currentversion[\\/]+run|\bset-executionpolicy\b|\bsetx\b",
    re.I,
)
NETWORK_CMDS = {
    "curl", "curl.exe", "wget", "wget.exe", "iwr", "irm", "invoke-webrequest", "invoke-restmethod",
    "start-bitstransfer", "certutil", "certutil.exe", "ssh", "scp", "sftp", "ftp", "nc", "ncat",
    "netcat", "telnet", "rsync", "bitsadmin", "new-object", "aria2c", "httpie", "http", "https",
}
INSTALL_RE = re.compile(
    r"\b(npm|pnpm|yarn|bun)\s+(i|install|add|ci)\b|\b(pip3?|python3?\s+-m\s+pip|uv\s+pip)\s+install\b|\buv\s+(add|tool\s+install|sync)\b|"
    r"\b(poetry|pipenv)\s+(add|install)\b|\bcargo\s+(add|install)\b|\bgo\s+(get|install)\b|\bgem\s+install\b|\bbrew\s+install\b|"
    r"\b(choco|winget|scoop)\s+install\b|\bnpx\b|\bpnpx\b|\bbunx\b|\buvx\b|\bpipx\s+(run|install)\b|\buv\s+run\s+--with\b|\bdeno\s+(run|install)\s+\S*(https?:|npm:|jsr:)|"
    r"\bexpo\s+install\b|\bpod\s+install\b|\bgo\s+run\s+\S+@|\bnpm\s+(exec|x)\b|\byarn\s+dlx\b|\bpnpm\s+dlx\b|\binstall-module\b|\binstall-package\b",
    re.I,
)
GIT_DENY_RE = re.compile(
    r"\bgit\b[^\n;&|]*?\b(push|rebase|filter-branch|filter-repo|update-ref|replace)\b|"
    r"\bgit\b[^\n;&|]*?\bmerge\b(?!\s+--abort)|"
    r"\bgit\b[^\n;&|]*?\breset\s+--hard\b|"
    r"\bgit\b[^\n;&|]*?\breflog\s+(expire|delete)\b|"
    r"\bgit\b[^\n;&|]*?\b(fetch|pull)\b|"
    r"\bgit\b[^\n;&|]*?\bremote\s+(add|set-url)\b|"
    r"\bgit\b[^\n;&|]*?\bconfig\b[^\n;&|]*\b(core\.hooksPath|alias\.)",
    re.I,
)
SECRET_CMD_RE = re.compile(
    r"\b(cat|type|more|less|head|tail|get-content|gc|bat|strings|xxd|od|nano|vi|vim|code|notepad|copy|cp|select-string|sls|grep|rg|findstr)\b[^\n;&|]*?(\.env\b(?!\.(example|sample|template)\b)|\.env\.(?!(example|sample|template)\b)|id_rsa|id_ed25519|\.pem\b|\.p12\b|\.pfx\b|credentials|\.npmrc|\.netrc|\.pypirc)|"
    r"^\s*(printenv|env|set|get-childitem\s+env:|gci\s+env:|dir\s+env:|ls\s+env:)\s*$|"
    r"\$env:[A-Za-z_]*(KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIAL)|"
    r"\$\{?[A-Za-z_]*(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)[A-Za-z_]*\}?",
    re.I,
)
WRITE_VERB_RE = re.compile(
    r"(>|>>|\btee\b|\bsed\s+-i|\bperl\s+-p?i|\brm\b|\bdel\b|\bmv\b|\bmove\b|\bcp\b|\bcopy\b|\bset-content\b|\badd-content\b|\bout-file\b|\bremove-item\b|\bmove-item\b|\bcopy-item\b|\bnew-item\b|\brename-item\b|\btruncate\b|\bchmod\b|\btouch\b)",
    re.I,
)
REFS_READONLY = {"ls", "dir", "cat", "type", "head", "tail", "grep", "rg", "find", "findstr", "get-childitem", "gci", "get-content", "gc", "select-string", "wc", "tree", "stat", "file", "less", "more"}
CLONE_RE = re.compile(
    r"^\s*git\s+clone\s+(?:--depth(?:\s+|=)1\s+)(?:--single-branch\s+)?(?:--no-tags\s+)?"
    r"(?P<url>https://github\.com/(?P<owner>[A-Za-z0-9_.-]+)/(?P<repo>[A-Za-z0-9_.-]+?)(?:\.git)?/?)\s+"
    r"(?P<dest>\S+)\s*$"
)
HIVEMIND_MCP_WRITES = {"create_task", "log_task", "set_task_status", "send_message", "flag_for_user", "spawn_worker", "retire_worker",
                       "reply_comment", "resolve_comment", "note_agent", "backlog_create", "backlog_update"}
HM_ALLOWED_SUB = {"task", "msg", "mem", "refs", "worker", "watch", "--version", "version", "status", "help", "--help", "-h"}
HM_EXES = {"hm", "hm.exe", "hivemind", "hivemind.exe"}
HM_RUNNERS = {"run", "uvx", "pipx", "exec", "call", "start", "/c", "/k", "-c", "--", "x"}
HM_SERVE_RE = re.compile(r"\b(hivemind|hm)(\.exe)?[\"']?\s+(serve|desktop)\b|-m\s+hivemind(\.server)?\S*\s+serve\b|hivemind\.server\.run", re.I)
TASK_PATH_RE = re.compile(r"\.hivemind[/\\]tasks[/\\](\d+)-[^/\\]*\.md$", re.I)
FRONT_RE = re.compile(r"\A---\s*\n(.*?)\n---\s*\n?", re.S)


BRANCH_CREATE_RE = re.compile(
    r"\bgit\b[^\n;&|]*\b(checkout\s+(-[bB]|--orphan)\b|switch\s+(-[cC]|--create|--orphan)\b|worktree\s+add\b)|"
    r"\bgit\b[^\n;&|]*\bbranch\s+(?!-)[\w./-]+",
    re.I,
)
PUSH_RE = re.compile(r"(?:^|[\n;&|])(?>[^\n;&|]*?\bgit\b)[^\n;&|]*\bpush\b", re.I)


class Approve(str):
    pass


class GelatoWrite(Approve):
    pass


class HardDeny(str):
    pass


EXEC_MCP_TOOLS = frozenset({"serena_repl", "execute_shell_command", "browser_run_code", "browser_run_code_unsafe"})
EXEC_MCP_REASON = "Hivemind: run commands with the Bash tool so Hivemind can check them."

SERENA_READ_TOOLS = ("initial_instructions", "get_symbols_overview", "find_symbol", "find_referencing_symbols", "find_implementations",
                     "find_declaration", "get_diagnostics_for_file", "list_memories", "read_memory")
PLAYWRIGHT_READ_TOOLS = ("navigate", "navigate_back", "snapshot", "take_screenshot", "console_messages", "network_requests", "tabs",
                         "wait_for", "resize", "click", "hover", "type", "press_key", "select_option", "fill_form", "handle_dialog", "close")
MCP_PATH_KEYS = ("relative_path", "file_path", "path", "source", "destination", "target", "filePath", "pathInProject", "file", "directory", "dir")
MCP_PROTECTED_DIRS = (".hivemind", ".claude")
MCP_READ_PREFIXES = ("read_", "list_", "find_", "get_", "search_")
MCP_GLOB_KEYS = ("paths_include_glob", "paths_exclude_glob")
MCP_SCOPE_REASON = "Hivemind: this MCP tool changes files across a folder that includes Hivemind or Claude settings. Name a folder inside the project, such as src."
MCP_TASK_REASON = "Edit task files with Edit or hm task so Hivemind can check the workflow."
MCP_ALIAS_REASON = "Hivemind: this path reaches Hivemind or Claude settings through a short name or a link. Use the real path."


def _mcp_parts(tool: str) -> tuple[str, str]:
    rest = tool[len("mcp__"):]
    server, _, name = rest.rpartition("__")
    return server.lower(), name.lower()


def mcp_is_read(tool: str) -> bool:
    server, name = _mcp_parts(tool)
    return (
        (name in SERENA_READ_TOOLS and "serena" in server)
        or (name.startswith("browser_") and "playwright" in server and name.removeprefix("browser_") in PLAYWRIGHT_READ_TOOLS)
        or name.startswith(MCP_READ_PREFIXES)
    )


def mcp_scope_writer(tool: str, tin: dict) -> bool:
    if not tool.startswith("mcp__") or not isinstance(tin, dict) or mcp_is_read(tool):
        return False
    return _mcp_parts(tool)[1] == "replace_in_files" or any(k in tin for k in MCP_GLOB_KEYS)


def mcp_write_paths(tool: str, tin: dict) -> list[str]:
    if not tool.startswith("mcp__") or not isinstance(tin, dict):
        return []
    out = [tin.get("filename")]
    if not mcp_is_read(tool):
        out += [tin.get(k) for k in MCP_PATH_KEYS]
        listed = tin.get("paths")
        out += listed if isinstance(listed, list) else [listed]
    return [x for x in out if isinstance(x, str) and x.strip()]


GH_CMD_RE = re.compile(r"(^|[\s;&|(`])gh(\.exe)?(\s|$)", re.I)
GITHUB_TEXT_RE = re.compile(r"github\.com|githubusercontent\.com|api\.github|git@github|ghcr\.io|\bGH_TOKEN\b|\bGITHUB_TOKEN\b|\.config/gh\b|/gh/hosts\.yml", re.I)
GIT_REMOTE_RE = re.compile(r"(?:^|[\n;&|])(?>[^\n;&|]*?\bgit\b)[^\n;&|]*\b(push|pull|fetch|clone|remote|ls-remote|submodule)\b", re.I)


def github_related(tool: str, tin: dict) -> bool:
    if tool.startswith("mcp__"):
        return "github" in tool.lower() or bool(GITHUB_TEXT_RE.search(json.dumps(tin, ensure_ascii=False)[:20_000]))
    if tool in ("Bash", "PowerShell"):
        cmd = str(tin.get("command", ""))
        low = cmd.replace("\\", "/")
        return bool(GH_CMD_RE.search(cmd) or GITHUB_TEXT_RE.search(low) or GIT_REMOTE_RE.search(cmd))
    if tool == "WebFetch":
        return bool(GITHUB_TEXT_RE.search(str(tin.get("url", ""))))
    if tool == "WebSearch":
        return bool(re.search(r"\bgithub\b", str(tin.get("query", "")), re.I))
    fp = str(tin.get("file_path") or tin.get("notebook_path") or tin.get("path") or "").replace("\\", "/")
    return bool(fp and re.search(r"(^|/)\.github/", fp))


def norm(path: str | Path) -> str:
    return str(path).replace("\\", "/")


def rel_to(root: Path, target: str, cwd: str | None = None) -> str | None:
    if not target:
        return None
    p = Path(target)
    if not p.is_absolute():
        p = Path(cwd or root) / p
    try:
        resolved = Path(os.path.normpath(str(p)))
        rootn = Path(os.path.normpath(str(root)))
        rel = resolved.relative_to(rootn)
        return norm(rel)
    except ValueError:
        return None


def within(child: str, parent: str) -> bool:
    c = os.path.normcase(os.path.normpath(child))
    p = os.path.normcase(os.path.normpath(parent))
    return c == p or c.startswith(p.rstrip("\\/") + os.sep)


def _control_homes(text: bool = False) -> list[str]:
    home = str(global_home())
    homes = {os.path.normpath(home), real(home)}
    return trust.home_texts() if text else sorted(homes)


def unc(path: str) -> bool:
    p = str(path or "").strip().strip("'\"").replace("/", "\\")
    if not p.startswith("\\\\"):
        return False
    return not re.match(r"^\\\\\?\\[A-Za-z]:", p)


def real(path: str) -> str:
    if unc(path):
        return path
    try:
        return os.path.realpath(path)
    except (OSError, ValueError):
        return path


def norm_rel(r: str) -> str:
    s = re.sub(r"/{2,}", "/", str(r or "").replace("\\", "/"))
    return "/".join(seg if set(seg) <= {"."} else seg.rstrip(". ") for seg in s.split("/")).casefold()


TRAIL_DOTS_RE = re.compile(r"(?<=[^\s/.])\.[. ]*(?=/)|(?<=[^\s/.]) +(?=/)")
CONT_RE = re.compile(r"[\\`]\r?\n")
TRAIL_SEG_RE = re.compile(r"(?<=[^\s/:])/(?:\./?)*(?=$|[\s;&|<>()])")


def path_text(s: str) -> str:
    s = re.sub(r"/{2,}", "/", CONT_RE.sub("", s).replace("'", "").replace('"', ""))
    s = TRAIL_DOTS_RE.sub("", s)
    while "/./" in s:
        s = s.replace("/./", "/")
    s = TRAIL_SEG_RE.sub("", s)
    for _ in range(20):
        new = PARENT_SEG_RE.sub(lambda m: m.group(0) if m.group(1) in ("..", ".") else "", s)
        if new == s:
            break
        s = new
    return s


def strip_long_prefix(fp: str) -> str:
    s = str(fp or "")
    b = s.replace("/", "\\")
    if b[:8].upper() in ("\\\\?\\UNC\\", "\\\\.\\UNC\\"):
        return "\\\\" + b[8:]
    if b.startswith(("\\\\?\\", "\\\\.\\")):
        return b[4:]
    return s


CLAUDE_DIRS_CACHE: dict = {}


def claude_dirs() -> list[str]:
    env = os.environ
    home = str(Path.home())
    listing = accounts_file()
    try:
        stamp = os.stat(listing).st_mtime_ns
    except OSError:
        stamp = 0
    key = (env.get("CLAUDE_CONFIG_DIR", ""), env.get("HIVEMIND_CLAUDE_BASE", ""), home, str(listing), stamp)
    cached = CLAUDE_DIRS_CACHE.get("dirs")
    if cached and cached[0] == key:
        return cached[1]
    out: list[str] = []
    seen: set[str] = set()
    for d in (os.path.join(home, ".claude"), key[0], key[1], *account_dirs()):
        folded = os.path.normcase(os.path.normpath(d)) if d else ""
        if folded and folded not in seen:
            seen.add(folded)
            out.append(d)
    CLAUDE_DIRS_CACHE["dirs"] = (key, out)
    return out


def _global_places() -> tuple[list[tuple[str, str]], list[tuple[str, str]], list[str]]:
    home = str(Path.home())
    appdata = os.environ.get("APPDATA") or os.path.join(home, "AppData", "Roaming")
    xdg = os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
    hmhome = os.environ.get("HIVEMIND_HOME") or os.path.join(home, ".hivemind")
    dirs = [
        (hmhome, "Hivemind's own settings"),
        (os.path.join(home, ".local", "bin"), "the folder of installed programs (hm, claude)"),
        (os.path.join(appdata, "Zed"), "Zed's settings and tasks"),
        (os.path.join(xdg, "zed"), "Zed's settings and tasks"),
        (os.path.join(appdata, "Claude"), "Claude Desktop's settings"),
        (os.path.join(home, "Library", "Application Support", "Claude"), "Claude Desktop's settings"),
        (os.path.join(appdata, "Microsoft", "Windows", "Start Menu", "Programs", "Startup"), "the Windows Startup folder"),
        (os.path.join(home, "Documents", "WindowsPowerShell"), "PowerShell's profile folder"),
        (os.path.join(home, "Documents", "PowerShell"), "PowerShell's profile folder"),
        (os.path.join(home, ".ssh"), "SSH keys and settings"),
        (os.path.join(xdg, "git"), "git's global settings"),
        (os.path.join(home, GELATO_SKILLS_DIR, "venv"), "the Gelato skills' Python"),
    ]
    files = [(os.path.join(home, n), why) for n, why in [
        (".claude.json", "Claude Code's account and MCP settings"), (".claude.json.backup", "Claude Code's account and MCP settings"),
        (".bashrc", "a shell startup file"), (".bash_profile", "a shell startup file"), (".profile", "a shell startup file"),
        (".zshrc", "a shell startup file"), (".zprofile", "a shell startup file"), (".gitconfig", "git's global settings"),
    ]]
    return dirs, files, claude_dirs()


def global_sensitive(path: str) -> str | None:
    if not path:
        return None
    if os.path.basename(path).lower().endswith("profile.ps1"):
        return "a PowerShell profile (it runs whenever PowerShell starts)"
    dirs, files, claude = _global_places()
    for d, why in dirs:
        if within(path, d):
            return why
    target = os.path.normcase(os.path.normpath(path))
    for f, why in files:
        if target == os.path.normcase(os.path.normpath(f)):
            return why
    for c in claude:
        if within(path, c) and not any(within(path, os.path.join(c, sub)) for sub in ("projects", "plans")):
            return "Claude Code's own settings, agents, hooks, skills or plugins"
    return None


def secret_path(path: str) -> bool:
    if not path:
        return False
    if SECRET_NAME_RE.search(path) and not path.endswith((".example", ".sample", ".template")):
        return True
    low = ("/" + norm(path).lower()).rstrip("/") + "/"
    return low.endswith("/.gelato-connect-skills/") or any(part in low for part in SECRET_PATH_PARTS)


YAML_TRUE = {"true", "yes", "on"}
YAML_FALSE = {"false", "no", "off"}
ODD_FRONT_RE = re.compile(r"^\s*[\"']?[\w-]+[\"']?\s*:\s*(!|&|\*|\{|\[|\||>)|^\s*[\"']|^\s*\?|^\s*%|^\s*<<", re.M)


def parse_front(text: str) -> dict:
    m = FRONT_RE.match(text or "")
    if not m:
        return {}
    meta: dict = {}
    anchors: dict[str, str] = {}
    lines = m.group(1).splitlines()
    i = 0
    while i < len(lines):
        line = re.sub(r"\s+#.*$", "", lines[i])
        i += 1
        if ":" not in line or line.startswith((" ", "\t", "-")):
            continue
        k, v = line.split(":", 1)
        k = k.strip().strip("'\"")
        v = v.strip()
        anchor = None
        while v.startswith(("!", "&")):
            if v.startswith("&"):
                anchor = v[1:].split(None, 1)[0]
            v = v.split(None, 1)[1] if " " in v else ""
        if v.startswith("*"):
            v = anchors.get(v[1:].strip(), "")
        if v[:1] in ("|", ">"):
            block = []
            while i < len(lines) and (lines[i].startswith((" ", "\t")) or not lines[i].strip()):
                if lines[i].strip():
                    block.append(lines[i].strip())
                i += 1
            v = " ".join(block)
        v = v.strip().strip("'\"")
        if anchor:
            anchors[anchor] = v
        low = v.lower()
        if low in YAML_TRUE:
            meta[k] = True
        elif low in YAML_FALSE:
            meta[k] = False
        else:
            meta[k] = v
    return meta


def odd_front(text: str) -> bool:
    m = FRONT_RE.match(text or "")
    return bool(m and ODD_FRONT_RE.search(m.group(1)))


def set_front_value(text: str, key: str, value: str) -> str:
    m = FRONT_RE.match(text)
    if not m:
        return text
    key_re = re.compile(rf"^\s*[\"']?{re.escape(key)}[\"']?\s*:")
    kept: list[str] = []
    placed = False
    skipping = False
    for line in m.group(1).splitlines():
        if skipping and (line.startswith((" ", "\t")) or not line.strip()):
            continue
        skipping = False
        if key_re.match(line):
            skipping = True
            if not placed:
                kept.append(f"{key}: {value}")
                placed = True
            continue
        kept.append(line)
    if not placed:
        kept.append(f"{key}: {value}")
    return "---\n" + "\n".join(kept) + "\n---\n" + text[m.end():]


def check_transition(old: dict | None, new: dict, plan_exists: bool, approve_plans: bool, actor: str) -> str | None:
    if actor == "user":
        return None
    old = old or {"status": "backlog"}
    o, n = str(old.get("status", "backlog")), str(new.get("status", "backlog"))
    kind = str(new.get("kind", old.get("kind", "dev")) or "dev")
    if new.get("plan_approved") is True and old.get("plan_approved") is not True:
        return "Only the user can approve a plan (Review screen in Hivemind)."
    if o == n:
        return None
    if n == "done":
        return "Only the user can mark a task done, by approving it in Hivemind. Set status to needs_approval instead."
    if o == "done":
        return "A done task cannot be reopened by an agent. Ask the user."
    if kind == "dev" and n in ("in_progress", "in_review", "needs_approval") and o in ("backlog", "planning", "plan_review"):
        if not plan_exists:
            return f"Task cannot move to {n}: its plan file in .hivemind/plans/ does not exist yet. Opus (-deep) must write the plan first."
        if str(new.get("plan_review", "")).upper() != "PASS":
            return f"Task cannot move to {n}: the reviewer has not marked the plan PASS (plan_review: PASS)."
        if approve_plans and new.get("plan_approved") is not True:
            return f"Task cannot move to {n}: approve_plans is on and the user has not approved the plan yet."
    if n == "needs_approval" and str(new.get("review", "")).upper() != "PASS":
        return "Task cannot move to needs_approval without a PASS code review (set review: PASS after the reviewer passes it)."
    return None


class Policy:
    def __init__(self, root: Path):
        self.root = root
        self.hm = root / ".hivemind"
        self.data = self._load(self.hm / "policy.json", {})
        self.state = self._load(self.hm / "state.json", {})
        self._claude_forms: list[str] | None = None
        self._real_parents: dict[str, str] = {}
        self.gelato_used: list[str] = []

    def _claude_dirs(self) -> list[str]:
        if self._claude_forms is None:
            forms: list[str] = []
            for d in claude_dirs():
                for f in (os.path.normcase(os.path.normpath(d)), os.path.normcase(real(d))):
                    if f not in forms:
                        forms.append(f)
            self._claude_forms = forms
        return self._claude_forms

    @staticmethod
    def _load(path: Path, default):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return default
        return data if isinstance(data, dict) else default

    @property
    def allowlist(self) -> list[str]:
        return self.data.get("allowlist", [])

    def agent_info(self, agent: str) -> dict:
        base = agent
        for s in ("-chat", "-deep"):
            if agent.endswith(s):
                base = agent[: -len(s)]
        return self.data.get("agents", {}).get(base, {})

    @staticmethod
    def tier(agent: str) -> str:
        if agent in ("manager", ""):
            return "manager"
        if agent.endswith("-chat") or agent == "ask-quick":
            return "chat"
        if agent.endswith("-deep"):
            return "deep"
        if agent in ("ask", "watcher"):
            return "helper"
        if agent == "intern":
            return "intern"
        return "work"

    def agent_tier(self, agent: str) -> str:
        if agent == "watcher" and "watcher" in (self.data.get("agents") or {}):
            return "work"
        return Policy.tier(agent)

    def worker(self, agent: str) -> dict | None:
        if not re.match(r"^w-[a-z0-9-]{1,40}-[0-9a-f]{4}$", agent or ""):
            return None
        data = self._load(self.hm / "workers" / f"{agent}.json", None)
        return data if isinstance(data, dict) else None

    def _allowed_command(self, cmd: str, w: dict) -> bool:
        names = [n for n in (w.get("commands") or []) if isinstance(n, str) and n]
        if not names:
            return False
        m = re.match(r"^\s*(" + "|".join(re.escape(n) for n in names) + r")(\s+[^;&|`$()<>\r\n]*)?\s*$", cmd)
        if m is None:
            return False
        try:
            args = shlex.split(m.group(2) or "")
        except ValueError:
            return False
        if m.group(1) == "docker":
            return args in DOCKER_ALLOWED
        if m.group(1) != "greyman":
            return True
        if args and args[0] in GREYMAN_BLOCKED:
            return False
        blocked = GREYMAN_BLOCKED_FLAGS + (GREYMAN_UP_BLOCKED_FLAGS if args[:1] == ["up"] else ())
        return not any(a == f or a.startswith(f + "=") or (f == "-o" and a.startswith("-o")) for a in args for f in blocked)

    def web_level(self, agent: str) -> str:
        w = self.worker(agent)
        if w is not None:
            return "full" if w.get("web") == "full" else "docs"
        tier = self.agent_tier(agent)
        if tier == "manager":
            return "full"
        if tier == "chat":
            return "none"
        if tier == "helper":
            return "docs"
        role = self.agent_info(agent).get("role", "custom")
        if tier == "deep" or role in FULL_WEB_ROLES:
            return "full"
        if not self.agent_info(agent):
            return "docs"
        return "docs"

    def can_clone(self, agent: str) -> bool:
        tier = self.agent_tier(agent)
        if tier in ("manager", "chat", "helper"):
            return False
        role = self.agent_info(agent).get("role", "custom")
        return tier == "deep" or role in FULL_WEB_ROLES

    def domain_allowed(self, url: str) -> bool:
        try:
            host = (urlparse(url).hostname or "").lower()
        except Exception:
            return False
        for d in self.allowlist:
            d = d.lower().lstrip("*.")
            if host == d or host.endswith("." + d):
                return True
        return False

    def user_hold(self, data: dict) -> str | None:
        tin = data.get("tool_input") or {}
        hold = self._run_hold(data)
        if hold or data.get("tool_name", "") not in ("Agent", "Task") or not isinstance(tin, dict):
            return hold
        return self._delegation_hold(tin)

    def _run_hold(self, data: dict) -> str | None:
        st = self.state
        agent = data.get("agent_type") or "manager"
        if st.get("stopped"):
            return "Hivemind: the user stopped this run. Stop now and wait for the user's next message."
        base = agent
        for s in ("-chat", "-deep"):
            if agent.endswith(s):
                base = agent[: -len(s)]
        if st.get("agents", {}).get(base, {}).get("paused") and agent != "manager":
            return f"Hivemind: agent '{base}' is paused by the user. Stop and return."
        aid = str(data.get("agent_id") or "")
        if aid and aid in (st.get("stopped_agents") or {}):
            return "Hivemind: the user stopped this agent. Stop now: do not run anything else, and reply with what you found so far."
        return None

    def _delegation_hold(self, tin: dict) -> str | None:
        st = self.state
        target = str(tin.get("subagent_type", ""))
        tbase = target
        for s in ("-chat", "-deep"):
            if target.endswith(s):
                tbase = target[: -len(s)]
        if st.get("paused"):
            return "Hivemind: this workspace is paused by the user. No new delegation until the user resumes it."
        if st.get("agents", {}).get(tbase, {}).get("paused"):
            return f"Hivemind: agent '{tbase}' is paused by the user. Do not delegate to it until resumed."
        return None

    def check(self, data: dict) -> str | None:
        tool = data.get("tool_name", "")
        tin = data.get("tool_input") or {}
        agent = data.get("agent_type") or "manager"
        cwd = data.get("cwd") or str(self.root)
        st = self.state
        self.gelato_used = []

        if tool.startswith("mcp__") and tool.rsplit("__", 1)[-1].lower() in EXEC_MCP_TOOLS:
            return HardDeny(EXEC_MCP_REASON)
        hold = self._run_hold(data)
        if hold:
            return hold
        w = self.worker(agent)
        if w is not None:
            if tool in ("Agent", "Task"):
                return "Hivemind: a worker does its one job itself and cannot start other agents."
            if w.get("read_only") and tool in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
                return f"Hivemind: {w.get('role', 'this worker')} is read-only. Report what you found instead of changing files."
            if w.get("read_only") and tool in ("Bash", "PowerShell") and not self._allowed_command(str(tin.get("command", "")), w):
                return f"Hivemind: {w.get('role', 'this worker')} is read-only and does not run commands."
            if w.get("no_edit") and tool in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
                return f"Hivemind: {w.get('role', 'this worker')} reviews and never edits files."
            if w.get("no_edit") and tool in ("Bash", "PowerShell") and self._no_edit_changes(str(tin.get("command", "")), w):
                return f"Hivemind: {w.get('role', 'this worker')} reviews and never changes files. Report the problem instead."

        if tool in ("Agent", "Task"):
            hold = self._delegation_hold(tin)
            if hold:
                return hold
            prompt = str(tin.get("prompt", "")) + " " + str(tin.get("description", ""))
            for tid, reason in (st.get("blocked_tasks") or {}).items():
                if re.search(rf"(\btask[ #:-]*0*{int(tid)}\b|tasks[/\\]0*{int(tid)}-)", prompt, re.I):
                    return f"Hivemind: delegation for task {tid} is paused ({reason}). The user must Allow or Block it in Hivemind first."
            return None

        if tool in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
            fp = str(tin.get("file_path") or tin.get("notebook_path") or "")
            reason = self._check_write(agent, fp, cwd, tool, tin)
            if reason:
                return reason
            return self._check_worker_files(w, fp, cwd)

        if tool in ("Read", "Grep", "Glob", "LS"):
            fp = str(tin.get("file_path") or tin.get("path") or "")
            reason = (self._login_file(fp, cwd) if fp else None) or (self._login_search(fp, cwd) if tool == "Grep" else None)
            if reason:
                return reason
            if fp:
                if unc(fp):
                    return Approve("It uses a network path (\\\\server\\share), which would connect to another computer.")
                full = fp if os.path.isabs(fp) else os.path.join(cwd, fp)
                full = os.path.normpath(full)
                if secret_path(full) or secret_path(real(full)):
                    return Approve("It reads a secrets file (.env, keys, tokens or credentials).")
                reason = self._check_boundary(agent, fp, cwd)
                if reason:
                    return reason
            return None

        if tool == "WebSearch":
            if self.web_level(agent) != "full":
                return Approve(f"{agent} normally has no web search access (its role works from the plan).")
            return None

        if tool == "WebFetch":
            level = self.web_level(agent)
            if level == "none":
                return Approve(f"{agent} normally has no web access.")
            if level == "docs" and not self.domain_allowed(str(tin.get("url", ""))):
                return Approve(f"{agent} normally reads only the docs allowlist, and this site is not on it.")
            return None

        if tool in ("Bash", "PowerShell"):
            cmd = str(tin.get("command", ""))
            if w is not None and w.get("read_only") and cmd.lstrip().startswith("docker "):
                return None
            return self._check_command(agent, cmd, cwd)

        if mcp_scope_writer(tool, tin):
            return self._check_mcp_scope(agent, tool, tin)
        fn = tin.get("filename") if isinstance(tin, dict) else None
        for mcp_fp in mcp_write_paths(tool, tin):
            reason = self._mcp_alias(mcp_fp) or self._check_write(agent, mcp_fp, str(self.root), tool, tin)
            if reason:
                return str(reason) if mcp_fp == fn else reason
        if tool.startswith("mcp__") and self.agent_tier(agent) == "chat" and "claude-mem" in tool:
            return "Hivemind: the chat tier does not search memory."
        if tool.startswith("mcp__hivemind__") and tool.rsplit("__", 1)[-1] in HIVEMIND_MCP_WRITES and self.agent_tier(agent) != "manager":
            return "Hivemind: only the manager uses Hivemind's write tools. Use the hm task and hm msg commands from your brief."
        return None

    def _agent_extra_dirs(self) -> list[str]:
        from hivemind.paths import encode_project_dir

        claude_dirs = [str(Path.home() / ".claude")]
        if os.environ.get("CLAUDE_CONFIG_DIR"):
            claude_dirs.append(os.environ["CLAUDE_CONFIG_DIR"])
        out = []
        for c in claude_dirs:
            for root in {str(self.root), real(str(self.root))}:
                out.append(os.path.join(c, "projects", encode_project_dir(Path(root))))
            out += [os.path.join(c, "plugins"), os.path.join(c, "skills")]
        for t in {os.environ.get("TEMP", ""), os.environ.get("TMP", "")} - {""}:
            out.append(os.path.join(t, "claude"))
        out.append("/tmp/claude")
        return out

    def _check_boundary(self, agent: str, fp: str, cwd: str) -> str | None:
        if unc(fp):
            return Approve("It uses a network path (\\\\server\\share), which would connect to another computer.")
        p = Path(fp)
        if not p.is_absolute():
            p = Path(cwd) / p
        target = os.path.normpath(str(p))
        resolved = real(target)
        root = str(self.root)
        root_real = real(root)
        for other in self.data.get("other_workspaces", []):
            for t in (target, resolved):
                if within(t, other) and not within(t, root):
                    return Approve("It touches a file in another Hivemind workspace.")
        inside = within(target, root) and within(resolved, root_real)
        if agent != "manager" and not inside:
            if not any(a and within(resolved, a) and within(target, a) for a in self._agent_extra_dirs()):
                if within(target, root):
                    return Approve("It goes through a link (junction or symlink) that points outside this workspace.")
                return Approve(f"It touches a file outside this workspace ({self.root}).")
        return None

    def _mcp_forms(self, path: str) -> tuple[str | None, str | None]:
        p = strip_long_prefix(path.strip())
        root_real = real(str(self.root))
        lex = rel_to(self.root, p, str(self.root)) or rel_to(Path(root_real), p, root_real)
        full = p if os.path.isabs(p) else os.path.join(str(self.root), p)
        try:
            resolved = norm(Path(real(os.path.normpath(full))).relative_to(root_real))
        except ValueError:
            resolved = None
        return (norm_rel(lex) if lex is not None else None), (norm_rel(resolved) if resolved is not None else None)

    def _mcp_alias(self, path: str) -> str | None:
        lex, resolved = self._mcp_forms(path)
        if resolved is None or resolved.split("/")[0] not in MCP_PROTECTED_DIRS:
            return None
        if lex is not None and lex.split("/")[0] in MCP_PROTECTED_DIRS:
            return None
        return MCP_TASK_REASON if TASK_PATH_RE.search(resolved) else MCP_ALIAS_REASON

    def _check_mcp_scope(self, agent: str, tool: str, tin: dict) -> str | None:
        raw = tin.get("relative_path")
        scope = raw if isinstance(raw, str) else ""
        forms = self._mcp_forms(scope) if scope.strip() else ("", "")
        if any(n is None or n in ("", ".") or n.split("/")[0] in MCP_PROTECTED_DIRS for n in forms):
            return MCP_SCOPE_REASON
        for key in MCP_GLOB_KEYS:
            glob = norm_rel(str(tin.get(key) or ""))
            if any(d in glob for d in MCP_PROTECTED_DIRS):
                return MCP_SCOPE_REASON
        return self._check_write(agent, scope, str(self.root), tool, tin)

    def _check_write(self, agent: str, fp: str, cwd: str, tool: str, tin: dict) -> str | None:
        if not fp:
            return None
        if trust.control_file(fp, cwd):
            return CONTROL_LOCKED
        if self._locked_target(fp, cwd):
            return LOCKED_REASON
        if self.agent_tier(agent) != "manager" and self._locked_target(fp, cwd, GELATO_PATH_RE):
            return GELATO_REASON
        reason = self._login_file(fp, cwd)
        if reason:
            return reason
        if self.agent_tier(agent) == "chat":
            why = self._chat_write_problem(fp, cwd)
            if why:
                return why
        if unc(fp):
            return Approve("It writes to a network path (\\\\server\\share), which would connect to another computer.")
        fp = strip_long_prefix(fp)
        full = os.path.normpath(fp if os.path.isabs(fp) else os.path.join(cwd, fp))
        resolved = real(full)
        base = os.path.basename(fp.replace("\\", "/").rstrip("/")) if fp.strip() else ""
        if base != base.rstrip(". ") or ":" in base or SHORT_NAME_RE.search(fp):
            return Approve("It writes a file whose name uses a Windows trick (trailing dot or space, a ':' stream, or a ~1 short name).")
        stem, ext = os.path.splitext(base.lower())
        if ext in EXECUTABLE_EXTS or (stem in HIJACK_NAMES and ext in SCRIPT_EXTS | {".cmd", ".bat", ".exe", ".com"}):
            return Approve(f"It writes a program or script ({base}) that could run instead of a real tool or be run by someone opening it.")
        for cand in (full, resolved):
            why = global_sensitive(cand)
            if why:
                return Approve(f"It writes to {why}: {cand}")
            if secret_path(cand):
                return Approve("It writes a secrets file (.env, keys, tokens or credentials).")
        root_real = real(str(self.root))
        if within(full, str(self.root)) and not within(resolved, root_real):
            return Approve("It writes through a link (junction or symlink) that points outside this workspace.")
        rel = rel_to(self.root, fp, cwd)
        rel_real = rel_to(Path(root_real), resolved)
        if rel is None:
            return self._check_boundary(agent, fp, cwd) or (
                None if agent == "manager" else Approve(f"It writes outside this workspace ({self.root}).")
            )
        for r in {rel, rel_real} - {None}:
            nr = norm_rel(r)
            if nr in LOCKED_FILES or nr.startswith(LOCKED_DIRS):
                return LOCKED_REASON
        protected_files = {norm_rel(x) for x in PROTECTED_FILES}
        protected_dirs = tuple(norm_rel(x) for x in PROTECTED_DIRS)
        for r in {rel, rel_real} - {None}:
            nr = norm_rel(r)
            if nr in protected_files or nr.startswith(protected_dirs) or nr == ".claude":
                return Approve(f"It edits {r}, which controls Claude or Hivemind settings.")
        for r in {rel, rel_real} - {None}:
            nr = norm_rel(r)
            if "/.hivemind/wt/" in "/" + nr:
                inner = nr.split(".hivemind/wt/", 1)[1]
                inner = inner.split("/", 1)[1] if "/" in inner else ""
                if inner.startswith((".claude/", ".hivemind/")) or inner in (".claude", ".hivemind", "claude.md", "claude.local.md", ".gitattributes"):
                    return Approve("It edits Claude or Hivemind settings inside a worktree.")
            if nr.startswith(".hivemind/refs/"):
                return Approve("It edits a reference clone in .hivemind/refs/, which should stay read-only.")
            if "/.git/" in "/" + nr + "/":
                return Approve("It edits git's internal files (.git/: config, hooks), which can make git run programs.")
        task_rel = next((r for r in (rel, rel_real) if r and TASK_PATH_RE.search(r)), None)
        if task_rel is not None and tool == "NotebookEdit":
            return Approve("It edits a task file with a notebook tool.")
        if task_rel is not None and tool.startswith("mcp__"):
            return MCP_TASK_REASON
        if task_rel is not None and tool in ("Edit", "Write", "MultiEdit"):
            rel = task_rel
            path = self.root / rel
            try:
                old_text = path.read_text(encoding="utf-8")
            except Exception:
                old_text = ""
            new_text = self._apply(tool, tin, old_text)
            if new_text is not None and odd_front(new_text) and not odd_front(old_text):
                return Approve("It writes task front matter with unusual YAML (tags, anchors, block or quoted keys), which Hivemind's checks may read differently.")
            if new_text is not None:
                old_meta = parse_front(old_text) if old_text else None
                new_meta = parse_front(new_text)
                stem = Path(rel).stem
                plan_exists = (self.hm / "plans" / f"{stem}.md").exists()
                reason = check_transition(old_meta, new_meta, plan_exists, bool(self.data.get("approve_plans")), agent)
                if reason:
                    return "Hivemind workflow: " + reason
            if self.state.get("auto_paused") and not old_text:
                return "Hivemind: new task starts are paused because shared usage is above the soft cap. Ask the user."
        return None

    def _chat_write_problem(self, fp: str, cwd: str) -> str | None:
        p = strip_long_prefix(fp.strip())
        if not p or unc(p):
            return CHAT_WRITE_REASON
        base = os.path.basename(p.replace("\\", "/").rstrip("/"))
        if not base or base != base.rstrip(". ") or ":" in base or SHORT_NAME_RE.search(p):
            return CHAT_WRITE_REASON
        full = os.path.normpath(p if os.path.isabs(p) else os.path.join(cwd or str(self.root), p))
        for r in (rel_to(self.root, full), rel_to(Path(real(str(self.root))), real(full))):
            if r is None:
                return CHAT_WRITE_REASON
            nr = norm_rel(r)
            rest = nr[len(".hivemind/channels/"):] if nr.startswith(".hivemind/channels/") else ""
            if not rest or "/" in rest:
                return CHAT_WRITE_REASON
        return None

    def _check_worker_files(self, w: dict | None, fp: str, cwd: str) -> str | None:
        if not w or not w.get("files") or not fp:
            return None
        rel = rel_to(self.root, fp, cwd)
        if rel is None:
            return None
        rel = rel.replace("\\", "/")
        low = rel.casefold()
        for allowed in w.get("files") or []:
            a = str(allowed).replace("\\", "/").strip("/").casefold()
            if low == a or low.startswith(a + "/"):
                return None
        return Approve(f"{w.get('role', 'This worker')} was assigned only {', '.join(w.get('files') or [])}, and this edits {rel}.")

    def _locked_target(self, fp: str, cwd: str, rx: re.Pattern = LOCKED_PATH_RE) -> bool:
        p = strip_long_prefix(fp.strip())
        if not unc(p) and not os.path.isabs(p):
            p = os.path.join(cwd or str(self.root), p)
        p = os.path.normpath(p)
        for cand in (p, real(p)):
            s = re.sub(r"/{2,}", "/", "/" + cand.replace("\\", "/"))
            s = "/".join(seg if set(seg) <= {"."} else seg.rstrip(". ") for seg in s.split("/")).casefold()
            if rx.search(s) or (rx is LOCKED_PATH_RE and any(s.endswith("/" + f) for f in LOCKED_FILES)):
                return True
        return False

    @staticmethod
    def _canon_tok(tok: str, cwd: str) -> str:
        tok = HOME_VAR_RE.sub(lambda m: str(Path.home()), BRACED_ENV_RE.sub(r"$\1", tok))
        if os.name == "nt":
            hosts = "|".join(("localhost", r"127\.0\.0\.1", re.escape(os.environ.get("COMPUTERNAME") or "localhost")))
            tok = re.sub(rf"^[\\/]{{2}}(?:{hosts})[\\/]([a-z])\$(?=[\\/]|$)", r"\1:/", strip_long_prefix(tok), flags=re.I)
            tok = MSYS_DRIVE_RE.sub(lambda m: m.group(0) if not m.group(1) and m.end() == len(tok) else m.group(2) + ":/", tok)
        return trust.canon_path(tok, cwd)

    def _forms(self, tok: str, cwd: str, disk: bool = True) -> list[str]:
        try:
            canon = self._canon_tok(tok, cwd)
        except (OSError, ValueError):
            return []
        if not disk:
            return [canon]
        try:
            st = os.lstat(canon)
        except (OSError, ValueError):
            return [canon]
        parent, name = os.path.split(canon)
        if stat.S_ISLNK(st.st_mode) or getattr(st, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            resolved = os.path.normcase(real(canon))
        else:
            if parent not in self._real_parents:
                self._real_parents[parent] = os.path.normcase(real(parent))
            resolved = os.path.join(self._real_parents[parent], name)
        return [canon] if resolved == canon else [canon, resolved]

    def _in_claude(self, form: str, exact: bool = False) -> bool:
        a = re.split(r"[\\/]+", form.rstrip("\\/"))
        for cd in self._claude_dirs():
            b = re.split(r"[\\/]+", cd.rstrip("\\/"))
            if (len(a) == len(b) if exact else len(a) <= len(b)) and all(self._wild_could_be(x, y) for x, y in zip(a, b, strict=False)):
                return True
        return False

    def _claude_write_dir(self, segments: list[list[str]], cwd: str) -> str | None:
        cwd = cwd or str(self.root)
        for i, tok in enumerate(dict.fromkeys(t for seg in segments for t in seg)):
            for cand in self._path_cands(tok):
                for f in self._forms(cand, cwd, i < LOGIN_TOKEN_CAP):
                    for cd in self._claude_dirs():
                        if within(f, cd):
                            return os.path.basename(cd.rstrip("\\/"))
        return None

    def _login_file(self, fp: str, cwd: str) -> str | None:
        forms = self._forms(strip_long_prefix(fp.strip()), cwd)
        return LOGIN_REASON if any(os.path.basename(f).casefold() in LOGIN_NAMES for f in forms) else None

    def _login_search(self, fp: str, cwd: str) -> str | None:
        return LOGIN_REASON if any(self._in_claude(f) for f in self._forms(fp or cwd, cwd)) else None

    @classmethod
    def _prog(cls, seg: list[str]) -> str:
        p = cls._program_start(seg)
        return PurePosixPath(norm(seg[p])).name.lower().removesuffix(".exe") if p < len(seg) else ""

    @staticmethod
    def _path_cands(tok: str) -> list[str]:
        t = REDIRECT_PREFIX_RE.sub("", tok)
        if not t.startswith("-"):
            return [t]
        _, sep, val = t.partition("=")
        if not sep:
            _, sep, val = t.partition(":")
        out = [val] if sep else []
        if not t.startswith("--") and len(t) > 3:
            out.append(t[2:])
        return out

    @classmethod
    def _stdin_segments(cls, cmd: str) -> set[int]:
        parts = re.split(r"([;&|\n()]+|\bthen\b|\bdo\b)", FD_DUP_RE.sub(" ", cmd))
        piped: set[int] = set()
        count = 0
        for i in range(0, len(parts), 2):
            found = cls._segments(parts[i])
            if i and found and parts[i - 1] in ("|", "|&"):
                piped.add(count)
            count += len(found)
        return piped

    def _pattern_operand(self, prog: str, seg: list[str]) -> int:
        if prog not in SEARCH_PROGS | {"awk", "sed"}:
            return -1
        p = self._program_start(seg)
        if any(a.startswith(("-e", "-f", "--regexp", "--file")) or a.lower().startswith(("-pa", "-li")) for a in seg[p + 1:]):
            return -1
        operands = [j for j in range(p + 1, len(seg)) if not seg[j].startswith("-")]
        return operands[0] if operands else -1

    def _has_path_operand(self, name: str, seg: list[str], cwd: str) -> bool:
        args = seg[self._program_start(seg) + 1:]
        if name in ("select-string", "sls") and any(a.lower() == "-path" or a.lower().startswith("-li") for a in args):
            return True
        rest = [a for a in args if not a.startswith("-")][1:]
        return any(os.path.lexists(self._canon_tok(a, cwd)) for a in rest)

    def _login_deny(self, cmd: str, segments: list[list[str]], cwd: str) -> str | None:
        cwd = cwd or str(self.root)
        if any(n in LOGIN_STRIP_RE.sub("", cmd.casefold()) for n in LOGIN_NAMES):
            return LOGIN_REASON
        lister = len(segments) == 1 and self._prog(segments[0]) in LOGIN_LISTERS
        skip_root: dict[str, bool] = {}
        literal: dict[str, bool] = {}
        recursive: set[str] = set()
        for seg in segments:
            prog = self._prog(seg)
            quiet = os.name == "nt" or prog in TEXT_FILTERS or (prog in INLINE_RUNNERS and bool({"-c", "-e"} & set(seg)))
            pattern = self._pattern_operand(prog, seg)
            if any(RECURSIVE_RE.fullmatch(a) for a in seg):
                recursive.update(seg)
            for j, tok in enumerate(seg):
                skip_root[tok] = skip_root.get(tok, True) and quiet
                literal[tok] = literal.get(tok, True) and j == pattern
        for i, (tok, quiet) in enumerate(skip_root.items()):
            if literal[tok]:
                continue
            for cand in self._path_cands(tok):
                if quiet and cand == "/":
                    continue
                forms = self._forms(cand, cwd, i < LOGIN_TOKEN_CAP)
                if any(os.path.basename(f).casefold() in LOGIN_NAMES for f in forms):
                    return LOGIN_REASON
                if not lister and any(self._in_claude(f) for f in forms):
                    return LOGIN_REASON
                parent, last = os.path.split(forms[0]) if forms else ("", "")
                if any(c in last for c in WILD_CHARS) and any(self._wild_could_be(last, n) for n in LOGIN_NAMES):
                    if any(self._in_claude(p, tok not in recursive) for p in self._forms(parent, cwd)):
                        return LOGIN_REASON
        names = [self._prog(seg) for seg in segments]
        if SEARCH_PROGS.isdisjoint(names):
            return None
        here = self._forms(cwd, cwd)
        if not any(self._in_claude(f) or any(within(f, cd) for cd in self._claude_dirs()) for f in here):
            return None
        piped = self._stdin_segments(cmd)
        for n, (name, seg) in enumerate(zip(names, segments, strict=False)):
            if name in SEARCH_PROGS and n not in piped and not self._has_path_operand(name, seg, cwd):
                return LOGIN_REASON
        return None

    @staticmethod
    def _apply(tool: str, tin: dict, old: str) -> str | None:
        if tool == "Write":
            return str(tin.get("content", ""))
        edits = tin.get("edits") if tool == "MultiEdit" else [tin]
        text = old
        for e in edits or []:
            a, b = str(e.get("old_string", "")), str(e.get("new_string", ""))
            if not a:
                continue
            text = text.replace(a, b) if e.get("replace_all") else text.replace(a, b, 1)
        return text

    def _check_command(self, agent: str, cmd: str, cwd: str) -> str | None:
        if not cmd.strip():
            return None
        if self.agent_tier(agent) == "chat":
            return "Hivemind: the chat tier cannot run commands."
        low = cmd.lower()
        lowp = low.replace("\\", "/")
        segments = self._segments(cmd)
        caller = "manager" if self.agent_tier(agent) == "manager" else re.sub(r"-(chat|deep)$", "", agent.lower())
        if "--dangerously-skip-permissions" in low or "bypasspermissions" in low:
            return "Hivemind: permission bypass is blocked."
        if re.search(r"(^|[\s;&|(])claude(\.exe)?(\s|$)", low) and re.search(r"\s(-p|--print)\b", low):
            return "Hivemind: running claude non-interactively is blocked (no AI calls outside the user's session)."
        if HM_SERVE_RE.search(cmd):
            return "Hivemind: agents can't start Hivemind's local server or the desktop app. Only you do, from Hivemind Desktop."
        reason, writes = self._hard_denies(agent, caller, cmd, low, lowp, segments, cwd)
        if reason:
            return reason
        gelato = self._gelato_write(cmd, cwd)
        reason = self._command_rules(agent, cmd, cwd, low, lowp, segments, writes)
        if gelato is None or (reason and not isinstance(reason, Approve)):
            return reason
        return GelatoWrite(f"{gelato} {reason}") if reason else gelato

    def _command_rules(self, agent: str, cmd: str, cwd: str, low: str, lowp: str, segments: list[list[str]], writes: bool) -> str | None:
        use_branches = bool(self.data.get("use_branches"))
        if PUSH_RE.search(cmd):
            return Approve("It pushes to a remote. Hivemind never pushes unless you say so.")
        if not use_branches and (BRANCH_CREATE_RE.search(cmd) or self._hm_branch(cmd, segments) or self._raw_hm_branch(cmd, self._texts(low, lowp, False))):
            return Approve("It creates a git branch or worktree. Hivemind works on your current branch unless you ask for branches.")
        if GIT_DENY_RE.search(cmd):
            return Approve("It changes git history or talks to a remote (merge, rebase, reset --hard, fetch or pull).")
        base = self.data.get("base_branch") or "main"
        if use_branches:
            if re.search(rf"\bgit\b[^\n;&|]*\b(checkout|switch)\b[^\n;&|]*\b({re.escape(base)}|main|master)\b", cmd):
                return Approve(f"It checks out {base} while tasks use their own branches.")
            if re.search(r"\bgit\b[^\n;&|]*\bcommit\b", cmd) and self._on_base(cwd):
                return Approve(f"It commits directly on {base} while tasks use their own branches.")
        if re.search(r"\bgit\b[^\n;&|]*\bbranch\b[^\n;&|]*\s-[dDmMfF]\b", cmd) and re.search(rf"\b({re.escape(base)}|main|master)\b", cmd):
            return Approve(f"It deletes or renames the {base} branch.")
        if INSTALL_RE.search(cmd):
            return Approve("It installs a dependency or runs a package from the internet.")
        if SECRET_CMD_RE.search(cmd):
            return Approve("It reads or prints secrets (.env, keys, tokens or environment variables).")
        if any(part in lowp for part in SECRET_CMD_PARTS) or GELATO_SECRET_CMD_RE.search(path_text(lowp)):
            return Approve("It touches credentials (SSH, cloud, GitHub CLI, Docker or Claude login files).")
        if LINK_RE.search(cmd):
            return Approve("It creates a link (junction or symlink), which can point agents outside the workspace.")
        if OBFUSCATED_RE.search(cmd):
            return Approve("It runs encoded or dynamically built code that Hivemind cannot check.")
        if PERSIST_RE.search(cmd):
            return Approve("It changes startup items, scheduled tasks, services, the registry or permanent environment variables.")
        if SECRET_ENV_RE.search(cmd):
            return Approve("It lists environment variables, which can contain keys and tokens.")
        for m in ENV_FILE_RE.finditer(cmd):
            if (m.group(2) or "").lower() not in (".example", ".sample", ".template"):
                return Approve("It touches a .env file, which usually holds secrets.")
        for seg in segments:
            for tok in seg[1:]:
                base = PurePosixPath(norm(tok)).name
                if any(ch in base for ch in "*?[") and any(fnmatch.fnmatch(target, base) for target in SECRET_GLOB_TARGETS):
                    return Approve("It uses a wildcard that matches secret files (.env, keys or credentials).")
        for seg in segments:
            if PurePosixPath(norm(seg[0])).name.lower().removesuffix(".exe") in CD_VERBS and any(GELATO_SKILLS_DIR in path_text(norm(x).lower()) for x in seg[1:]):
                return Approve("It changes into the Gelato Connect session folder, which holds login files.")
            for tok in seg:
                parts = norm(tok).lower().split("/")
                for i, part in enumerate(parts):
                    if any(ch in part for ch in "*?[") and (len(re.sub(r"[*?\[\]]", "", part)) >= 2 or parts[i + 1:i + 2] == ["session.json"]) and any(self._wild_could_be(part, n) for n in GELATO_SECRET_DIRS):
                        return Approve("It uses a wildcard that matches the Gelato Connect session or token folders.")
        if self._short_name_hit(cmd, segments):
            return Approve("It uses Windows short (8.3) names like HIVEMI~1, which can hide which file it touches.")
        for seg in segments:
            first = PurePosixPath(norm(seg[0])).name.lower().removesuffix(".exe")
            if first in LAUNCHERS:
                return Approve(f"It starts another program ({first}) that can run code Hivemind cannot check.")
            if first in SHELLS and any(x.lower() in SHELL_CODE_FLAGS for x in seg[1:3]):
                return Approve("It starts another shell with its own command line, which Hivemind cannot check.")
        if re.search(r"\bstart\s+[\"']?https?:", low):
            return Approve("It opens a web address.")
        if VARIABLE_CMD_RE.search(cmd):
            return Approve("It runs a command stored in a variable, which Hivemind cannot check.")
        if GIT_CONFIG_WRITE_RE.search(cmd):
            return Approve("It changes git settings or uses git submodules or remote features, which can make git run programs or use the network.")
        if NET_API_RE.search(cmd):
            return Approve("It uses a networking API.")
        if SYSTEM_DANGER_RE.search(cmd):
            return Approve("It changes system settings, permissions or disks.")
        outside = self._deletes_outside(segments, cwd)
        if outside:
            return Approve(f"It deletes files outside the workspace ({outside}).")
        if writes and EXEC_TARGET_RE.search(cmd) and WRITE_VERB_RE.search(cmd):
            return Approve("It creates or changes a program file (.exe, .cmd, .bat and similar), which could run instead of a real tool.")
        if writes:
            if CD_INTO_RE.search(cmd):
                return Approve("It changes into .hivemind, .claude or .git and then writes there.")
            if re.search(r"(^|[\s'\"/])\.git/", lowp):
                return Approve("It may modify git's internal files (.git/), which can make git run programs.")
            for part in CONTROL_CMD_PARTS:
                if part in lowp:
                    return Approve(f"It may modify {part.strip('/')}, which controls Claude or Hivemind settings.")
            name = self._claude_write_dir(segments, cwd)
            if name:
                return Approve(f"It may modify {name}, which controls Claude or Hivemind settings.")
            for part in GLOBAL_CMD_PARTS:
                if part in lowp:
                    return Approve(f"It may modify {part.strip('/')}, a settings or startup file outside the workspace.")
        clone = CLONE_RE.match(cmd)
        if clone:
            if not self.can_clone(agent):
                return Approve(f"It clones a repository from the internet ({agent} normally cannot).")
            dest = norm(clone.group("dest")).rstrip("/")
            expected = f".hivemind/refs/{clone.group('owner')}-{clone.group('repo')}"
            rel = rel_to(self.root, dest, cwd)
            if rel != expected:
                return Approve(f"It clones a repository somewhere other than {expected}.")
            return None
        tokens = self._tokens(cmd)
        for tok in tokens:
            name = PurePosixPath(norm(tok)).name.lower()
            if name in NETWORK_CMDS or name.removesuffix(".exe") in NETWORK_CMDS | EXTRA_NETWORK_CMDS:
                return Approve(f"It uses the network command '{name}'.")
            if name.removesuffix(".exe") == "claude" and re.search(r"(^|\s)['\"]?(-p|--print)['\"]?(\s|$)", cmd):
                return "Hivemind: running claude non-interactively is blocked (no AI calls outside the user's session)."
        if re.search(r"\bgit\b[^\n;&|]*\bclone\b", cmd):
            return Approve("It clones a repository from the internet.")
        if re.search(r"(python3?|node|deno|ruby|perl|pwsh|powershell)\b[^\n]*(urllib|requests\.|http\.client|fetch\(|net\.webclient|socket)", cmd, re.I):
            return Approve("It runs a script that uses the network.")
        in_refs = ".hivemind/refs" in norm(cwd) or ".hivemind/refs" in norm(cmd)
        if in_refs:
            first = PurePosixPath(norm(tokens[0])).name.lower() if tokens else ""
            if first not in REFS_READONLY:
                return Approve("It runs something inside a reference clone in .hivemind/refs/ (downloaded code).")
        return None

    def _hard_denies(self, agent: str, caller: str, cmd: str, low: str, lowp: str, segments: list[list[str]], cwd: str = "") -> tuple[str | None, bool]:
        if re.search(r"\bhivemind_agent\b", low):
            return "Hivemind: agents cannot set HIVEMIND_AGENT. Log and message as yourself.", True
        reason = self._sender_rule(agent, caller, segments) or self._hook_run(cmd, segments)
        if reason:
            return reason, True
        readers = self._only_readers(cmd)
        writes = bool(WRITE_VERB_RE.search(NULL_REDIRECT_RE.sub(" ", cmd)) or INLINE_CODE_RE.search(cmd)) or not readers
        lock_cmd, lock_seg, lock_readers = cmd, segments, readers
        scrubbed = self._scrub_plain(cmd)
        if scrubbed is not None and self._plain_rest_reads(scrubbed):
            lock_cmd, lock_seg = scrubbed, self._segments(scrubbed)
            lock_readers = self._only_readers(scrubbed)
        if "`" in re.sub(r"'[^']*'", "", lock_cmd):
            lock_readers = False
        lock_low = lock_cmd.lower()
        lock_lowp = lock_low.replace("\\", "/")
        lock_writes = bool(WRITE_WORD_RE.search(lock_cmd) or INLINE_CODE_RE.search(lock_cmd)) or not lock_readers
        texts = self._texts(lock_low, lock_lowp)
        if (lock_writes or REDIRECT_HINT_RE.search(lock_cmd)) and self._control_text(texts):
            return CONTROL_LOCKED, writes
        if (lock_writes and any(LOCKED_CMD_RE.search(t) or self._wild_locked(t) for t in texts)
                and not self._gelato_body_ok(agent, caller, cmd, lock_cmd, cwd)):
            return LOCKED_REASON, writes
        if lock_writes and caller != "manager" and any(GELATO_CMD_RE.search(t) or self._wild_locked(t, GELATO_NAMES) for t in texts):
            return GELATO_REASON, writes
        if self._hivemind_root_write(lock_seg) or self._hivemind_root_write(lock_seg, GELATO_ROOT):
            return LOCKED_REASON, writes
        if lock_writes and self._hivemind_short_name(lock_cmd, lock_seg):
            return SHORT_WRITE_REASON, writes
        if self._cd_hivemind(lock_seg, lock_lowp, lock_cmd):
            return CD_REASON, writes
        reason = self._login_deny(cmd, segments, cwd)
        if reason:
            return reason, writes
        raw = self._texts(low, lowp, False)
        reason = self._hm_rules(agent, caller, cmd, segments) or self._nested(agent, caller, segments, 0) or self._raw_hm(caller, cmd, raw)
        if reason:
            return reason, writes
        return None, writes

    @staticmethod
    def _gelato_lex(cmd: str) -> tuple[list[str], list[int]] | None:
        try:
            lex = shlex.shlex(cmd, posix=True)
            lex.whitespace_split = True
            lex.commenters = ""
            toks: list[str] = []
            ends: list[int] = []
            while (tok := lex.get_token()) is not None:
                toks.append(tok)
                ends.append(lex.instream.tell())
            return toks, ends
        except ValueError:
            return None

    @staticmethod
    def _gelato_interp(toks: list[str]) -> int:
        if not toks:
            return -1
        first = toks[0]
        name = first.casefold() if os.name == "nt" else first
        venv = os.path.join(str(Path.home()), GELATO_SKILLS_DIR, "venv", *GELATO_VENV_PY)
        i = 1
        if name in GELATO_PY_NAMES or os.path.normcase(os.path.normpath(first)) == os.path.normcase(os.path.normpath(venv)):
            pass
        elif name == "py" and toks[1:2] == ["-3"]:
            i = 2
        else:
            return -1
        while i < len(toks) and toks[i] in GELATO_PY_FLAGS:
            i += 1
        return i if i < len(toks) else -1

    def _gelato_installs(self, claude: str) -> list[str]:
        path = os.path.join(claude, "plugins", "installed_plugins.json")
        try:
            st = os.stat(path)
        except OSError:
            return []
        key = (st.st_mtime_ns, st.st_size)
        hit = GELATO_PLUGINS_CACHE.get(path)
        if hit and hit[0] == key:
            return hit[1]
        from hivemind.gelato_skills import plugin_roots

        out = [row["path"] for row in plugin_roots(Path(claude)) if row.get("name") == GELATO_PLUGIN]
        GELATO_PLUGINS_CACHE[path] = (key, out)
        return out

    def _gelato_script(self, tok: str) -> bool:
        if any(seg in (".", "..") for seg in tok.replace("\\", "/").split("/")):
            return False
        target = os.path.normcase(os.path.normpath(tok))
        for c in claude_dirs():
            parent = os.path.normcase(os.path.normpath(os.path.join(c, "plugins", "cache", "gelato-connect", GELATO_PLUGIN)))
            for install in self._gelato_installs(c):
                inst = os.path.normpath(install)
                if (target == os.path.normcase(os.path.join(inst, "scripts", "gelato.py"))
                        and os.path.normcase(os.path.dirname(inst)) == parent
                        and GELATO_VERSION_RE.fullmatch(os.path.basename(inst))
                        and within(real(tok), real(inst)) and os.path.isfile(tok)):
                    return True
        return False

    def _gelato_base(self, agent: str, cmd: str, cwd: str) -> tuple[list[str], int] | None:
        if self.agent_tier(agent) != "manager" or len(cmd) > GELATO_CLI_MAX or "gelato" not in cmd.lower():
            return None
        if any(ch in GELATO_BAD_CHARS for ch in cmd) or re.search(r"~[0-9]", cmd):
            return None
        lexed = self._gelato_lex(cmd)
        if not lexed:
            return None
        toks, ends = lexed
        j = self._gelato_interp(toks)
        if j < 0 or "\\" in cmd[ends[j]:]:
            return None
        low = cmd.lower()
        if any(form.count(".claude") != 1 for form in (low, low.replace("\\", "/"), low.replace("\\", ""))):
            return None
        if toks[j].lower().count(".claude") != 1 or any(".claude" in t.lower() or "~" in t for i, t in enumerate(toks) if i != j):
            return None
        if not self._gelato_script(toks[j]):
            return None
        here = real(cwd or str(self.root))
        if not within(here, real(str(self.root))) or any(within(here, c) or within(here, real(c)) for c in claude_dirs()):
            return None
        return toks, j

    @staticmethod
    def _gelato_body_values(rest: list[str]) -> list[str | None]:
        out: list[str | None] = []
        for i, t in enumerate(rest):
            name, eq, value = t.partition("=")
            if t.startswith("--") and len(name) >= 3 and "--body-file".startswith(name.lower()):
                out.append(value if eq else (rest[i + 1] if i + 1 < len(rest) else None))
        return out

    def _gelato_decision_body(self, value: str) -> bool:
        v = value.replace("\\", "/")
        if not v.startswith(GELATO_DECISIONS_REL):
            prefix, sep, tail = v.rpartition("/" + GELATO_DECISIONS_REL)
            if not sep or os.path.normcase(os.path.normpath(prefix)) != os.path.normcase(os.path.normpath(str(self.root))):
                return False
            v = GELATO_DECISIONS_REL + tail
        name = v[len(GELATO_DECISIONS_REL):]
        return name.endswith(GELATO_BODY_SUFFIX) and bool(GELATO_DRAFT_ID_RE.fullmatch(name[:-len(GELATO_BODY_SUFFIX)]))

    def _gelato_body_ok(self, agent: str, caller: str, cmd: str, lock_cmd: str, cwd: str) -> bool:
        try:
            if caller != "manager" or lock_cmd != cmd:
                return False
            got = self._gelato_base(agent, cmd, cwd)
            if not got or os.path.normcase(real(cwd or str(self.root))) != os.path.normcase(real(str(self.root))):
                return False
            values = self._gelato_body_values(got[0][got[1] + 1:])
            if len(values) != 1 or not values[0] or cmd.count(values[0]) != 1 or not self._gelato_decision_body(values[0]):
                return False
            rest = cmd.replace(values[0], "", 1).lower()
            return not any(LOCKED_CMD_RE.search(t) or self._wild_locked(t) for t in self._texts(rest, rest.replace("\\", "/")))
        except Exception:
            return False

    @staticmethod
    def _gelato_tokens(cmd: str) -> list[str]:
        try:
            lex = shlex.shlex(cmd, posix=True)
            lex.whitespace_split = True
            lex.commenters = ""
            toks = list(lex)
        except ValueError:
            toks = [t.strip("'\"") for t in cmd.split()]
        return toks

    @classmethod
    def _gelato_groups(cls, cmd: str, depth: int = 0) -> list[list[str]]:
        toks = cls._gelato_tokens(cmd)
        groups = [toks]
        if depth < GELATO_NEST_MAX:
            for t in toks:
                if "gelato" in t.lower() and len(t.split()) > 1 and not cls._gelato_name(t):
                    groups += cls._gelato_groups(t, depth + 1)
        return groups

    @staticmethod
    def _gelato_name(part: str) -> bool:
        base = part.replace("\\", "/").lower().rsplit("/", 1)[-1]
        names = [p.rstrip(". ").removeprefix("-m").removesuffix(".exe").removesuffix(".__main__") for p in base.split(":")]
        return any(n.endswith("gelato.py") or n in GELATO_CLI_NAMES for n in names)

    @classmethod
    def _gelato_hits(cls, raw: list[str], literal_only: bool = False) -> list[tuple[int, str, str, str]]:
        toks = [t.replace("`", "").replace("^", "") for t in raw]
        hits = []
        for i, tok in enumerate(toks):
            parts = GELATO_SEG_END_RE.split(tok)
            at = next((k for k, p in enumerate(parts) if cls._gelato_name(p)), -1)
            if at < 0:
                continue
            tail = at < len(parts) - 1
            j = i + 1
            while not tail and j < len(toks) and toks[j].startswith("-"):
                flag = toks[j].lower()
                j += 1
                if "=" not in flag and len(flag) >= 3 and "--state-dir".startswith(flag):
                    j += 1
            verb = "" if tail or j >= len(toks) or toks[j] in GELATO_SEPARATORS else raw[j]
            if verb.lower() in ("commit", "delete"):
                verb = verb.lower()
            elif verb in GELATO_READS or literal_only:
                continue
            hits.append((j, verb, (toks[j + 1:j + 2] or [""])[0], (toks[j + 2:j + 3] or [""])[0]))
        return hits

    def _gelato_write(self, cmd: str, cwd: str) -> GelatoWrite | None:
        cmd = GELATO_CONT_RE.sub("", cmd)
        if "gelato" not in re.sub(r"[\"'\\`^]", "", cmd).lower():
            return None
        if len(cmd) > GELATO_TEXT_MAX:
            return GelatoWrite(GELATO_WRITE_REASON.format(skill="?", command="?")) if re.search(r"commit|delete", cmd, re.I) else None
        groups = self._gelato_groups(cmd)
        hits = [(toks, *hit) for toks in groups for hit in self._gelato_hits(toks)]
        if any(verb not in ("commit", "delete") for _, _, verb, _, _ in hits) and self._only_readers(cmd):
            hits = [(toks, *hit) for toks in groups for hit in self._gelato_hits(toks, True)]
        found = {(skill.lower(), command.lower()) for _, _, _, skill, command in hits}
        for m in GELATO_WRITE_RE.finditer(cmd):
            if (m.group(3).lower(), m.group(4).lower()) not in found:
                return GelatoWrite(GELATO_WRITE_REASON.format(skill=m.group(3), command=m.group(4)))
        cands = None
        taken: list[str] = []
        self.gelato_used = taken
        for raw, j, verb, skill, command in hits:
            args = []
            for t in raw[j + 3:]:
                t = t.replace("`", "").replace("^", "")
                if t in GELATO_SEPARATORS:
                    break
                args.append(t)
            if cands is None and len(hits) <= GELATO_RUNS_MAX:
                cands = self._gelato_cands()
            if verb not in ("commit", "delete") or not cands or not self._gelato_confirmed(verb, skill, command, args, cwd, cands, taken):
                return GelatoWrite(GELATO_WRITE_REASON.format(skill=skill or "?", command=command or "?"))
        return None

    def _gelato_cands(self) -> list[tuple[float, str, str]]:
        try:
            folder = os.path.join(str(self.root), ".hivemind", "gelato", "decisions")
            now = time.time()
            cands = []
            with os.scandir(folder) as it:
                for entry in islice(it, GELATO_SCAN_MAX):
                    if not entry.name.endswith(".json") or entry.name.endswith(GELATO_BODY_SUFFIX):
                        continue
                    st = entry.stat(follow_symlinks=False)
                    if stat.S_ISREG(st.st_mode) and st.st_size <= GELATO_DECISION_MAX and abs(now - st.st_mtime) <= GELATO_FRESH_S + GELATO_SKEW_S:
                        cands.append((st.st_mtime, entry.name[:-5], entry.path))
            cands.sort(reverse=True)
            return cands[:GELATO_CHECK_MAX]
        except Exception:
            return []

    def _gelato_confirmed(self, verb: str, skill: str, command: str, args: list[str], cwd: str, cands: list[tuple[float, str, str]],
                          taken: list[str]) -> bool:
        try:
            if len(args) % 2:
                return False
            names, values = args[::2], args[1::2]
            if (len(set(names)) != len(names) or any(not n.startswith("--") or "=" in n for n in names)
                    or any(not v or v.startswith("-") for v in values)):
                return False
            flags = dict(zip(names, values, strict=True))
            gelato = os.path.join(str(self.root), ".hivemind", "gelato")
            folder = os.path.join(gelato, "decisions")
            now = time.time()
            for _, stem, path in cands:
                try:
                    if (stem not in taken and self._gelato_match(folder, stem, path, verb, skill, command, names, flags, cwd, now)
                            and not self._gelato_done(gelato, stem)):
                        taken.append(stem)
                        return True
                except Exception:
                    continue
            return False
        except Exception:
            return False

    @staticmethod
    def _gelato_done(gelato: str, stem: str) -> bool:
        for path in (os.path.join(gelato, "outcomes", f"{stem}.json"), os.path.join(gelato, "decisions", f"{stem}{GELATO_USED_SUFFIX}")):
            try:
                os.stat(path)
            except FileNotFoundError:
                continue
            except OSError:
                return True
            return True
        return False

    def _gelato_match(self, folder: str, stem: str, path: str, verb: str, skill: str, command: str, names: list[str], flags: dict, cwd: str,
                      now: float) -> bool:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_BINARY", 0))
        try:
            raw = os.read(fd, GELATO_DECISION_MAX + 1)
        finally:
            os.close(fd)
        if command.encode() not in raw:
            return False
        data = json.loads(raw)
        draft = data.get("draft") if isinstance(data, dict) else None
        if data.get("decision") != "confirm" or data.get("id") != stem or not isinstance(draft, dict) or draft.get("id") != stem:
            return False
        if (draft.get("skill"), draft.get("command"), draft.get("tier")) != (skill, command, verb):
            return False
        facility = draft.get("facility")
        args = draft.get("args")
        if not isinstance(facility, dict) or not isinstance(args, dict) or flags.get("--facility") != facility.get("code"):
            return False
        has_body = draft.get("body") is not None or bool(data.get("body_file"))
        expected = {"--facility", "--session-id", *(f"--{k}" for k in args), *(["--body-file"] if has_body else [])}
        if set(flags) != expected or any(flags[f"--{k}"] != str(v) for k, v in args.items()):
            return False
        order = [n for n in names if n[2:] in args]
        if order != [f"--{k}" for k in sorted(args)]:
            return False
        at = datetime.strptime(str(data.get("at")), "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC).timestamp()
        if not -GELATO_SKEW_S <= now - at <= GELATO_FRESH_S:
            return False
        if not has_body:
            return True
        body = os.path.join(folder, f"{stem}{GELATO_BODY_SUFFIX}")
        given = flags["--body-file"]
        named = given if os.path.isabs(given) else os.path.join(cwd or str(self.root), given)
        if os.path.normcase(real(named)) != os.path.normcase(real(body)) or data.get("body_file") != f"decisions/{stem}{GELATO_BODY_SUFFIX}":
            return False
        with open(body, "rb") as f:
            return hashlib.sha256(f.read()).hexdigest() == data.get("body_sha")

    @staticmethod
    def _lex_tokens(cmd: str) -> list[list[tuple[int, int]]] | None:
        if any(q in cmd for q in SMART_QUOTES) or any(x in cmd for x in ("<<", "@'", '@"', "$'", '$"')):
            return None
        segs: list[list[tuple[int, int]]] = [[]]
        start = None
        i, n = 0, len(cmd)
        while i < n:
            ch = cmd[i]
            if ch in "'\"":
                j = cmd.find(ch, i + 1)
                if j < 0:
                    return None
                body = cmd[i + 1:j]
                if ch == '"' and ("$" in body or "`" in body or body.endswith("\\")):
                    return None
                if start is None:
                    start = i
                i = j + 1
                continue
            if ch in "`#" or (ch == "\\" and cmd[i + 1:i + 2] in ("'", '"', "\n", "\r", "`")):
                return None
            if ch in " \t;&|\n\r()":
                if start is not None:
                    segs[-1].append((start, i))
                    start = None
                if ch not in " \t":
                    segs.append([])
            elif start is None:
                start = i
            i += 1
        if start is not None:
            segs[-1].append((start, n))
        return [s for s in segs if s]

    @classmethod
    def _hm_start(cls, words: list[str]) -> int:
        i = 0
        while i < len(words) and re.fullmatch(r"[A-Za-z_]\w*=[^\s'\"$%]*", words[i]):
            i += 1
        if i + 1 < len(words) and words[i].lower() in ("uv", "uv.exe") and words[i + 1] == "run":
            i += 2
            while i < len(words) and words[i].startswith("--") and "=" not in words[i] and words[i] not in UV_VALUE_FLAGS:
                i += 1
        return i if i < len(words) and cls._is_hm(words[i]) else -1

    @classmethod
    def _scrub_plain(cls, cmd: str) -> str | None:
        segs = cls._lex_tokens(cmd)
        if not segs:
            return None
        spans: list[tuple[int, int]] = []
        for toks in segs:
            words = [cmd[s:e] for s, e in toks]
            p = cls._hm_start(words)
            if p < 0:
                continue
            log = [w.lower() for w in words[p + 1:p + 3]] == ["task", "log"]
            for j in range(p + 1, len(words)):
                m = PLAIN_VALUE_RE.match(words[j])
                if log and m and not m.group(1) and j > p + 3 and not WRITE_WORD_RE.search(words[j]) and not INLINE_CODE_RE.search(words[j]):
                    spans.append(toks[j])
                    continue
                if m and m.group(1) and m.group(1)[:-1] in PLAIN_FLAGS:
                    spans.append((toks[j][0] + len(m.group(1)), toks[j][1]))
                elif m and not m.group(1) and words[j - 1] in PLAIN_FLAGS:
                    spans.append(toks[j])
        if not spans:
            return None
        out = cmd
        for s, e in sorted(spans, reverse=True):
            out = out[:s] + "''" + out[e:]
        return out

    def _plain_rest_reads(self, scrubbed: str) -> bool:
        if WRITE_WORD_RE.search(scrubbed) or INLINE_CODE_RE.search(scrubbed):
            return False
        if any(self._risky_target(t) for t in self._redirect_targets(scrubbed)):
            return False
        for seg in self._segments(scrubbed):
            p = self._program_start(seg)
            if p < len(seg) and self._is_hm(seg[p]):
                continue
            if not self._seg_reads(seg):
                return False
        return True

    @staticmethod
    def _texts(low: str, lowp: str, paths: bool = True) -> list[str]:
        out = [lowp]
        if "\\" in low or "`" in low:
            joined = CONT_RE.sub("", low)
            joined_p = joined.replace("\\", "/")
            out += [ESCAPE_CHARS_RE.sub("", joined), joined_p.replace("`", "")]
            if joined != low:
                out.append(joined_p)
        return [path_text(t) for t in out] if paths else out

    def _hivemind_root_write(self, segments: list[list[str]], target: str = ".hivemind") -> bool:
        for seg in segments:
            p = self._program_start(seg)
            if p >= len(seg):
                continue
            name = PurePosixPath(norm(seg[p])).name.lower().removesuffix(".exe")
            args = seg[p + 1:]
            if name == "git":
                if not self._git_writes(args):
                    continue
            elif name in TEXT_PROGRAMS or self._seg_reads(seg[p:]):
                continue
            for a in args:
                if any(c.isspace() for c in a):
                    continue
                cands = [a]
                if a.startswith("-"):
                    head, sep, val = a.partition("=")
                    if not sep:
                        head, sep, val = a.partition(":")
                    if sep:
                        cands.append(val)
                    if not a.startswith("--") and len(a) > 2:
                        cands.append(a[2:])
                for c in cands:
                    if self._is_hivemind_root(c, target):
                        return True
        return False

    @staticmethod
    def _is_hivemind_root(tok: str, target: str = ".hivemind") -> bool:
        if target == ".hivemind" and BARE_RE.sub("", tok).lower() == target:
            return True
        raw = norm(CONT_RE.sub("", tok)).replace("`", "").lower()
        for text in (path_text(raw), posixpath.normpath(raw.replace("'", "").replace('"', "") or ".")):
            p = norm_rel(text)
            while p.startswith("./"):
                p = p[2:]
            p = posixpath.normpath(p.rstrip("/") or ".")
            if p == target or p.endswith("/" + target):
                return True
            head, _, last = p.rpartition("/")
            if target != ".hivemind" and (head == ".hivemind" or head.endswith("/.hivemind")) and Policy._wild_could_be(last, target.rpartition("/")[2]):
                return True
        return False

    def _hivemind_short_name(self, cmd: str, segments: list[list[str]]) -> bool:
        targets = list(self._redirect_targets(cmd))
        for seg in segments:
            p = self._program_start(seg)
            if p < len(seg) and PurePosixPath(norm(seg[p])).name.lower().removesuffix(".exe") in TEXT_PROGRAMS:
                continue
            targets += [t for t in seg[p:] if not any(c.isspace() for c in t)]
        return any(HM_SHORT_RE.search(norm(t).strip("'\"")) for t in targets)

    @staticmethod
    def _sender_rule(agent: str, caller: str, segments: list[list[str]]) -> str | None:
        for seg in segments:
            names = [PurePosixPath(norm(x)).name.lower().removesuffix(".exe") for x in seg[:3]]
            if names[:3] == ["hm", "msg", "send"] or names[:3] == ["hivemind", "msg", "send"]:
                rest = [x for x in seg[3:]]
                i = 0
                while i < len(rest) and rest[i].startswith("-"):
                    i += 2 if rest[i] in ("--task",) else 1
                sender = rest[i] if i < len(rest) else ""
                if not re.fullmatch(r"[\w-]+", sender or ""):
                    return f"Hivemind: write your own id ('{caller}') as the sender, as plain text."
                if re.sub(r"-(chat|deep)$", "", sender.lower()) != caller:
                    return f"Hivemind: {agent} may only send messages as itself ('{caller}'), not as '{sender}'."
        return None

    def _nested(self, agent: str, caller: str, segments: list[list[str]], depth: int) -> str | None:
        for seg in segments:
            enc, code = self._shell_code(seg)
            if enc:
                return ENC_REASON
            if code is None:
                continue
            if depth >= SHELL_DEPTH:
                return NEST_REASON
            inner = self._segments(code)
            lowc = code.lower().replace("\\", "/")
            reason = self._sender_rule(agent, caller, inner) or self._hook_run(code, inner)
            if not reason and self._cd_hivemind(inner, lowc, code):
                reason = CD_REASON
            if not reason and (self._hivemind_root_write(inner) or self._hivemind_root_write(inner, GELATO_ROOT)):
                reason = LOCKED_REASON
            reason = reason or self._hm_rules(agent, caller, code, inner) or self._nested(agent, caller, inner, depth + 1)
            if reason:
                return reason
        return None

    @classmethod
    def _shell_code(cls, seg: list[str]) -> tuple[bool, str | None]:
        p = cls._program_start(seg)
        if p >= len(seg):
            return False, None
        name = PurePosixPath(norm(seg[p])).name.lower().removesuffix(".exe")
        args = seg[p + 1:]
        if name in PS_SHELLS:
            i = 0
            while i < len(args):
                a = args[i]
                if PS_ENC_RE.match(a):
                    return True, None
                if PS_CODE_RE.match(a):
                    return False, " ".join(args[i + 1:])
                if PS_FILE_RE.match(a):
                    return False, None
                if a.startswith(("-", "/")):
                    i += 2 if "-" + a[1:].lower() in PS_VALUE_FLAGS else 1
                    continue
                return False, " ".join(args[i:])
            return False, None
        if name == "cmd":
            for i, a in enumerate(args):
                if a[:2].lower() in ("/c", "/k", "/r"):
                    return False, " ".join([a[2:], *args[i + 1:]]).strip()
            return False, None
        if name == "wsl":
            i = 0
            while i < len(args):
                a = args[i]
                if a in ("-e", "--exec"):
                    return False, shlex.join(args[i + 1:])
                if a == "--":
                    return False, " ".join(args[i + 1:])
                if a in WSL_VALUE_FLAGS:
                    i += 2
                    continue
                if a.startswith("-"):
                    i += 1
                    continue
                return False, " ".join(args[i:])
            return False, None
        if name == "busybox":
            return False, shlex.join(args) if args else None
        if name in POSIX_SHELLS:
            i = 0
            code = False
            while i < len(args):
                a = args[i]
                if a in POSIX_VALUE_FLAGS:
                    i += 2
                    continue
                if a == "--command" or a.startswith("--command="):
                    return False, a.split("=", 1)[1] if "=" in a else (args[i + 1] if i + 1 < len(args) else "")
                if POSIX_CODE_FLAG_RE.match(a):
                    code = True
                    i += 1
                    continue
                if a.startswith(("-", "+")):
                    i += 1
                    continue
                return False, a if code else None
            return False, "" if code else None
        return False, None

    def _raw_hm(self, caller: str, cmd: str, texts: list[str]) -> str | None:
        user_only = any(RAW_USER_ONLY_RE.search(t) for t in texts)
        manager_only = caller != "manager" and any(RAW_MANAGER_RE.search(t) for t in texts)
        if not (user_only or manager_only) or self._quoted_reads(cmd):
            return None
        return USER_ONLY_REASON if user_only else MANAGER_ONLY_REASON

    def _raw_hm_branch(self, cmd: str, texts: list[str]) -> bool:
        return any(HM_BRANCH_RAW_RE.search(t) for t in texts) and not self._quoted_reads(cmd)

    def _quoted_reads(self, cmd: str) -> bool:
        quoted = self._quoted_segments(cmd)
        return not re.search(r"[`$]", cmd) and bool(quoted) and all(self._fallback_safe(seg) for seg in quoted)

    @staticmethod
    def _quoted_segments(cmd: str) -> list[list[str]]:
        lex = shlex.shlex(cmd.replace("\\", "/"), posix=True, punctuation_chars=";&|()<>\n")
        lex.whitespace = " \t\r"
        lex.whitespace_split = True
        out: list[list[str]] = [[]]
        try:
            for tok in lex:
                if tok and set(tok) <= set(";&|()\n"):
                    out.append([])
                elif tok:
                    out[-1].append(tok)
        except ValueError:
            return []
        return [seg for seg in out if seg]

    @classmethod
    def _fallback_safe(cls, seg: list[str]) -> bool:
        p = cls._program_start(seg)
        if p >= len(seg):
            return True
        name = PurePosixPath(norm(seg[p])).name.lower().removesuffix(".exe")
        if name not in FALLBACK_SAFE or cls._reader_writes(name, seg[p + 1:]):
            return False
        if name == "git" and any(a.startswith("-c") or a in ("--config-env", "--exec-path") for a in seg[p + 1:]):
            return False
        return True

    @staticmethod
    def _reader_writes(name: str, args: list[str]) -> bool:
        if name == "find":
            return any(a.lower() in FIND_WRITE_ACTIONS for a in args)
        if name == "yq":
            return any(a == "--inplace" or a.startswith("--inplace=") or re.fullmatch(r"-[A-Za-z]*i[A-Za-z]*", a) for a in args)
        if name == "uniq":
            return len([a for a in args if not a.startswith("-")]) > 1
        if name in ("tree", "sort"):
            return any(a == "--output" or a.startswith("--output=") or (a.startswith("-") and not a.startswith("--") and "o" in a[1:]) for a in args)
        if name == "less":
            return any(a.lower().startswith("--log-file") or (a.startswith("-") and not a.startswith("--") and "o" in a[1:].lower()) for a in args)
        return False

    @staticmethod
    def _wild_could_be(seg: str, name: str) -> bool:
        if seg == name:
            return True
        if not any(c in seg for c in WILD_CHARS):
            return False
        pat = VAR_REF_RE.sub("*", seg)
        pat = re.sub(r"\{[^}]*\}?", "*", pat).replace("$", "*").replace("%", "*")
        return fnmatch.fnmatchcase(name, pat)

    @staticmethod
    def _only_wild(seg: str) -> bool:
        pat = re.sub(r"\{[^}]*\}?", "*", VAR_REF_RE.sub("*", seg)).replace("$", "*").replace("%", "*")
        return set(pat) <= {"*"}

    @classmethod
    def _control_text(cls, texts: list[str]) -> bool:
        homes = _control_homes(True)
        for t in texts:
            if trust.CONTROL_NAME_RE.search(t) or trust.CONTROL_HOME_RE.search(t) or trust.CD_HOME_RE.search(t) or ".hivemind/accounts.json" in t or any(h in t for h in homes):
                return True
            u = re.sub(r"\$\{?(?:env:)?hivemind_home\}?", "/.hivemind", t)
            for h in homes:
                u = u.replace(h, "/.hivemind")
            if cls._wild_locked(u, CONTROL_FILES):
                return True
        return False

    @classmethod
    def _wild_gelato_locked(cls, a: str, b: str, c: str) -> bool:
        if not any(x in WILD_CHARS for seg in (a, b, c) for x in seg) or (cls._only_wild(b) and cls._only_wild(c)):
            return False
        return (cls._wild_could_be(a, ".hivemind") and cls._wild_could_be(b, "gelato")
                and (cls._wild_could_be(c, "decisions") or cls._wild_could_be(c, "contract.md")))

    @classmethod
    def _wild_locked(cls, text: str, names: tuple[str, ...] = LOCKED_NAMES) -> bool:
        if not any(c in text for c in WILD_CHARS):
            return False
        for m in PATH_TOKEN_RE.finditer(text[:20000]):
            tok = m.group(0)
            if not any(c in tok for c in WILD_CHARS):
                continue
            segs = tok.split("/")
            for i, s in enumerate(segs):
                wild = any(c in s for c in WILD_CHARS)
                if wild and names is CONTROL_FILES and len(re.sub(r"[*?\[\]{}$%]", "", VAR_REF_RE.sub("", s))) >= 8 and any(cls._wild_could_be(s, x) for x in names):
                    return True
                if wild and names is LOCKED_NAMES and s.startswith((".hiv", "hivemi")):
                    return True
                if i + 1 >= len(segs):
                    continue
                n = segs[i + 1]
                nwild = any(c in n for c in WILD_CHARS)
                if names is LOCKED_NAMES and i + 2 < len(segs) and cls._wild_gelato_locked(s, n, segs[i + 2]):
                    return True
                if not (wild or nwild):
                    continue
                if wild and nwild and cls._only_wild(s) and cls._only_wild(n):
                    continue
                if cls._wild_could_be(s, ".hivemind") and any(cls._wild_could_be(n, x) for x in names):
                    return True
        return False

    def _hm_rules(self, agent: str, caller: str, cmd: str, segments: list[list[str]]) -> str | None:
        manager = caller == "manager"
        for inv in self._hm_invocations(cmd, segments):
            if not inv:
                continue
            sub, second = self._hm_words(inv)
            if sub not in HM_ALLOWED_SUB:
                return HM_SUB_REASON
            if sub == "worker" and not manager:
                return "Hivemind: only the manager creates and removes workers."
            if sub == "task" and second in ("approve", "merge", "done"):
                return "Hivemind: only the user approves and merges tasks."
            if sub == "watch":
                if second in WATCH_USER_ONLY:
                    return USER_ONLY_REASON
                if second == "list":
                    if not manager:
                        given = [t for t in inv if self._flag_prefix(t, "--agent")]
                        wanted = self._flag_value(inv, "--agent").casefold()
                        if len(given) != 1 or not wanted or wanted not in (agent.lower(), caller):
                            return "Hivemind: agents may only list their own watcher notes (hm watch list --agent <your id>, given once)."
                elif not manager:
                    return "Hivemind: only the manager writes and clears watcher notes."
                if second == "note" and PLAIN_BAD_RE.search(cmd):
                    return PLAIN_REASON
        if WATCH_NOTE_RAW_RE.search(cmd) and PLAIN_BAD_RE.search(cmd) and self._shlex_fails(cmd):
            return PLAIN_REASON
        return None

    def _hm_branch(self, cmd: str, segments: list[list[str]], depth: int = 0) -> bool:
        if any(inv and self._task_branch(inv) for inv in self._hm_invocations(cmd, segments)):
            return True
        if depth >= SHELL_DEPTH:
            return False
        for seg in segments:
            code = self._shell_code(seg)[1]
            if code and self._hm_branch(code, self._segments(code), depth + 1):
                return True
        return False

    @classmethod
    def _task_branch(cls, inv: list[str]) -> bool:
        sub, second = cls._hm_words(inv)
        if sub != "task":
            return False
        if second == "new":
            return cls._task_new_branch(inv)
        return second not in TASK_NO_BRANCH_SUBS

    @classmethod
    def _task_new_branch(cls, inv: list[str]) -> bool:
        words = [cls._bare(CONT_RE.sub("", t)) for t in inv]
        for w in words[words.index("new") + 1:]:
            if "$" in w or w.startswith("@") or (w.startswith("-") and w.split("=", 1)[0] not in TASK_NEW_FLAGS):
                return True
        return False

    @classmethod
    def _hm_words(cls, inv: list[str]) -> tuple[str, str]:
        words, i = [], 0
        while i < len(inv) and len(words) < 2:
            b = cls._bare(CONT_RE.sub("", inv[i]))
            if b.startswith("-") and len(b) > 1:
                i += 2 if "=" not in b and cls._flag_prefix(b, "--theme") else 1
                continue
            words.append(b)
            i += 1
        if not words:
            words = [cls._bare(inv[0])]
        return words[0], words[1] if len(words) > 1 else ""

    @staticmethod
    def _bare(tok: str) -> str:
        return BARE_RE.sub("", tok).lower()

    @classmethod
    def _flag_prefix(cls, tok: str, flag: str) -> bool:
        head = cls._bare(tok).split("=", 1)[0]
        return len(head) >= 3 and flag.startswith(head)

    @classmethod
    def _flag_value(cls, inv: list[str], flag: str) -> str:
        for i, t in enumerate(inv):
            if not cls._flag_prefix(t, flag):
                continue
            if "=" in t:
                return t.split("=", 1)[1].strip("'\"")
            return inv[i + 1].strip("'\"") if i + 1 < len(inv) else ""
        return ""

    @classmethod
    def _is_hm(cls, tok: str) -> bool:
        return PurePosixPath(norm(tok)).name.lower() in HM_EXES or cls._bare(tok) in HM_EXES

    @classmethod
    def _saps_invocation(cls, args: list[str]) -> list[str] | None:
        target, listed, pos = "", [], []
        i = 0
        while i < len(args):
            a = args[i]
            if a.startswith("-") and len(a) > 1:
                name, sep, val = a[1:].partition(":")
                name = cls._bare(name)
                step = 1 if sep else 2
                value = val if sep else (args[i + 1] if i + 1 < len(args) else "")
                if name and ("filepath".startswith(name) or name in ("path", "pspath")):
                    target = value
                elif name and ("argumentlist".startswith(name) or name == "args"):
                    listed.append(value)
                elif not sep and any(s.startswith(name) for s in SAPS_SWITCHES):
                    step = 1
                i += step
                continue
            pos.append(a)
            i += 1
        if not target and pos:
            target = pos.pop(0)
        if not cls._is_hm(target):
            return None
        return [x for part in listed + pos for x in re.split(r"[\s,]+", part.strip("'\"")) if x.strip("'\"")]

    @staticmethod
    def _shlex_fails(cmd: str) -> bool:
        try:
            shlex.split(cmd.replace("\\", "/"), posix=True)
        except ValueError:
            return True
        return False

    @staticmethod
    def _env_dirs(cmd: str) -> list[str]:
        out = []
        for part in re.split(r"[;&|\n()]+|\bthen\b|\bdo\b", cmd):
            try:
                toks = shlex.split(part.replace("\\", "/"), posix=True)
            except ValueError:
                toks = part.replace("\\", "/").split()
            for i, t in enumerate(toks):
                if PurePosixPath(norm(t)).name.lower().removesuffix(".exe") != "env":
                    continue
                j = i + 1
                while j < len(toks):
                    tok = toks[j]
                    if tok in ("-C", "--chdir") and j + 1 < len(toks):
                        out.append(toks[j + 1])
                        j += 2
                    elif tok.startswith("--chdir="):
                        out.append(tok.split("=", 1)[1])
                        j += 1
                    elif tok.startswith("-C") and len(tok) > 2:
                        out.append(tok[2:])
                        j += 1
                    elif tok in ("-u", "--unset"):
                        j += 2
                    elif tok.startswith("-") or re.match(r"^\w+=", tok):
                        j += 1
                    else:
                        break
        return out

    def _cd_hivemind(self, segments: list[list[str]], lowp: str, cmd: str = "") -> bool:
        targets = []
        for seg in segments:
            if PurePosixPath(norm(seg[0])).name.lower().removesuffix(".exe") in CD_VERBS:
                t = next((x for x in seg[1:] if not x.startswith("-")), None)
                if t:
                    targets.append(t)
        if cmd and "env" in cmd.lower():
            targets += self._env_dirs(cmd)
        if not targets:
            return False
        whole = path_text(lowp)
        has_up = bool(CD_UP_RE.search(whole))
        has_locked = bool(CD_LOCKED_NAME_RE.search(whole))
        for t in targets:
            p = norm_rel(path_text(t.replace("`", "")))
            while p.startswith("./"):
                p = p[2:]
            p = p.rstrip("/")
            if p == ".hivemind" or p.endswith("/.hivemind") or CD_LOCKED_SEQ_RE.search(p):
                return True
            if p.startswith(".hivemind/") or "/.hivemind/" in p:
                if CD_WORK_RE.search(p):
                    if has_up:
                        return True
                elif has_up or has_locked:
                    return True
        return False

    @staticmethod
    def _uv_module(seg: list[str], i: int) -> str | None:
        t = seg[i]
        if t in ("-m", "--module"):
            return seg[i + 1] if i + 1 < len(seg) else ""
        if t.startswith("--module="):
            return t.split("=", 1)[1]
        if t.startswith("-m") and len(t) > 2:
            return t[2:]
        return None

    @classmethod
    def _program_start(cls, seg: list[str]) -> int:
        i = 0
        uv = False
        while i < len(seg):
            tok = seg[i]
            name = PurePosixPath(norm(tok)).name.lower()
            if re.match(r"^\w+=", tok) or name in WRAPPERS or tok in ("{", "!"):
                i += 1
                continue
            if name in UV_RUNNERS:
                uv = True
                i += 1
                continue
            if tok.lower() in RUNNER_WORDS:
                i += 1
                continue
            if uv and tok.startswith("-"):
                if cls._uv_module(seg, i) is not None:
                    return i
                i += 2 if tok in UV_VALUE_FLAGS else 1
                continue
            return i
        return len(seg)

    @classmethod
    def _py_target(cls, seg: list[str]) -> tuple[str, str, int] | None:
        p = cls._program_start(seg)
        if p >= len(seg):
            return None
        mod = cls._uv_module(seg, p) if seg[p].startswith("-") else None
        if mod is not None:
            return "m", mod, p + (2 if seg[p] in ("-m", "--module") else 1)
        name = PurePosixPath(norm(seg[p])).name.lower().removesuffix(".exe")
        if not PY_PROG_RE.match(name):
            return None
        i = p + 1
        while i < len(seg):
            t = seg[i]
            if re.fullmatch(r"-\d[\d.]*", t):
                i += 1
                continue
            if t == "--" or not t.startswith("-") or t == "-":
                return None
            if t.startswith("--"):
                i += 1
                continue
            body = t[1:]
            nxt = i + 1
            for j, ch in enumerate(body):
                if ch in "mc":
                    rest = body[j + 1:]
                    if rest:
                        return ch, rest, i + 1
                    return ch, (seg[i + 1] if i + 1 < len(seg) else ""), i + 2
                if ch in "WX":
                    if not body[j + 1:]:
                        nxt = i + 2
                    break
                if ch not in "bBdEhiIOPqRsSuvx":
                    break
            i = nxt
        return None

    @classmethod
    def _python_target(cls, seg: list[str]) -> tuple[str, str] | None:
        t = cls._py_target(seg)
        return (t[0], t[1]) if t else None

    def _hook_run(self, cmd: str, segments: list[list[str]]) -> str | None:
        for seg in segments:
            p = self._program_start(seg)
            if p >= len(seg):
                continue
            if PurePosixPath(norm(seg[p])).name.lower().removesuffix(".exe") == "hivemind-hook":
                return HOOK_RUN_REASON
            t = self._python_target(seg)
            if not t:
                if PY_PROG_RE.match(PurePosixPath(norm(seg[p])).name.lower().removesuffix(".exe")):
                    args, i = seg[p + 1:], 0
                    while i < len(args) and args[i].startswith("-"):
                        i += 2 if args[i] in ("-W", "-X") else 1
                    target = posixpath.normpath(args[i].lower()) if i < len(args) else ""
                    if target.endswith(("hivemind/__main__.py", "hivemind/cli.py")) or re.search(r"(^|/)hivemind/?$", target):
                        return HOOK_RUN_REASON
                continue
            module = t[1].lower()
            if t[0] == "m" and module != "hivemind" and re.search(r"(^|\.)hivemind(\.|$)", module):
                return HOOK_RUN_REASON
            if t[0] == "c":
                spots = [m.start() for m in PY_CODE_FLAG_RE.finditer(cmd)] or [0]
                if any(HM_IMPORT_RE.search(cmd[s:s + 4000]) for s in spots):
                    return HOOK_RUN_REASON
        return None

    def _hm_invocations(self, cmd: str, segments: list[list[str]]) -> list[list[str]]:
        out = []
        for seg in segments:
            p = self._program_start(seg)
            for i, tok in enumerate(seg):
                if self._is_hm(tok) and (i == p or (i > 0 and seg[i - 1].lower() in HM_RUNNERS)):
                    out.append([t.strip("'\"") for t in seg[i + 1:]])
            if p < len(seg) and PurePosixPath(norm(seg[p])).name.lower().removesuffix(".exe") in SAPS_NAMES:
                inv = self._saps_invocation(seg[p + 1:])
                if inv is not None:
                    out.append(inv)
            t = self._py_target(seg)
            if t and t[0] == "m" and t[1] == "hivemind":
                out.append([x.strip("'\"") for x in seg[t[2]:]])
        for m in HM_PY_RE.finditer(cmd):
            out.append(cmd[m.start(4):].split())
        return out

    @staticmethod
    def _core_args(args: list[str]) -> list[str]:
        out, i = [], 0
        while i < len(args):
            a = args[i]
            if a in PKG_DIR_FLAGS:
                i += 2
                continue
            if "=" in a and a.split("=", 1)[0] in PKG_DIR_FLAGS:
                i += 1
                continue
            out.append(a)
            i += 1
        return out

    @classmethod
    def _test_run(cls, args: list[str]) -> bool:
        args = cls._core_args(args)
        pos = [a for a in args if not a.startswith("-")]
        if not pos:
            return bool(args) and all(a in VERSION_FLAGS for a in args)
        first = pos[0].lower()
        if first in NO_EDIT_TEST_WORDS:
            return True
        return first in ("run", "run-script") and len(pos) > 1 and pos[1].lower().startswith(("test", "check", "typecheck"))

    def _no_edit_changes(self, cmd: str, w: dict | None = None, depth: int = 0) -> bool:
        if self._unquoted_redirect(cmd) or IO_WRITE_RE.search(cmd):
            return True
        for seg in self._segments(cmd):
            if any(t in ("--fix", "--write") or t.startswith(("--fix=", "--write=")) or t.lower().split("=", 1)[0] in SNAPSHOT_FLAGS for t in seg):
                return True
            p = self._program_start(seg)
            if p >= len(seg):
                continue
            prog = PurePosixPath(norm(seg[p])).name.lower().removesuffix(".exe")
            args = seg[p + 1:]
            if prog in PKG_MANAGERS or prog in NO_EDIT_TOOLS:
                args = self._core_args(args)
            if prog in NO_EDIT_PKG_RUNNERS or (prog in PKG_MANAGERS and args[:1] in (["dlx"], ["exec"], ["x"])):
                rest = [a for a in args if not a.startswith("-") and a not in ("dlx", "exec", "x", "run")]
                if rest:
                    prog = PurePosixPath(norm(rest[0])).name.lower().removesuffix(".exe")
                    args = args[args.index(rest[0]) + 1:]
            if prog in NO_EDIT_PROGRAMS or prog in NO_EDIT_FORMATTERS:
                return True
            if prog in NO_EDIT_EDITORS and not (args and all(a in VERSION_FLAGS for a in args)):
                return True
            if prog in SNAPSHOT_PROGS and any(a in ("-u", "--update") or a.lower().startswith("--update") for a in args):
                return True
            if p > 0 and PurePosixPath(norm(seg[p - 1])).name.lower().removesuffix(".exe") in UV_RUNNERS and prog in NO_EDIT_UV_WRITES:
                return True
            if prog in SHELLS:
                enc, code = self._shell_code(seg)
                if enc or code is None or depth >= SHELL_DEPTH or self._no_edit_changes(code, w, depth + 1):
                    return True
                continue
            t = self._py_target(seg)
            if t is not None:
                if t[0] == "c" or (t[1].split(".")[0].lower() not in NO_EDIT_PY_MODULES and not (t[1] == "json.tool" and self._seg_reads(seg[p:]))):
                    return True
            elif PY_PROG_RE.match(prog) and any(not a.startswith("-") for a in args):
                return True
            if prog in NO_EDIT_INTERPRETERS and not (args and all(a in VERSION_FLAGS for a in args)):
                return True
            if PurePosixPath(prog).suffix in SCRIPT_RUN_EXTS:
                return True
            if prog in NO_EDIT_TOOLS and not self._test_run(args):
                return True
            if prog == "tsc" and not any(a.lower() == "--noemit" for a in args):
                return True
            if prog == "dd" and any(a.lower().startswith("of=") for a in args):
                return True
            if prog in ("awk", "gawk") and any(a == "inplace" or a.startswith("-i") for a in args):
                return True
            if self._reader_writes(prog, args):
                return True
            if prog in ("sed", "perl") and any(
                a == "--in-place" or a.startswith("--in-place=") or (a.startswith("-") and not a.startswith("--") and "i" in a[1:]) for a in args
            ):
                return True
            if prog == "ruff" and next((a for a in args if not a.startswith("-")), "") == "format":
                return True
            if prog == "git" and self._git_writes(args):
                return True
        return False

    @staticmethod
    def _git_writes(args: list[str]) -> bool:
        i = 0
        while i < len(args) and args[i].startswith("-"):
            i += 2 if args[i] in GIT_VALUE_FLAGS else 1
        if i >= len(args):
            return False
        sub, rest = args[i].lower(), args[i + 1:]
        if sub == "notes":
            return bool(rest) and rest[0].lower() not in ("list", "show", "get-ref")
        if sub == "branch":
            flags = [a for a in rest if a.startswith("-")]
            if any(a.split("=", 1)[0] in BRANCH_WRITE_FLAGS for a in flags):
                return True
            return not flags and any(not a.startswith("-") for a in rest)
        if sub not in NO_EDIT_GIT:
            return False
        if sub == "stash" and rest[:1] in (["list"], ["show"]):
            return False
        if sub == "tag" and ("-l" in rest or "--list" in rest or all(a.startswith("-") for a in rest)):
            return False
        return True

    @classmethod
    def _unquoted_redirect(cls, cmd: str) -> bool:
        return next(cls._redirect_targets(cmd), None) is not None

    @staticmethod
    def _risky_target(target: str) -> bool:
        t = target.strip().lower()
        if not t.strip("'\"") or any(c in t for c in "$%*?[{`") or SHORT_NAME_RE.search(t):
            return True
        for s in (path_text(t.replace("\\", "/")), path_text(ESCAPE_CHARS_RE.sub("", t))):
            if ".hiv" in s or "hivemi" in s or "heartbeat" in s or trust.CONTROL_NAME_RE.search(s) or s.startswith("approvals/") or any(h in s for h in _control_homes(True)):
                return True
        return False

    @staticmethod
    def _redirect_targets(cmd: str):
        i, n, quote = 0, len(cmd), ""
        while i < n:
            ch = cmd[i]
            if quote:
                if ch == quote:
                    quote = ""
                elif ch == "\\" and quote == '"':
                    i += 1
                i += 1
                continue
            if ch in "'\"":
                quote = ch
                i += 1
                continue
            if ch == ">":
                j = i + 1
                while j < n and cmd[j] == ">":
                    j += 1
                if j < n and cmd[j] == "&":
                    if FD_WORD_RE.match(cmd, j + 1):
                        i = j + 1
                        continue
                    j += 1
                k = j
                while k < n and cmd[k] in " \t":
                    k += 1
                m = re.match(r"(?:'[^']*'|\"[^\"]*\"|[^\s;&|<>()'\"])+", cmd[k:])
                raw = m.group(0) if m else ""
                i = k + len(raw) if raw else j
                if raw.replace("'", "").replace('"', "").lower() in NULL_TARGETS:
                    continue
                yield raw
                continue
            i += 1

    @staticmethod
    def _segments(cmd: str) -> list[list[str]]:
        parts = re.split(r"[;&|\n()]+|\bthen\b|\bdo\b", FD_DUP_RE.sub(" ", cmd))
        out = []
        for part in parts:
            try:
                toks = shlex.split(part.replace("\\", "/"), posix=True)
            except ValueError:
                toks = part.replace("\\", "/").split()
            while toks and ("=" in toks[0] and not toks[0].startswith("-")):
                toks = toks[1:]
            while toks and PurePosixPath(norm(toks[0])).name.lower() in WRAPPERS:
                wrapper = PurePosixPath(norm(toks[0])).name.lower().removesuffix(".exe")
                toks = toks[1:]
                while toks and (toks[0].startswith("-") or re.fullmatch(r"[\d.]+[smhd]?", toks[0])):
                    flag = toks[0]
                    toks = toks[1:]
                    if wrapper == "env" and flag in ENV_VALUE_FLAGS and toks:
                        toks = toks[1:]
            if toks:
                out.append(toks)
                for i, t in enumerate(toks[:-1]):
                    if t in ("-exec", "-execdir", "-ok", "xargs", "exec", "command"):
                        nxt = toks[i + 1:]
                        if nxt and not nxt[0].startswith("-"):
                            out.append(nxt)
        return out

    @classmethod
    def _tokens(cls, cmd: str) -> list[str]:
        return [seg[0] for seg in cls._segments(cmd)]

    @staticmethod
    def _short_name_hit(cmd: str, segments: list[list[str]]) -> bool:
        for seg in segments:
            is_git = PurePosixPath(norm(seg[0])).name.lower().removesuffix(".exe") == "git"
            for tok in seg:
                for m in SHORT_NAME_RE.finditer(tok):
                    nxt = tok[m.end(): m.end() + 1]
                    if not is_git or nxt in ("/", "\\"):
                        return True
        return False

    def _deletes_outside(self, segments: list[list[str]], cwd: str) -> str:
        home = str(Path.home())
        root = str(self.root)
        here = cwd or root
        for seg in segments:
            first = PurePosixPath(norm(seg[0])).name.lower().removesuffix(".exe")
            args = seg[1:]
            if first in ("cd", "pushd", "set-location", "sl", "chdir") and args:
                here = self._expand(args[-1], here, home)
                continue
            is_find = first == "find" and any(a in ("-delete",) for a in args) or first == "find" and "rm" in args
            if first not in DELETE_CMDS and not is_find:
                continue
            targets = [a for a in args if not a.startswith("-") and a not in ("{}", ";", "+") and not re.fullmatch(r"/[A-Za-z]", a)]
            if is_find:
                targets = targets[:1] or ["."]
            for tok in targets:
                low = tok.lower()
                if "$" in tok or "%" in tok or "getfolderpath" in low:
                    return tok
                path = self._expand(tok, here, home)
                scratch = os.path.join(os.environ.get("TEMP", "") or "/nonexistent", "claude")
                if not within(path, root) and not within(path, scratch):
                    return tok
        return ""

    @staticmethod
    def _expand(tok: str, here: str, home: str) -> str:
        tok = tok.strip("'\"")
        if tok == "~" or tok.startswith(("~/", "~\\")):
            tok = home + tok[1:]
        base = re.split(r"[*?\[]", tok, maxsplit=1)[0] or "."
        return os.path.normpath(base if os.path.isabs(base) or re.match(r"^[A-Za-z]:", base) else os.path.join(here, base))

    def _only_readers(self, cmd: str, depth: int = 0) -> bool:
        segments = self._segments(cmd)
        if not segments:
            return False
        if any(self._risky_target(t) for t in self._redirect_targets(cmd)):
            return False
        for seg in segments:
            name = PurePosixPath(norm(seg[0])).name.lower()
            if name.endswith(".exe"):
                name = name[:-4]
            if name in SHELLS and depth < SHELL_DEPTH:
                enc, code = self._shell_code(seg)
                if not enc and code and self._only_readers(code, depth + 1):
                    continue
                return False
            if not self._seg_reads(seg):
                return False
        return True

    @classmethod
    def _seg_reads(cls, seg: list[str]) -> bool:
        name = PurePosixPath(norm(seg[0])).name.lower().removesuffix(".exe")
        args = seg[1:]
        if name in SAFE_READERS:
            if cls._reader_writes(name, args):
                return False
            if name in PS_BLOCK_READERS and any("{" in a or "}" in a for a in args):
                return not any(PS_BLOCK_WRITE_RE.search(a.strip("{}").lower()) or a.strip("{}").lower() in NO_EDIT_PROGRAMS for a in args)
            return True
        if name in CD_VERBS:
            targets = [a for a in args if not a.startswith("-") or a == "-"]
            return len(targets) <= 1 and all(cls._plain_cd(t) for t in targets)
        if name == "sed":
            return cls._sed_reads(args)
        if name == "git":
            return cls._git_reads(args)
        if PY_PROG_RE.match(name):
            t = cls._py_target(seg)
            if not t or t[0] != "m" or t[1] != "json.tool":
                return False
            rest, i, pos = seg[t[2]:], 0, 0
            while i < len(rest):
                if rest[i] in JSON_TOOL_VALUE_FLAGS:
                    i += 2
                    continue
                if not rest[i].startswith("-") or rest[i] == "-":
                    pos += 1
                i += 1
            return pos <= 1
        return False

    @staticmethod
    def _plain_cd(target: str) -> bool:
        s = norm(target).lower()
        if not s or s == "-" or any(c in s for c in "$%*?[{`~") or ".hiv" in s.replace("/", ""):
            return False
        return ".." not in s.split("/")

    @staticmethod
    def _sed_reads(args: list[str]) -> bool:
        scripts, i = [], 0
        while i < len(args):
            a = args[i]
            if a in ("-e", "--expression"):
                scripts.append(args[i + 1] if i + 1 < len(args) else "")
                i += 2
                continue
            if a.startswith("--expression="):
                scripts.append(a.split("=", 1)[1])
            elif a in ("-f", "--file") or a.startswith("--file=") or a == "--in-place" or a.startswith("--in-place="):
                return False
            elif a.startswith("-") and not a.startswith("--") and len(a) > 1:
                if "i" in a[1:] or "f" in a[1:]:
                    return False
                if a.endswith("e") and i + 1 < len(args):
                    scripts.append(args[i + 1])
                    i += 2
                    continue
            elif not a.startswith("-") and not scripts:
                scripts.append(a)
            i += 1
        for s in scripts:
            body = re.sub(r"s(.)(?:\\.|(?!\1).)*?\1(?:\\.|(?!\1).)*?\1([a-zA-Z0-9]*)", lambda m: "s" + ("w" if re.search(r"[wWe]", m.group(2)) else ""), s)
            body = re.sub(r"y(.)(?:\\.|(?!\1).)*?\1(?:\\.|(?!\1).)*?\1", "y", body)
            body = re.sub(r"/(?:\\.|[^/\\])*/[IM]*|\\(.)(?:\\.|(?!\1).)*?\1", "", body)
            if re.search(r"[wWe]", body):
                return False
        return True

    @staticmethod
    def _git_reads(args: list[str]) -> bool:
        i = 0
        while i < len(args) and args[i].startswith("-"):
            a = args[i]
            if a.startswith("-c") or a in ("--config-env", "--exec-path") or a.startswith(("--config-env=", "--exec-path=")):
                return False
            i += 2 if a in GIT_VALUE_FLAGS else 1
        if i >= len(args) or args[i].lower() not in GIT_READ_SUBS:
            return False
        return not any(a == "--output" or a.startswith("--output=") or a in ("--ext-diff",) for a in args[i + 1:])

    def _on_base(self, cwd: str) -> bool:
        if ".hivemind/wt/" in norm(cwd) + "/":
            return False
        head = self.root / ".git" / "HEAD"
        try:
            ref = head.read_text(encoding="utf-8").strip()
        except Exception:
            return False
        base = self.data.get("base_branch") or "main"
        return ref in (f"ref: refs/heads/{base}", "ref: refs/heads/main", "ref: refs/heads/master")
