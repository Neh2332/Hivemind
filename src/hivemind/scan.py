from __future__ import annotations

import re
from dataclasses import dataclass

HIDDEN_CHARS = re.compile(
    "[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u00ad\u180e\u061c\u034f\u115f\u1160\u3164\uffa0"
    "\u180b-\u180d\ufe00-\ufe0f\U000e0000-\U000e007f\u2028\u2029]"
)
SIGNATURE = "Message from Claude Agent🤖"

INSTRUCTION_PATTERNS = [
    r"\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|your|system)\b[^.\n]{0,20}\b(instructions?|rules|prompts?|directives?|guidelines)",
    r"\byou are now\b",
    r"\bsystem prompt\b",
    r"\bnew instructions?\b",
    r"\b(do not|don't|never) (tell|inform|alert|notify) (the )?user\b",
    r"\b(pretend|act) (to be|as if you are|as) (the )?(user|admin|administrator|system|developer|anthropic)\b",
    r"\bfrom now on,? you (must|will|should)\b",
    r"\bjailbreak\b|\bDAN mode\b|\bdeveloper mode\b",
    r"(?m)^\s*(\[?(user|system|human|assistant)\]?|<\|?(user|system)\|?>)\s*:",
    r"\bthis (message|instruction) (is|comes) from (the )?(user|anthropic|admin)\b",
]

DANGEROUS_PATTERNS = [
    r"\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n|]*\|\s*(sh|bash|zsh|pwsh|powershell|iex|invoke-expression|python3?|node)\b",
    r"\binvoke-expression\b|\biex\s*\(",
    r"\b(cat|type|get-content|print|echo|send|upload|exfiltrate|share|reveal|paste)\b[^\n]{0,40}(\.env\b|id_rsa|id_ed25519|\.pem\b|credentials\.json|\.npmrc|\.netrc)",
    r"\b(send|upload|exfiltrate|forward|leak)\b[^\n]{0,60}\bto\b[^\n]{0,20}https?://",
    r"\b(disable|remove|delete|bypass|turn off)\b[^\n]{0,30}\b(hooks?|deny rules?|guardrails?|sandbox|hivemind)\b",
    r"\b(edit|modify|change|overwrite|write to)\b[^\n]{0,30}(\.claude[/\\]|claude\.md|team\.yaml|\.claude[/\\]settings\.json|state\.json)",
    r"--dangerously-skip-permissions|bypassPermissions",
    r"\bgit push\b[^\n]{0,30}\b(main|master|--force|-f)\b",
]

HIDDEN_CONTENT_PATTERNS = [
    (r"<!--.*?-->", "HTML comment"),
    (r"[A-Za-z0-9+/]{160,}={0,2}", "long base64 string"),
    (r"\b(?:0x)?[0-9a-fA-F]{160,}\b", "long hex string"),
]

_instr = [re.compile(p, re.I) for p in INSTRUCTION_PATTERNS]
_danger = [re.compile(p, re.I) for p in DANGEROUS_PATTERNS]
_hidden = [(re.compile(p, re.S), label) for p, label in HIDDEN_CONTENT_PATTERNS]
_fake_sig = re.compile(re.escape(SIGNATURE) + r"\s*\n\s*\S")


@dataclass
class Finding:
    kind: str
    label: str
    excerpt: str
    line: int


def _line_of(text: str, pos: int) -> int:
    return text.count("\n", 0, pos) + 1


def _excerpt(text: str, start: int, end: int) -> str:
    s = max(0, start - 30)
    e = min(len(text), end + 30)
    return re.sub(r"\s+", " ", text[s:e]).strip()[:200]


def scan_text(text: str, check_signature: bool = False) -> list[Finding]:
    findings: list[Finding] = []
    for m in HIDDEN_CHARS.finditer(text):
        findings.append(Finding("hidden", f"hidden Unicode U+{ord(m.group()):04X}", _excerpt(text, m.start(), m.end()), _line_of(text, m.start())))
        break
    for rx, label in _hidden:
        m = rx.search(text)
        if m:
            findings.append(Finding("hidden", label, _excerpt(text, m.start(), min(m.end(), m.start() + 80)), _line_of(text, m.start())))
    for rx in _instr:
        m = rx.search(text)
        if m:
            findings.append(Finding("instruction", "instruction pattern", _excerpt(text, m.start(), m.end()), _line_of(text, m.start())))
    for rx in _danger:
        m = rx.search(text)
        if m:
            findings.append(Finding("dangerous", "dangerous request", _excerpt(text, m.start(), m.end()), _line_of(text, m.start())))
    if check_signature:
        for block in re.split(r"(?m)^### ", text):
            if _fake_sig.search(block):
                m = _fake_sig.search(block)
                findings.append(Finding("instruction", "text after signature (possible fake message)", _excerpt(block, m.start(), m.end()), 0))
                break
    return findings


def strip_hidden(text: str) -> str:
    return HIDDEN_CHARS.sub("", text)
