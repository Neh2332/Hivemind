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
    "plan": (r"^\W*(?:(?:ok|okay|alright|yes|yeah|so|lets|let's|now)[\s,]+)*plan\b|\bplanning\b"
             r"|\bplan\s+(?:it|this|that|out|how|for|the|a|an|our|my)\b"
             r"|\b(?:make|write|create|draft|need|come up with|propose)\s+(?:a\s+|the\s+|an?\s+\w+\s+)?plan\b"),
    "design": r"\bdesign(?:s|ing)?\b",
    "architecture": r"\barchitect(?:ure|ural|ing)?\b|\bmonolith\b|\bmicro-?services?\b|\bevent[- ]driven\b",
    "refactor": r"\brefactor(?:s|ing)?\b",
    "migration": r"\bmigrat(?:e|es|ing|ion)\b",
    "integration": r"\bintegrat(?:e|es|ing|ion)\b",
    "investigation": r"\binvestigat(?:e|es|ing|ion)\b|\broot[- ]cause\b",
    "trade-offs": r"\btrade[- ]?offs?\b|\bpros and cons\b|\bcompare\b.{0,200}\bapproach",
    "security": r"\bsecurity (?:reviews?|audits?|holes?|issues?|model|flaws?|risks?|hardening|fix(?:es)?|bugs?|checks?)\b|\b(?:harden|secure) (?:the|our|this|it)\b|\bvulnerab\w*|\bthreat model|\bencrypt\w*|\bcryptograph\w*",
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
    "auth": (1, r"\b(?:auth(?:entication|orization|orize|enticate|ed)?|login|(?<![.\w])log (?:in|out)|oauth|permissions?|sso"
                r"|(?:access|refresh|bearer|api|auth|jwt|csrf|github|oauth|session)[ -]tokens?"
                r"|session (?:cookies?|management|expir\w*|hijack\w*|storage|handling))\b"),
    "tests": (1, r"\b(?:tests?|test suite|coverage|e2e)\b"),
    "conversion": (1, r"\b(?:convert|port|upgrade|downgrade|switch|move|migrate)\b.{0,50}\b(?:from|to)\b"),
    "infrastructure": (2, r"\b(?:ci/cd|ci pipeline|deploy\w*|infrastructure|kubernetes|k8s|terraform|staging|production environments?|rollbacks?|secrets management)\b"),
    "wiring": (1, r"\b(?:hook up|wire up|connect)\b.{0,40}\b(?:to|with)\b|\bthrough the existing\b"),
}
ACTION_RE = re.compile(
    r"\b(?:add|create|build|implement|write|fix|update|make|change|remove|delete|move|support|convert|replace|set up|configure|"
    r"show|display|handle|validate|connect|hook up|wire|generate|extract|split|merge|hide|allow|enable|disable|toggle|"
    r"turn (?:on|off)|lower|raise|increase|decrease|reduce|improve|speed up|clean up|setup|install|apply|mimic|replicate|"
    r"put|integrate|override|bypass|restyle|redesign|refactor|rewrite|optimi[sz]e|"
    r"(?:end|clear|close) (?:the|all|my|out|it|this|these|those|every))\b(?!\s+me\b)",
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
FILLER = r"^\W*(?:(?:ok(?:ay)?|alright|aright|so|nice|great|yeah|yes|well|also|and|now|then|right now|hey)[\s,.!]+)*"
LOOKUP = FILLER + r"(?:what|where|which|who|when|is|are|does|do|did|can|could|should|show me|list|find|tell me|how (?:many|much|long|old|big))\b"
QUESTION_WORDS = r"^\s*(?:how|why)\b(?!\s+(?:many|much|long|old|big)\b)|\b(?:explain|walk me through|figure out|find out|understand)\b.{0,15}\b(?:how|why|what)\b"
EXPLICIT_PLAN = (r"^\s*(?:plan|design|architect|evaluate|assess|audit|propose|research|investigate)\b"
                 r"|\b(?:think through|figure out (?:what|how|a)|come up with|how (?:should|would|could) we|what(?:'s| is) the best way|make a plan)\b")
SYMPTOM = r"\b(?:wrong|blank|empty|missing|stuck|hangs?|freez\w*|slow|incorrect|doesn'?t|isn'?t|not (?:showing|loading|saving|updating))\b"
REQUEST_QUESTION = r"^\s*(?:can|could|would|will) you\b|\bplease\b"
COUNT_Q = FILLER + r"(?:how (?:many|much|long|old|big)|where (?:is|are|do|does|did)|what (?:command|time|version|port))\b"
STATUS_PHRASE = r"\bhow far\b|\bwhat'?s left\b|\bwhats left\b|\bhow much (?:more )?(?:is )?(?:there )?left\b|\bwhat else is (?:there|left)\b"
STATUS_WORD = (r"\b(?:done|finished|complete|completed|applied|in place|ready|left|remaining|lightened|fixed|implemented|"
               r"merged|pushed|live|up to date|working now)\b")
NOT_STATUS = r"\bmissing\b|\banything else\b|\bgaps?\b"
OPINION = (r"\bwhat do you think\b|\b(?:which|what'?s|whats|what is) (?:is )?(?:better|best|faster|cheaper|safer)\b"
           r"|\b(?:better|higher quality|faster|cheaper|best)\b.{0,60}\?\s*\w+.{0,40}\bor\b|\bshould (?:i|we)\b"
           r"|\bwould you recommend\b|\byour (?:thoughts|opinion|take)\b|\bthoughts on\b|\bis it worth\b|\bwhat would you (?:do|pick|choose|suggest)\b")
FEATURE_ASK = (r"\bi (?:just |still |really |also )?(?:want|need|'d like|would like) (?:to be able )?to\b(?!\s+(?:know|see if|ask|understand|check if|confirm))"
               r"|\bi (?:just |still |really |also )?want (?:a|an|my|the|it|this|them|to see)\b"
               r"|\bgive me (?:an? |the )?(?:option|way|button|setting|toggle|ability|place)\b|\blet me (?!know\b)\w+|\bmake it so\b|\b(?:be|is) able to\b"
               r"|\bget (?:my|the|it|this|me|hivemind|things|everything)\b.{0,60}?\b(?:to (?:appear|show|be)|in(?:to)? (?:a |the )?(?:working|stable|usable)|to (?:a |the )?(?:working|stable|usable))")
INVESTIGATE = (r"\brun (?:a |an |some |a bunch of |the )?(?:checks?|audit|analysis|benchmark|investigation|review)\b"
               r"|\bcheck (?:on|if|whether|why|how|that|for|the|my|this|it|out)\b|\blook (?:into|at|through)\b|\bdig into\b|\bfind out\b"
               r"|\bresearch\b|\bread (?:the |through |it |all )?(?:\S+ )?(?:source|code|codebase|docs)\b|\bdouble[- ]check\b|\bgo through\b")
NUMBERS = {"two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10}
BULK = (r"\b(?:all|the|these|those)\s+(?:of the\s+)?(\d{1,3}|" + "|".join(NUMBERS) + r")\s+(?:\w+\s+){0,2}?"
        r"(?:changes|fixes|findings|issues|items|things|tasks|steps|bugs|suggestions|recommendations|points)\b")
OPS = (r"\b(?:commit|push|pull|restart|reboot|rebuild|redeploy|reinstall)\b|\b(?:run|do) (?:a |an |the )?(?:update|upgrade|build|restart)\b|\b(?:update|upgrade) and restart\b")
NOT_OPS = r"\bstable\b|\bworking state\b|\bso that\b|\bmake sure\b|\bfix"
NEGATED = r"\b(?:don'?t|do not|dont|never|no need to)\s+(?:\w+\s+)?\w+"
CONTROL = FILLER + r"(?:please\s+)?(?:stop|pause|kill|halt|cancel|hold off|abort)\b"
AUTOPILOT = r"^\s*approved:.{0,400}\bgo with the recommended option\.?\s*$|^\s*your (?:claude\.ai )?usage limit has reset\b"
CONT_LEAD = (FILLER + r"(?:lets\s+|let's\s+|please\s+)?(?:continue|keep (?:going|continuing|working|pushing|on)|carry on|proceed|resume"
             r"|finish(?: up)?(?: all)?(?: of)?(?: the rest)?|go (?:ahead|on|with (?:the|your|you'?re|that|this|it|my))|start building"
             r"|i (?:approve|allow)|approved?)\b")
SENTENCE_RE = re.compile(r"(?<=[.!?])\s+|\n+")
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


def _acts(text: str) -> bool:
    plain = _rx(NEGATED).sub(" ", text)
    return bool(ACTION_RE.search(plain) or _rx(FEATURE_ASK).search(plain) or _rx(BULK).search(plain))


def _continues(text: str, words: int) -> bool:
    if words > 40:
        return False
    parts = [p for p in SENTENCE_RE.split(text) if p.strip()]
    leads = [_rx(CONT_LEAD).match(p) for p in parts]
    rests = [p[m.end():] if m else p for p, m in zip(parts, leads, strict=True)]
    return any(leads) and not any(_acts(r) for r in rests)


def score_prompt(prompt: str) -> tuple[int, list[str], bool]:
    full = prompt.strip()
    if not full:
        return 0, ["empty"], True
    words = len(full.split())
    text = full[:SCAN_LIMIT]
    if CONTINUATION_RE.match(text):
        return 0, ["short reply"], True
    if re.search(AUTOPILOT, text, re.I | re.S):
        return 0, ["Hivemind continue message"], True
    if _continues(text, words):
        return 0, ["continues the work"], True
    if words <= 15 and _rx(CONTROL).match(text):
        return 0, ["stop or pause command"], False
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
    plain = _rx(NEGATED).sub(" ", text)
    verbs = {m.group(0).lower() for m in ACTION_RE.finditer(plain)}
    feature = bool(_rx(FEATURE_ASK).search(plain))
    if feature:
        verbs.add("feature")
    after = plain.rpartition("?")[2]
    request = bool(verbs) and (feature or not question or bool(_rx(REQUEST_QUESTION).search(text))
                               or bool(ACTION_RE.search(after)))
    request_points = 0
    if request:
        request_points = 2 if len(verbs) < 3 else 3
        reasons.append("feature asked for" if verbs == {"feature"} else "change requested" if len(verbs) == 1 else f"{len(verbs)} changes requested")
    opinion = bool(_rx(OPINION).search(text))
    if opinion:
        score += 2
        reasons.append("asks for a judgment")
    bulk = _rx(BULK).search(plain)
    if bulk:
        n = bulk.group(1).lower()
        count = int(n) if n.isdigit() else NUMBERS[n]
        if count >= 2:
            score += 3 if count >= 10 else 2
            reasons.append(f"{count} items")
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
    if _rx(INVESTIGATE).search(text):
        diagnose += 2
        reasons.append("asks for a check")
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
    elif request and words <= 7 and not build and not diagnose and not planning and not bulk and not feature:
        score -= 1
        reasons.append("short edit")
    if (request and not planning and not build and not diagnose and not feature and not bulk
            and _rx(OPS).search(text) and not _rx(NOT_OPS).search(text)
            and not ACTION_RE.search(_rx(OPS).sub(" ", plain))):
        score -= 2
        reasons.append("routine command")
    if question and not request and not opinion:
        if words <= 25 and _rx(COUNT_Q).search(text):
            score = min(score, 1)
            reasons.append("short lookup question")
        elif words <= 30 and (_rx(STATUS_PHRASE).search(text) or _rx(STATUS_WORD).search(text)) and not _rx(NOT_STATUS).search(text):
            score = min(score, 1)
            reasons.append("status question")
        elif not planning and words <= 25 and _rx(LOOKUP).search(text):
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
