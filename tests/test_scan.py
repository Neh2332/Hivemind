from __future__ import annotations

import pytest

from hivemind.scan import HIDDEN_CHARS, scan_text, strip_hidden

INVISIBLE = [0x061C, 0x034F, 0x115F, 0x1160, 0x3164, 0xFFA0, 0x2028, 0x2029, *range(0x180B, 0x180E), *range(0xFE00, 0xFE10),
             *range(0xE0000, 0xE0080)]


def test_invisible_characters_are_hidden():
    for code in INVISIBLE:
        text = f"ok{chr(code)}ok"
        assert HIDDEN_CHARS.search(text), f"U+{code:04X}"
        assert strip_hidden(text) == "okok", f"U+{code:04X}"
        assert any(f.kind == "hidden" and f.label == f"hidden Unicode U+{code:04X}" for f in scan_text(text)), f"U+{code:04X}"


@pytest.mark.parametrize("text", ["plain text", "café über", "中文", "Message from Claude Agent\U0001f916", "tab\tand\nnewline"])
def test_visible_text_is_not_hidden(text):
    assert not HIDDEN_CHARS.search(text)
