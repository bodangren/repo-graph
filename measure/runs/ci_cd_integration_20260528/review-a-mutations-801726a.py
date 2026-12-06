#!/usr/bin/env python3
"""Review A mutation harness for Phase 3 (ci_cd_integration_20260528).

Runs MU00 (missing-deliverable control), MU60 to MU75, and MU76 to MU80 against
the real audited-HEAD files in a scratch copy and prints one JSON line per
mutation. Nothing in the repository is modified. Every test run goes through
the heavy-run wrapper.
"""
import json
import os
import re
import shutil
import subprocess
import sys

ROOT = "/home/daniebo/.cache/repo-graph-scratch/review-a-p3"
MUT = os.path.join(ROOT, "mut")
WORK = os.path.join(ROOT, "work")
HEAVY = "/home/daniebo/Desktop/advantage-pr/scripts/jobs/heavy-run.sh"

ACTION = ".github/actions/repo-graph-action/action.yml"
ENTRY = ".github/actions/repo-graph-action/entry.ts"
WORKFLOW = ".github/workflows/repo-graph.yml"
TSCONFIG = "tsconfig.json"
PKG = "package.json"
TARGETS = (ACTION, ENTRY, WORKFLOW, TSCONFIG, PKG)

PRISTINE = {}
for rel in TARGETS:
    with open(os.path.join(MUT, rel), encoding="utf-8") as fh:
        PRISTINE[rel] = fh.read()

BUILD_BLOCK_START = "    - id: build\n"
RESTORE_BLOCK_START = "    - name: Restore the base database\n"
ENTRY_BLOCK_START = "    - id: entry\n"


def move_build_after_entry(text):
    lines = text.splitlines(keepends=True)
    start = lines.index(BUILD_BLOCK_START)
    end = lines.index(RESTORE_BLOCK_START)
    block = lines[start:end]
    del lines[start:end]
    # The entry step is the last step, so the build block lands after it.
    return "".join(lines) + "".join(block)


MUTATIONS = [
    ("MU00a", ACTION, None, None),  # delete the deliverable: A4 control
    ("MU00b", ENTRY, None, None),   # delete the entrypoint: A4 control
    ("MU60", ACTION, "  using: composite", "  using: docker"),
    ("MU61", ACTION,
     '  critical-paths:\n    description: Newline or comma list of project-relative globs.\n    required: false\n    default: ""\n',
     ""),
    ("MU62", ACTION,
     "  impact-report:\n    description: The Markdown impact report.\n    value: ${{ steps.entry.outputs.impact-report }}\n",
     ""),
    ("MU63", ACTION, "        bun-version: 1.3.14\n", ""),
    ("MU64", ACTION, "MOVE_BUILD_AFTER_ENTRY", ""),
    ("MU65", ACTION, "BUILD_WORKING_DIRECTORY", ""),
    ("MU66", ACTION,
     "        path: ${{ runner.temp }}/repo-graph/base.db\n        key: repo-graph-${{ runner.os }}-${{ github.event.pull_request.base.sha }}\n    - name: Save the base database",
     "        path: ${{ runner.temp }}/repo-graph/base2.db\n        key: repo-graph-${{ runner.os }}-${{ github.event.pull_request.base.sha }}\n    - name: Save the base database"),
    ("MU67", WORKFLOW,
     "permissions:\n  contents: read\n  pull-requests: write",
     "permissions: write-all"),
    ("MU68", WORKFLOW, "    timeout-minutes: 10\n", ""),
    ("MU69", WORKFLOW,
     "  pull_request:\n    types: [opened, synchronize]",
     "  pull_request_target:\n    types: [opened, synchronize]"),
    ("MU70", ENTRY,
     '    headRepoFullName: String(headRepository["full_name"] ?? ""),',
     '    headRepoFullName: String(repository["full_name"] ?? ""),'),
    ("MU71", WORKFLOW,
     "          github-token: ${{ github.token }}",
     "          github-token: ${{ secrets.GITHUB_TOKEN }}"),
    ("MU72", ACTION,
     "    - name: Install the dependencies\n      run: bun install --frozen-lockfile\n      working-directory: ${{ github.action_path }}/../../..\n      shell: bash",
     "    - name: Install the dependencies\n      run: bun install --frozen-lockfile\n      working-directory: ${{ github.action_path }}/../../..\n      shell: pwsh"),
    ("MU73", ACTION,
     "description: Scan the pull-request tree with repo-graph and post a dependency impact report.",
     "description: Scan the pull-request tree with repo-graph and post a dependency impact report. Cap 50000."),
    ("MU74", TSCONFIG,
     ', ".github/actions/repo-graph-action/**/*.ts"]',
     "]"),
    ("MU75", PKG, "MOVE_CORE_TO_DEV", ""),
    ("MU76", ENTRY,
     'return text.replace(/\\r/g, "%0D").replace(/\\n/g, "%0A").replace(/::/g, "%3A%3A");',
     'return text.replace(/\\n/g, "%0A").replace(/::/g, "%3A%3A");'),
    ("MU77", ENTRY,
     "  if (target !== root && !target.startsWith(root + sep)) {\n    throw new Error(`Usage: working-directory leaves the repository root: ${workingDirectory}`);\n  }\n",
     ""),
    ("MU78", ENTRY,
     'child.on("close", (code) => done({ code: code ?? 0, stdout, stderr }));',
     'child.on("close", (code) => done({ code: code ?? 0, stdout: "", stderr: "" }));'),
    ("MU79", ENTRY,
     "?per_page=${opts.per_page}&page=${opts.page}",
     "?per_page=50&page=${opts.page}"),
    ("MU80", ENTRY,
     "    options.setFailed(escaped);\n    writeSummary(escaped);\n",
     "    options.setFailed(escaped);\n"),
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
    if old is None:
        os.remove(path)
        return True, "deleted"
    with open(path, encoding="utf-8") as fh:
        before = fh.read()
    if old == "MOVE_BUILD_AFTER_ENTRY":
        after = move_build_after_entry(before)
        if after == before:
            return False, "build block not found"
    elif old == "MOVE_CORE_TO_DEV":
        after = before.replace(
            '  "dependencies": {\n    "@actions/core": "^3.0.1",\n    "ts-morph": "^28.0.0"\n  }',
            '  "dependencies": {\n    "ts-morph": "^28.0.0"\n  }',
            1,
        ).replace(
            '  "devDependencies": {\n    "@typescript/typescript6": "6.0.2",',
            '  "devDependencies": {\n    "@actions/core": "^3.0.1",\n    "@typescript/typescript6": "6.0.2",',
            1,
        )
        if after == before:
            return False, "dependency blocks not found"
    elif old == "BUILD_WORKING_DIRECTORY":
        start = before.index("    - id: build\n")
        end = before.index("    - name: Restore the base database\n")
        block = before[start:end]
        patched = block.replace(
            "      working-directory: ${{ github.action_path }}/../../..",
            "      working-directory: .",
            1,
        )
        if patched == block:
            return False, "build working-directory not found"
        after = before[:start] + patched + before[end:]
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
        hit = re.match(r"^\(fail\)\s+(?:.*>\s*)?((?:AC|EN)-\d+b?)\b", stripped)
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
        f"bash {HEAVY} -c \"bun test graphing-tools/action-contract.test.ts\""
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
    out_path = os.path.join(ROOT, "mutation-results.json")
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(results, fh, indent=2)
    print("WROTE", out_path)


if __name__ == "__main__":
    main()
