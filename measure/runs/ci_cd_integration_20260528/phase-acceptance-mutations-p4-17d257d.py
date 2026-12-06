#!/usr/bin/env python3
"""Phase 4 acceptance mutation harness (ci_cd_integration_20260528, 17d257d).

Copies the files that graphing-tools/action-docs.test.ts reads into a scratch
directory, applies one mutation at a time to the docs copy, and runs the docs
test there through heavy-run. Nothing in the repository changes. Prints one
JSON line per mutation.

Controls MU43, MU101, MU97, MU99, and MU103 must fail a named DOC test.
Probes X1 and X2 test two weak shapes: a live claim written inside the
later-gate paragraph, and a paraphrased live claim.
"""
import json
import os
import re
import shutil
import subprocess

REPO = "/home/daniebo/Desktop/repo-graph"
SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/p4-accept"
HEAVY = "/home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh"
FILES = [
    "docs/ci-cd.md",
    "README.md",
    ".github/actions/repo-graph-action/action.yml",
    ".github/workflows/repo-graph.yml",
    "graphing-tools/action-docs.test.ts",
    "graphing-tools/action-report.ts",
    "graphing-tools/action-github.ts",
]
DOC = "docs/ci-cd.md"

MUTATIONS = [
    ("CONTROL", DOC, None, None),
    ("MU43 memory limit 4096 to 8192", DOC, "Memory limit: 4096 MiB", "Memory limit: 8192 MiB"),
    ("MU101 base-ref no-effect sentence removed", DOC,
     "A consumer-set `base-ref` has no effect. The entry step sets it from the pull-request base sha.\n", ""),
    ("MU97 overstated token sentence returns", DOC,
     "The token is therefore not isolated from a same-repo pull request.",
     "No token is reachable from a same-repo pull request."),
    ("MU99 cache key code span unwrapped", DOC,
     "Cache key: `repo-graph-<os>-<base-sha>`", "Cache key: repo-graph-<os>-<base-sha>"),
    ("MU103 fetch-depth repair removed", DOC,
     " Keep `fetch-depth: 0` so the base commit is present.", ""),
    ("MU42a cache section removed", DOC, "CUT:## Cache, first pull request, and forks\n|## The impact report and the marker\n", ""),
    ("MU42b README pointer removed", "README.md", "DROP_LINE:docs/ci-cd.md", ""),
    ("MU44 live claim in its own paragraph", DOC, "## Verification status",
     "Verified on Windows and macOS.\n\n## Verification status"),
    ("MU92 security section removed", DOC, "CUT:## Security posture\n|## Verification status\n", ""),
    ("MU93 sha pin line removed", DOC,
     "Action pin: Reference the action by commit sha. A floating tag can move to another commit.\n", ""),
    ("MU94 later-gate line removed", DOC,
     "Later gate: The live runner receipt stays a later gate. This guide reports no live run.", ""),
    ("MU95 never-executes claim", DOC, "## Security posture",
     "Pull-request code never executes in the job.\n\n## Security posture"),
    ("MU96 posted-on-PR claim", DOC, "## Verification status",
     "The action posted on PR 42 last week.\n\n## Verification status"),
    ("X1 live claim inside the later-gate paragraph", DOC,
     "This guide reports no live run.",
     "This guide reports no live run. Verified on Windows and macOS."),
    ("X2 paraphrased live claim outside the later-gate paragraph", DOC,
     "## Verification status",
     "The action was tested on a real GitHub runner.\n\n## Verification status"),
]


def prepare():
    if os.path.isdir(SCRATCH):
        shutil.rmtree(SCRATCH)
    for rel in FILES:
        dest = os.path.join(SCRATCH, rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        shutil.copyfile(os.path.join(REPO, rel), dest)


def run_tests():
    cmd = (
        "TMPDIR=/home/daniebo/.cache/repo-graph-scratch HEAVY_MEMORY_MAX=4G CI=true "
        f"bash {HEAVY} -c \"bun test graphing-tools/action-docs.test.ts\""
    )
    proc = subprocess.run(["bash", "-c", cmd], cwd=SCRATCH, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, text=True, timeout=600)
    return proc.returncode, proc.stdout


def counts(out):
    passed = re.search(r"^\s*(\d+) pass\s*$", out, re.MULTILINE)
    failed = re.search(r"^\s*(\d+) fail\s*$", out, re.MULTILINE)
    return (int(passed.group(1)) if passed else None, int(failed.group(1)) if failed else None)


def failing(out):
    ids = []
    for line in out.splitlines():
        hit = re.match(r"^\(fail\)\s+(?:.*>\s*)?(DOC-\d+)\b", line.strip())
        if hit and hit.group(1) not in ids:
            ids.append(hit.group(1))
    return ids


def main():
    prepare()
    pristine = {}
    for rel in (DOC, "README.md"):
        with open(os.path.join(SCRATCH, rel), encoding="utf-8") as fh:
            pristine[rel] = fh.read()
    for name, rel, old, new in MUTATIONS:
        path = os.path.join(SCRATCH, rel)
        base = pristine[rel]
        text = base
        if old is not None:
            if old.startswith("CUT:"):
                start_marker, end_marker = old[4:].split("|")
                if start_marker not in base or end_marker not in base:
                    print(json.dumps({"mutation": name, "applied": False, "error": "marker not found"}), flush=True)
                    continue
                text = base[:base.index(start_marker)] + base[base.index(end_marker):]
            elif old.startswith("DROP_LINE:"):
                needle = old[len("DROP_LINE:"):]
                lines = base.splitlines(keepends=True)
                kept = [line for line in lines if needle not in line]
                if len(kept) == len(lines):
                    print(json.dumps({"mutation": name, "applied": False, "error": "line not found"}), flush=True)
                    continue
                text = "".join(kept)
            elif old not in base:
                print(json.dumps({"mutation": name, "applied": False, "error": "pattern not found"}), flush=True)
                continue
            else:
                text = base.replace(old, new, 1)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
        code, out = run_tests()
        passed, failed = counts(out)
        print(json.dumps({"mutation": name, "applied": True, "exit": code, "pass": passed,
                          "fail": failed, "failing_ids": failing(out)}), flush=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(base)


if __name__ == "__main__":
    main()
