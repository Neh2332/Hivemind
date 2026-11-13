from __future__ import annotations

import functools
import json
import os
import re
import time
from pathlib import Path

LEVELS = ("simple", "moderate", "complex")
LEVEL_MODEL = {"simple": "haiku", "moderate": "sonnet", "complex": "opus"}
DEFAULT_SIMPLE_MAX = 1
DEFAULT_MODERATE_MAX = 4

OVERRIDES = {
    "opus": "complex", "plan": "complex", "deep": "complex",
    "sonnet": "moderate", "ask": "moderate",
    "quick": "simple", "intern": "simple", "haiku": "simple",
}
OVERRIDE_RE = re.compile(r"^\s*(" + "|".join(OVERRIDES) + r")\s*:\s*", re.I)

CONTINUATION_RE = re.compile(
    r"^\s*(y|yes|yep|yeah|no|nope|ok|okay|k|sure|thanks|thank you|thx|ty|great|nice|perfect|cool|done|"
    r"go( on| ahead)?|continue|keep going|proceed|next|do it|sounds good|lgtm|looks good|approved?|ship it|stop|wait|"
    r"option \d|[a-d1-9])[\s.!]*$",
    re.I,
)
PLANNING = {
    "plan": r"\bplan(?:ning)?\b",
    "design": r"\bdesign(?:s|ing)?\b",
    "architecture": r"\barchitect(?:ure|ural|ing)?\b|\bmonolith\b|\bmicro-?services?\b|\bevent[- ]driven\b",
    "refactor": r"\brefactor(?:s|ing)?\b",
    "migration": r"\bmigrat(?:e|es|ing|ion)\b",
    "integration": r"\bintegrat(?:e|es|ing|ion)\b",
    "investigation": r"\binvestigat(?:e|es|ing|ion)\b|\broot[- ]cause\b",
    "trade-offs": r"\btrade[- ]?offs?\b|\bpros and cons\b|\bcompare\b.{0,200}\bapproach",
    "security": r"\bsecurity\b|\bvulnerab\w*|\bthreat model|\bencrypt\w*|\bcryptograph\w*",
    "performance": r"\bperformance\b|\bscal(?:e|able|ability|ing)\b|\blatency\b|\boptimi[sz]\w*|\bslow\w*|\bbottlenecks?\b|\bprofil(?:e|ing)\b",
    "rewrite": r"\brewrite\b|\boverhaul\b|\bfrom scratch\b|\bre-?architect",
    "system-wide": (r"\bend[- ]to[- ]end\b|\bwhole (?:app|codebase|system|project)\b|\bacross (?:the )?(?:app|codebase|project|frontend|backend|services)\b|\bentire\b"
                    r"|\bfront[- ]?end and (?:the )?back[- ]?end\b|\bback[- ]?end and (?:the )?front[- ]?end\b"
                    r"|\b(?:any|all|every)\s+(?:\w+\s+)?(?:vulnerabilit\w*|bugs|issues|problems|errors|endpoints|pages|services)\b"),
    "strategy": r"\bstrateg(?:y|ies|ic)\b|\broadmap\b|\bspec(?:ification)?\b|\brecommend\b",
    "concurrency": r"\brace condition|\bdeadlock|\bconcurren\w*|\bthread[- ]safe",
    "risk": r"\brisk(?:s|y)?\b|\bbreaking change",
}
BUILD = {
    "new feature": (2, r"\b(?:add|build|create|implement|make|write)\b.{0,40}\b(?:feature|app|application|service|api|endpoint|page|screen|component|module|system|integration|dashboard|cli|command|backend|frontend|toggle|pagination|form|webhook|sorting|filter(?:ing)?|search|validation|upload|notifications?|spinner|loading state)\b"),
    "data model": (1, r"\b(?:database|schema|migrations?|sql|data model)\b"),
    "auth": (1, r"\b(?:auth\w*|login|(?<![.\w])log (?:in|out)|oauth|permissions?|sessions?|tokens?|sso)\b"),
    "tests": (1, r"\b(?:tests?|test suite|coverage|e2e)\b"),
    "conversion": (1, r"\b(?:convert|port|upgrade|downgrade|switch|move|migrate)\b.{0,50}\b(?:from|to)\b"),
    "infrastructure": (2, r"\b(?:ci/cd|ci pipeline|deploy\w*|infrastructure|kubernetes|k8s|terraform|staging|production environments?|rollbacks?|secrets management)\b"),
    "wiring": (1, r"\b(?:hook up|wire up|connect)\b.{0,40}\b(?:to|with)\b|\bthrough the existing\b"),
}
ACTION_RE = re.compile(
    r"\b(?:add|create|build|implement|write|fix|update|make|change|remove|delete|move|support|convert|replace|set up|configure|"
    r"show|display|handle|validate|connect|hook up|wire|generate|extract|split|merge)\b(?!\s+me\b)",
    re.I,
)
DEBUG = (r"(?<!if it )(?<!if they )(?<!if this )\b(?:bug|error|exception|crash\w*|fail\w*|broken|traceback|stack ?trace|doesn'?t work|"
         r"not working|regression|leak\w*|can'?t|cannot|won'?t|unable to)\b")
