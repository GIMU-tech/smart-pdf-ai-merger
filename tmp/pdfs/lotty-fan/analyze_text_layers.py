from __future__ import annotations

from collections import Counter, defaultdict
import sys

import pdfplumber


path = sys.argv[1]
with pdfplumber.open(path) as pdf:
    page = pdf.pages[0]
    chars = page.chars

    exact = Counter(
        (
            char.get("text", ""),
            round(float(char["x0"]), 2),
            round(float(char["top"]), 2),
            round(float(char["x1"]), 2),
            round(float(char["bottom"]), 2),
            round(float(char.get("size", 0)), 2),
            char.get("fontname", ""),
        )
        for char in chars
    )
    exact_duplicates = [(key, count) for key, count in exact.items() if count > 1]

    near = defaultdict(list)
    for char in chars:
        key = (
            char.get("text", ""),
            round(float(char["x0"]), 1),
            round(float(char["top"]), 1),
            round(float(char.get("size", 0)), 1),
        )
        near[key].append(char)
    near_duplicates = [(key, values) for key, values in near.items() if len(values) > 1]

    print(f"chars={len(chars)} exact_duplicate_groups={len(exact_duplicates)} near_duplicate_groups={len(near_duplicates)}")
    print("\nTOP EXACT DUPLICATES")
    for key, count in sorted(exact_duplicates, key=lambda item: (-item[1], item[0][2]))[:80]:
        text, x0, top, x1, bottom, size, font = key
        print(f"count={count} text={text!r} x={x0:.2f}-{x1:.2f} top={top:.2f}-{bottom:.2f} size={size:.2f} font={font}")

    print("\nTOP NEAR DUPLICATES")
    for key, values in sorted(near_duplicates, key=lambda item: (-len(item[1]), item[0][2]))[:80]:
        text, x0, top, size = key
        positions = ", ".join(f"({value['x0']:.2f},{value['top']:.2f})" for value in values[:6])
        print(f"count={len(values)} text={text!r} near=({x0:.1f},{top:.1f}) size={size:.1f} positions={positions}")

    print("\nEXTRACTED WORDS CONTAINING DUPLICATION-LIKE TEXT")
    for word in page.extract_words(x_tolerance=1, y_tolerance=2, keep_blank_chars=False):
        text = word["text"]
        if any(token in text for token in ("품품", "질질", "보보", "증증", "AA", "SS", "TTTT", "EEEE", "LLLL", "////")):
            print(f"{text!r} x={word['x0']:.2f}-{word['x1']:.2f} top={word['top']:.2f}-{word['bottom']:.2f}")
