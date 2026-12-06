#!/usr/bin/env python3
"""Count sentences over 25 words in docs/ci-cd.md (read-only; ASD-STE100 descriptive limit)."""
import re
import sys

path = sys.argv[1]
text = open(path, encoding="utf-8").read()
prose = re.sub(r"```.*?```", "", text, flags=re.S)
over = []
total = 0
for para in re.split(r"\n\s*\n", prose):
    if para.lstrip().startswith("#"):
        continue
    flat = " ".join(para.split())
    for sent in re.split(r"(?<=[.!?])\s+(?=[A-Z`<])", flat):
        total += 1
        words = len(sent.split())
        if words > 25:
            over.append((words, sent[:110]))
print("sentences checked:", total)
print("sentences over 25 words:", len(over))
for words, sent in over:
    print(words, sent)