TRIVIAL = {
    "rename": r"\brename\b",
    "color change": (r"\b(?:change|make|set|update)\b.{0,30}\b(?:colou?r|background|font|bold|italic|size|padding|margin|spacing|"
                     r"smaller|bigger|larger|wider|narrower|taller|shorter)\b"),
    "text change": r"\b(?:change|update|fix|edit)\b.{0,30}\b(?:text|label|title|wording|copy|string|message|placeholder|tooltip)\b",
    "typo": r"\btypos?\b|\bspelling\b|\bmisspell",
    "version bump": r"\bbump\b|\bversion number\b",
    "format": r"\b(?:format|lint|sort imports|prettier|ruff format|black)\b",
    "one-liner": r"\bone[- ]liner\b|\bsingle line\b|\bone line\b",
    "punctuation": r"\b(?:comma|period|semicolon|colon|quote|bracket|whitespace|indent\w*|newline|blank line)s?\b",
    "unused code": r"\bunused\b|\bdead code\b|\bconsole\.log\b|\bprint statements?\b|\bdebug (?:print|statement)s?\b",
}
LOOKUP = r"^\s*(?:what|where|which|who|when|is|are|does|do|did|can|could|should|show me|list|find|tell me|how (?:many|much|long|old|big))\b"
QUESTION_WORDS = r"^\s*(?:how|why)\b(?!\s+(?:many|much|long|old|big)\b)|\b(?:explain|walk me through|figure out|find out|understand)\b.{0,15}\b(?:how|why|what)\b"
EXPLICIT_PLAN = (r"^\s*(?:plan|design|architect|evaluate|assess|audit|propose|research|investigate)\b"
                 r"|\b(?:think through|figure out (?:what|how|a)|come up with|how (?:should|would|could) we|what(?:'s| is) the best way|make a plan)\b")
SYMPTOM = r"\b(?:wrong|blank|empty|missing|stuck|hangs?|freez\w*|slow|incorrect|doesn'?t|isn'?t|not (?:showing|loading|saving|updating))\b"
REQUEST_QUESTION = r"^\s*(?:can|could|would|will) you\b|\bplease\b"
LIST_COMMA_RE = re.compile(r",")
SCAN_LIMIT = 20_000
FILE_RE = re.compile(r"(?<![\w.-])(?:[\w.-]{1,80}[/\\]){1,12}[\w.-]{1,80}\.\w{1,6}\b|\b[\w-]{1,80}\.(?:py|ts|tsx|js|jsx|go|rs|java|kt|swift|rb|php|cs|cpp|c|h|css|scss|html|md|json|ya?ml|toml|sql|sh|ps1)\b")
LIST_RE = re.compile(r"^\s*(?:\d+[.)]|[-*•])\s+\S", re.M)
STEP_RE = re.compile(r"\b(?:and then|after that|afterwards|once that|next,|finally|also|as well as|plus)\b", re.I)


class Route:
    __slots__ = ("level", "score", "reasons", "override", "continuation")

    def __init__(self, level: str, score: int, reasons: list[str] | None = None, override: str = "", continuation: bool = False) -> None:
        self.level = level
        self.score = score
        self.reasons = list(reasons or [])
        self.override = override
        self.continuation = continuation

    def __repr__(self) -> str:
        return f"Route({self.summary()})"

    @property
    def model(self) -> str:
        return LEVEL_MODEL[self.level]

    def summary(self) -> str:
        why = ", ".join(self.reasons) or "no signals"
        how = f"forced by {self.override}:" if self.override else f"score {self.score}"
        return f"{self.level} ({how}; {why})"


