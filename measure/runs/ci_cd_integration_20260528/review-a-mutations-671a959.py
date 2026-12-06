#!/usr/bin/env python3
"""Review A mutation harness for Phase 4 (ci_cd_integration_20260528).

Runs MU42 to MU44 and MU92 to MU96 against the real audited-HEAD files in a
scratch copy and prints one JSON line per mutation. Nothing in the repository
is modified. Every test run goes through the heavy-run wrapper.
"""
import json
import os
import re
import shutil
import subprocess

ROOT = "/home/daniebo/.cache/repo-graph-scratch/review-a-p3"
MUT = os.path.join(ROOT, "mut")
WORK = os.path.join(ROOT, "work")
HEAVY = "/home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh"

DOC = "docs/ci-cd.md"
README = "README.md"
TARGETS = (DOC, README)

PRISTINE = {}
for rel in TARGETS:
    with open(os.path.join(MUT, rel), encoding="utf-8") as fh:
        PRISTINE[rel] = fh.read()

CACHE_SECTION_START = "## Cache, first pull request, and forks\n"
SECURITY_SECTION_START = "## Security posture\n"
REPORT_SECTION_START = "## The impact report and the marker\n"
VERIFICATION_SECTION_START = "## Verification status\n"


def remove_section(text, start_marker, end_marker):
    start = text.index(start_marker)
    end = text.index(end_marker)
    return text[:start] + text[end:]


MUTATIONS = [
    ("MU42a", DOC, "REMOVE_CACHE_SECTION", ""),
    ("MU42b", README, "REMOVE_README_POINTER", ""),
    ("MU43", DOC, "Memory limit: 4096 MiB", "Memory limit: 8192 MiB"),
    ("MU44", DOC,
     "## Verification status",
     "Verified on Windows and macOS.\n\n## Verification status"),
    ("MU92", DOC, "REMOVE_SECURITY_SECTION", ""),
    ("MU93", DOC,
     "Action pin: reference the action by commit sha, because a floating tag can move to another commit.\n",
     ""),
    ("MU94", DOC,
     "Later gate: the live runner receipt stays a later gate; this guide reports no live run.",
     ""),
    ("MU95", DOC,
     "## Security posture",
     "Pull-request code never executes in the job.\n\n## Security posture"),
    ("MU96", DOC,
     "## Verification status",
     "The action posted on PR 42 last week.\n\n## Verification status"),
]


def prepare_work():
    if os.path.isdir(WORK):
        shutil.rmtree(WORK)
    shutil.copytree(MUT, WORK, ignore=shutil.ignore_patterns(".git", "work", "node_modules", "bin"))
    os.symlink("/home/daniebo/Desktop/repo-graph/node_modules", os.path.join(WORK, "node_modules"))
    restore()


def restore():
    for rel, text in PRISTINE.items():
        path = os.path.join(WORK, rel)
        if not os.path.exists(path):
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(text)
        else:
            with open(path, encoding="utf-8") as fh:
                if fh.read() != text:
                    with open(path, "w", encoding="utf-8") as fh:
                        fh.write(text)


def apply_mutation(mid, rel, old, new):
    path = os.path.join(WORK, rel)
    with open(path, encoding="utf-8") as fh:
        before = fh.read()
    if old == "REMOVE_CACHE_SECTION":
        after = remove_section(before, CACHE_SECTION_START, REPORT_SECTION_START)
    elif old == "REMOVE_SECURITY_SECTION":
        after = remove_section(before, SECURITY_SECTION_START, VERIFICATION_SECTION_START)
    elif old == "REMOVE_README_POINTER":
        lines = before.splitlines(keepends=True)
        kept = [line for line in lines if "docs/ci-cd.md" not in line]
        if len(kept) == len(lines):
            return False, "pointer not found"
        after = "".join(kept)
    else:
        if old not in before:
            return False, "pattern not found"
        after = before.replace(old, new, 1)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(after)
    return True, ""


def failing_ids(out):
    ids = []
    for line in out.splitlines():
        stripped = line.strip()
        hit = re.match(r"^\(fail\)\s+(?:.*>\s*)?(DOC-\d+)\b", stripped)
        if hit and hit.group(1) not in ids:
            ids.append(hit.group(1))
    return ids


def summary_counts(out):
    passed = failed = None
    m = re.search(r"^\s*(\d+) pass\s*$", out, re.MULTILINE)
    if m:
        passed = int(m.group(1))
    m = re.search(r"^\s*(\d+) fail\s*$", out, re.MULTILINE)
    if m:
        failed = int(m.group(1))
    return passed, failed


def run_tests():
    cmd = (
        "TMPDIR=/home/daniebo/.cache/repo-graph-scratch HEAVY_MEMORY_MAX=4G CI=true "
        f"bash {HEAVY} -c \"bun test graphing-tools/action-docs.test.ts\""
    )
    proc = subprocess.run(
        ["bash", "-c", cmd],
        cwd=WORK,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        timeout=600,
    )
    return proc.returncode, proc.stdout


def main():
    prepare_work()
    results = []
    for mid, rel, old, new in MUTATIONS:
        restore()
        ok, err = apply_mutation(mid, rel, old, new)
        if not ok:
            results.append({"mutation": mid, "file": rel, "applied": False, "error": err})
            print(json.dumps(results[-1]), flush=True)
            continue
        code, out = run_tests()
        passed, failed = summary_counts(out)
        ids = failing_ids(out)
        results.append({
            "mutation": mid,
            "file": rel,
            "applied": True,
            "exit": code,
            "passed": passed,
            "failed": failed,
            "failing_ids": ids,
        })
        print(json.dumps(results[-1]), flush=True)
    restore()
    out_path = os.path.join(ROOT, "mutation-results-p4.json")
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(results, fh, indent=2)
    print("WROTE", out_path)


if __name__ == "__main__":
    main()
