#!/usr/bin/env python3
"""Review A mutation harness for Phase 2 (ci_cd_integration_20260528).

Runs MU13 to MU25 against the real auditing-HEAD modules in a scratch copy and
prints one compact line per mutation. Nothing in the repository is modified.
"""
import json
import os
import re
import shutil
import subprocess
import sys

MUT = "/home/daniebo/.cache/repo-graph-scratch/review-a-ea416ab/mut"
WORK = os.path.join(MUT, "work")
GH = "graphing-tools/action-github.ts"
RUN = "graphing-tools/action-run.ts"
REPORT = "graphing-tools/action-report.ts"
TESTS = ["graphing-tools/action-github.test.ts", "graphing-tools/action-run.test.ts"]

PRISTINE = {}
for rel in (GH, RUN, REPORT):
    with open(os.path.join(MUT, rel), encoding="utf-8") as fh:
        PRISTINE[rel] = fh.read()

MUTATIONS = [
    ("MU13", GH, "const MAX_PAGES = 10;", "const MAX_PAGES = 1;"),
    ("MU14", GH,
     '      await client.updateComment(match.id, body);\n      return "updated";',
     '      await client.createComment(body);\n      return "created";'),
    ("MU15", GH,
     "const match = comments.find((comment) => comment.body.trim().startsWith(marker));",
     "const match = comments.findLast((comment) => comment.body.includes(marker));"),
    ("MU16", RUN,
     "if (deps.event.headRepoFullName !== deps.event.repository) {",
     "if (deps.event.headRepoFullName === deps.event.repository) {"),
    ("MU17", RUN, "if (!deps.baseDbExists) {", "if (true) {"),
    ("MU18", RUN, "if (!deps.baseDbExists) {", "if (false) {"),
    ("MU19a", RUN,
     "    deps.setFailed(`repo-graph: critical impact in ${matched.length} path(s): ${matched.join(\", \")}`);",
     ""),
    ("MU19b", RUN,
     "if (!inputs.failOnImpact || matched.length === 0) return { exitCode: 0, failed: false };",
     "if (false) return { exitCode: 0, failed: false };"),
    ("MU20a", RUN, "nodesChanged: summary.nodesChanged,", "nodesChanged: summary.edgesChanged,"),
    ("MU20b", REPORT,
     '  if (hasOnlyUnknownCounts(report)) return { nodesChanged: "unknown", edgesChanged: "unknown" };\n',
     ""),
    ("MU21", RUN, "if (diff.code !== 0 && diff.code !== 1) {", "if (diff.code !== 0) {"),
    ("MU22", RUN, "if (inputs.commentOnPr) {", "if (true) {"),
    ("MU23", RUN, 'const workingDirectory = inputs.workingDirectory;', 'const workingDirectory = ".";'),
    ("MU24", RUN, "if (scan.code !== 0) {", "if (false) {"),
    ("MU25", RUN,
     "impactReport: buildImpactReport(typedReport, { runUrl: deps.runUrl }),",
     "impactReport: diff.stdout,"),
]


def prepare_work():
    if os.path.isdir(WORK):
        shutil.rmtree(WORK)
    shutil.copytree(MUT, WORK, ignore=shutil.ignore_patterns(".git", "work"))
    for rel, text in PRISTINE.items():
        with open(os.path.join(WORK, rel), "w", encoding="utf-8") as fh:
            fh.write(text)


def restore():
    for rel, text in PRISTINE.items():
        with open(os.path.join(WORK, rel), "w", encoding="utf-8") as fh:
            fh.write(text)


def failing_ids(out):
    ids = []
    for line in out.splitlines():
        stripped = line.strip()
        hit = re.match(r"^\(fail\)\s+([A-Z]+-\d+)\b", stripped)
        if not hit:
            hit = re.match(r"^\(fail\)\s+.*?\b((?:GH|RUN|OUT)-\d+)\b", stripped)
        if not hit:
            hit = re.match(r"^[^:]+\.test\.ts > ((?:GH|RUN|OUT)-\d+)\b", stripped)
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


def main():
    prepare_work()
    results = []
    for mid, rel, old, new in MUTATIONS:
        restore()
        path = os.path.join(WORK, rel)
        with open(path, encoding="utf-8") as fh:
            before = fh.read()
        if old not in before:
            results.append({"mutation": mid, "file": rel, "applied": False, "error": "pattern not found"})
            print(json.dumps(results[-1]))
            continue
        after = before.replace(old, new, 1)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(after)
        proc = subprocess.run(
            ["bun", "test", *TESTS],
            cwd=WORK,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            env={**os.environ, "CI": "true"},
            timeout=300,
        )
        out = proc.stdout
        passed, failed = summary_counts(out)
        ids = failing_ids(out)
        results.append({
            "mutation": mid,
            "file": rel,
            "applied": True,
            "exit": proc.returncode,
            "passed": passed,
            "failed": failed,
            "failing_ids": ids,
        })
        print(json.dumps(results[-1]))
    restore()
    with open(os.path.join(MUT, "mutation-results.json"), "w", encoding="utf-8") as fh:
        json.dump(results, fh, indent=2)
    print("WROTE", os.path.join(MUT, "mutation-results.json"))


if __name__ == "__main__":
    main()