class Thresholds:
    __slots__ = ("simple_max", "moderate_max")

    def __init__(self, simple_max: int = DEFAULT_SIMPLE_MAX, moderate_max: int = DEFAULT_MODERATE_MAX) -> None:
        self.simple_max = simple_max
        self.moderate_max = moderate_max

    def __eq__(self, other) -> bool:
        return isinstance(other, Thresholds) and (self.simple_max, self.moderate_max) == (other.simple_max, other.moderate_max)

    def __hash__(self) -> int:
        return hash((self.simple_max, self.moderate_max))

    def __repr__(self) -> str:
        return f"Thresholds(simple_max={self.simple_max}, moderate_max={self.moderate_max})"


@functools.lru_cache(maxsize=256)
def _rx(pattern: str) -> re.Pattern:
    return re.compile(pattern, re.I)


def _hits(table: dict[str, str], text: str) -> list[str]:
    return [name for name, pat in table.items() if _rx(pat).search(text)]


def score_prompt(prompt: str) -> tuple[int, list[str], bool]:
    full = prompt.strip()
    if not full:
        return 0, ["empty"], True
    words = len(full.split())
    text = full[:SCAN_LIMIT]
    if CONTINUATION_RE.match(text):
        return 0, ["short reply"], True
    score = 0
    reasons: list[str] = []
    if words > 300:
        score += 3
        reasons.append(f"{words} words")
    elif words > 120:
        score += 2
        reasons.append(f"{words} words")
    elif words > 50:
        score += 1
        reasons.append(f"{words} words")
    question = bool(_rx(LOOKUP).search(text)) or text.rstrip().endswith("?")
    verbs = {m.group(0).lower() for m in ACTION_RE.finditer(text)}
    request = bool(verbs) and (not question or bool(_rx(REQUEST_QUESTION).search(text)))
    request_points = 0
    if request:
        request_points = 2 if len(verbs) < 3 else 3
        reasons.append("change requested" if len(verbs) == 1 else f"{len(verbs)} changes requested")
    planning = _hits(PLANNING, text)
    if planning:
        score += min(7, 1 + 2 * len(planning))
        reasons.append("planning: " + ", ".join(planning))
    if _rx(EXPLICIT_PLAN).search(text):
        score += 2
        reasons.append("asks for a plan or assessment")
    build = [(name, weight) for name, (weight, pat) in BUILD.items() if _rx(pat).search(text)]
    if build:
        score += min(4, sum(w for _, w in build))
        reasons.append("build: " + ", ".join(name for name, _ in build))
    diagnose = 0
    if _rx(DEBUG).search(text) or _rx(SYMPTOM).search(text):
        diagnose += 2
        reasons.append("something is broken")
    if _rx(QUESTION_WORDS).search(text) and words > 4:
        diagnose += 2
        reasons.append("how/why question")
    score += max(request_points, min(3, request_points + diagnose)) if request_points else min(3, diagnose)
    commas = len(LIST_COMMA_RE.findall(text))
    if commas >= 3:
        score += 2
        reasons.append("many parts")
    elif commas == 2 and words > 12:
        score += 1
        reasons.append("several parts")
    steps = len(LIST_RE.findall(text))
    if steps >= 2:
        score += 2 if steps < 5 else 3
        reasons.append(f"{steps} listed steps")
    joins = len(STEP_RE.findall(text))
    if joins:
        score += min(2, joins)
        reasons.append("several steps")
    files = set(FILE_RE.findall(text))
    if len(files) >= 4:
        score += 2
        reasons.append(f"{len(files)} files")
    elif len(files) >= 2:
        score += 1
        reasons.append(f"{len(files)} files")
    blocks = text.count("```") // 2
    if blocks:
        score += min(2, blocks)
        reasons.append(f"{blocks} code block{'s' if blocks > 1 else ''}")
    trivial = _hits(TRIVIAL, text)
    if trivial and not planning:
        score -= 2
        reasons.append("small edit: " + ", ".join(trivial))
    elif request and words <= 7 and not build and not diagnose and not planning:
        score -= 1
        reasons.append("short edit")
    if question and not request and not planning and words <= 25 and _rx(LOOKUP).search(text):
        score -= 1
        reasons.append("short lookup question")
    return max(0, score), reasons, False


