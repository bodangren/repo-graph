#!/usr/bin/env python3
"""Review A re-review mutation harness for Phase 3 (ci_cd_integration_20260528).

Runs MU60 to MU75, MU78, and MU81 to MU91 against the real audited-HEAD files
in a scratch copy, plus two text mutations for AC-17 and AC-18. Prints one
JSON line per mutation. Nothing in the repository is modified. Every test run
goes through the heavy-run wrapper.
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
RESTORE_BLOCK_START = "    - id: cache\n"
ENTRY_BLOCK_START = "    - id: entry\n"
SAVE_BLOCK_START = "    - name: Save the base database\n"

BUILD_IF_BLOCK = '''        if [ "${{ runner.os }}" = "Windows" ]; then
          echo "binary-path=${{ github.action_path }}/../../../bin/repo-graph.exe" >> "$GITHUB_OUTPUT"
        else
          echo "binary-path=${{ github.action_path }}/../../../bin/repo-graph" >> "$GITHUB_OUTPUT"
        fi
'''
BUILD_PLAIN_ECHO = '''        echo "binary-path=${{ github.action_path }}/../../../bin/repo-graph" >> "$GITHUB_OUTPUT"
'''


def move_build_after_entry(text):
    lines = text.splitlines(keepends=True)
    start = lines.index(BUILD_BLOCK_START)
    end = lines.index(RESTORE_BLOCK_START)
    block = lines[start:end]
    del lines[start:end]
    # The save step is the last step, so the build block lands after it.
    return "".join(lines) + "".join(block)


def move_save_before_entry(text):
    lines = text.splitlines(keepends=True)
    save_start = lines.index(SAVE_BLOCK_START)
    block = lines[save_start:]
    del lines[save_start:]
    entry_start = lines.index(ENTRY_BLOCK_START)
    lines[entry_start:entry_start] = block
    return "".join(lines)


MUTATIONS = [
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
     "        path: ${{ runner.temp }}/repo-graph/base.db\n        key: repo-graph-${{ runner.os }}-${{ github.event.pull_request.base.sha }}\n    - id: entry",
     "        path: ${{ runner.temp }}/repo-graph/base2.db\n        key: repo-graph-${{ runner.os }}-${{ github.event.pull_request.base.sha }}\n    - id: entry"),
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
    ("MU78", ENTRY,
     'child.on("close", (code) => done({ code: code ?? 0, stdout, stderr }));',
     'child.on("close", (code) => done({ code: code ?? 0, stdout: "", stderr: "" }));'),
    ("MU81", ACTION, "MOVE_SAVE_BEFORE_ENTRY", ""),
    ("MU82", ACTION, "      if: steps.cache.outputs.cache-hit != 'true'\n", ""),
    ("MU83", ACTION, "      working-directory: ${{ github.action_path }}\n", ""),
    ("MU84", ENTRY,
     "    if (value === undefined || /TOKEN/i.test(key)) continue;",
     "    if (value === undefined) continue;"),
    ("MU85", WORKFLOW,
     "          persist-credentials: false",
     "          persist-credentials: true"),
    ("MU86", ACTION, BUILD_IF_BLOCK, BUILD_PLAIN_ECHO),
    ("MU87", ENTRY,
     "  } catch (error) {\n    const message = error instanceof Error",
     "  } catch (error) {\n    throw error;\n    const message = error instanceof Error"),
    ("MU88", ENTRY,
     "    options.setFailed(message);",
     "    options.setFailed(escapeCoreText(message));"),
    ("MU89", ENTRY,
     '    id: Number(comment["id"]),',
     '    id: Number(comment["id"] ?? 0),'),
    ("MU90", PKG,
     "bun build --compile --no-compile-autoload-bunfig ./graphing-tools/repo-graph.ts",
     "bun build --compile ./graphing-tools/repo-graph.ts"),
    ("MU91", ENTRY,
     'child.on("close", (code) => done({ code: code ?? 0, stdout, stderr }));',
     'child.on("close", (code) => done({ code: code ?? 0, stdout: "", stderr: "" }));'),
    ("MU-AC17", WORKFLOW,
     "# repo-graph workflow template.\n# Replace <sha> in the `uses:` line below with a release commit sha of\n# bodangren/repo-graph; the placeholder does not resolve on its own.\n# Keep `github-token: ${{ github.token }}`. The default workflow token keeps the\n# comment Bot-authored; a personal token never matches its own comment.\n# Fork note: a pull request from a fork gets the impact report in the job\n# summary and no comment, because its read-only token cannot write to the base repo.\n",
     ""),
    ("MU-AC18", ACTION,
     "    description: Added plus removed plus changed nodes; the string unknown when every count is null.",
     "    description: Added plus removed plus changed nodes."),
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
    if old == "MOVE_BUILD_AFTER_ENTRY":
        after = move_build_after_entry(before)
        if after == before:
            return False, "build block not found"
    elif old == "MOVE_SAVE_BEFORE_ENTRY":
        after = move_save_before_entry(before)
        if after == before:
            return False, "save block not found"
    elif old == "BUILD_WORKING_DIRECTORY":
        start = before.index("    - id: build\n")
        end = before.index("    - id: cache\n")
        block = before[start:end]
        patched = block.replace(
            "      working-directory: ${{ github.action_path }}/../../..",
            "      working-directory: .",
            1,
        )
        if patched == block:
            return False, "build working-directory not found"
        after = before[:start] + patched + before[end:]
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
    out_path = os.path.join(ROOT, "mutation-results-r2.json")
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(results, fh, indent=2)
    print("WROTE", out_path)


if __name__ == "__main__":
    main()