def classify(prompt: str, thresholds: Thresholds | None = None) -> tuple[Route, str]:
    th = thresholds or Thresholds()
    m = OVERRIDE_RE.match(prompt or "")
    if m:
        word = m.group(1).lower()
        rest = prompt[m.end():]
        score, reasons, _ = score_prompt(rest)
        return Route(OVERRIDES[word], score, reasons, override=word), rest
    score, reasons, cont = score_prompt(prompt or "")
    if score <= th.simple_max:
        level = "simple"
    elif score <= th.moderate_max:
        level = "moderate"
    else:
        level = "complex"
    return Route(level, score, reasons, continuation=cont), prompt or ""


def config_path(hm_dir: Path) -> Path:
    return hm_dir / "routing.json"


def load_config(hm_dir: Path) -> dict:
    try:
        data = json.loads(config_path(hm_dir).read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def thresholds(hm_dir: Path) -> Thresholds:
    cfg = load_config(hm_dir)
    try:
        s = int(cfg.get("simple_max", DEFAULT_SIMPLE_MAX))
        m = int(cfg.get("moderate_max", DEFAULT_MODERATE_MAX))
    except (TypeError, ValueError):
        return Thresholds()
    s = max(0, min(4, s))
    m = max(s + 1, min(10, m))
    return Thresholds(s, m)


def enabled(hm_dir: Path) -> bool:
    if os.environ.get("HIVEMIND_ROUTING", "").lower() in ("0", "off", "false"):
        return False
    return load_config(hm_dir).get("enabled", True) is not False


def _save(hm_dir: Path, cfg: dict) -> None:
    from hivemind import atomicio

    atomicio.write_json(config_path(hm_dir), cfg)


def set_enabled(hm_dir: Path, on: bool) -> None:
    cfg = load_config(hm_dir)
    cfg["enabled"] = bool(on)
    _save(hm_dir, cfg)


def record_correction(hm_dir: Path, score: int, predicted: str, wanted: str, prompt: str = "") -> Thresholds:
    if predicted not in LEVELS or wanted not in LEVELS:
        raise ValueError("level must be simple, moderate or complex")
    cfg = load_config(hm_dir)
    th = thresholds(hm_dir)
    s, m = th.simple_max, th.moderate_max
    if wanted == "simple" and score > s:
        s = min(score, s + 1, 4)
    elif wanted == "complex" and score <= m:
        m = max(score - 1, m - 1, s + 1)
    elif wanted == "moderate":
        if predicted == "simple" and score <= s:
            s = max(0, min(s - 1, score - 1))
        elif predicted == "complex" and score > m:
            m = min(10, max(m + 1, score))
    m = max(m, s + 1)
    corrections = list(cfg.get("corrections", []))[-199:]
    corrections.append({"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "score": score,
                        "predicted": predicted, "wanted": wanted, "prompt": prompt[:200]})
    cfg.update(simple_max=s, moderate_max=m, corrections=corrections)
    _save(hm_dir, cfg)
    return Thresholds(s, m)


def instructions(route: Route, manager_model: str = "sonnet") -> str:
    head = f"[Hivemind routing] This message is {route.summary()}."
    if route.continuation:
        return head + " It continues the current conversation: carry on with what was already agreed, at the same level, without re-planning."
    if route.level == "simple":
        return head + (
            " Answer it yourself, directly and briefly, if no tools are needed. If it needs lookups or a small clear edit, "
            "hand it to a Haiku worker (`hm worker spawn --model haiku ...`) or the `intern`, then check the result and relay it. "
            "Do not write a plan or a task file for it."
        )
    if route.level == "moderate":
        return head + (
            " Use Sonnet: questions that need reading several files go to `ask`; changes go to a Sonnet worker "
            "(`hm worker spawn --model sonnet ...`) or the matching team agent, with a task file. Plan only as much as the change needs."
        )
    planner = "Plan it yourself in full detail" if manager_model == "opus" else (
        "Do not plan it yourself: send planning and design to Opus first (`<agent>-deep` for development work, `architect` for questions and decisions)"
    )
    return head + (
        f" {planner}. Create a task file, get a complete plan (every file, step, edge case and test), have it reviewed, "
        "then hand implementation to Sonnet workers. Never shorten the plan to save tokens."
    )
