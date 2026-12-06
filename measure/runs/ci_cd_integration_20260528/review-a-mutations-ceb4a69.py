#!/usr/bin/env python3
"""Review A mutation harness for the Phase 2 fix round (ci_cd_integration_20260528).

Runs MU13 to MU35 against the real audited modules in a scratch copy and prints
one compact line per mutation. Nothing in the repository is modified.
"""
import json
import os
import re
import shutil
import subprocess

MUT = "/home/daniebo/.cache/repo-graph-scratch/review-a-ceb4a69/mut"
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
    # Phase 2 round-1 mutations, re-run on the fixed modules.
    ("MU13", GH, "const MAX_PAGES = 10;", "const MAX_PAGES = 1;"),
    ("MU14", GH,
     '    if (match) {\n      await client.updateComment(match.id, body);\n      return "updated";\n    }',
     '    if (match) {\n      await client.createComment(body);\n      return "created";\n    }'),
    ("MU15", GH,
     "const match = comments.find((comment) => isBotMarkerComment(comment, marker));",
     'const match = comments.findLast((comment) => typeof comment.body === "string" && comment.body.includes(marker));'),
    ("MU16", RUN,
     "if (deps.event.headRepoFullName !== deps.event.repository) {",
     "if (deps.event.headRepoFullName === deps.event.repository) {"),
    ("MU17", RUN, "if (!deps.baseDbExists) {", "if (true) {"),
    ("MU18", RUN, "if (!deps.baseDbExists) {", "if (false) {"),
    ("MU19a", RUN,
     '    deps.setFailed(`repo-graph: critical impact in ${matched.length} path(s): ${matched.join(", ")}`);',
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
    # Phase 2 fix-round mutations.
    ("MU26", RUN,
     'scan = await deps.runCli([deps.binaryPath, "scan", ".", deps.baseDbPath], { cwd: workingDirectory });',
     'scan = await deps.runCli([deps.binaryPath, "scan", workingDirectory, deps.baseDbPath], { cwd: workingDirectory });'),
    ("MU27", RUN,
     '      baseCheckout = await deps.runCli(["git", "checkout", "--detach", deps.event.baseSha], {\n        cwd: workingDirectory,\n      });',
     '      baseCheckout = { code: 0, stdout: "", stderr: "" };'),
    ("MU28", RUN,
     '      baseCheckout = await deps.runCli(["git", "checkout", "--detach", deps.event.baseSha], {',
     '      baseCheckout = await deps.runCli(["git", "checkout", "--detach", deps.event.headSha], {'),
    ("MU28b", RUN,
     '      restore = await deps.runCli(["git", "checkout", "--detach", deps.event.headSha], {',
     '      restore = await deps.runCli(["git", "checkout", "--detach", deps.event.baseSha], {'),
    ("MU29", RUN,
     '    let restore: CliResult | undefined;\n    let restoreError: unknown;\n    try {\n      restore = await deps.runCli(["git", "checkout", "--detach", deps.event.headSha], {\n        cwd: workingDirectory,\n      });\n    } catch (error) {\n      restoreError = error;\n    }',
     '    let restore: CliResult | undefined;\n    let restoreError: unknown;\n    if (scanError === undefined && scan?.code === 0) {\n      try {\n        restore = await deps.runCli(["git", "checkout", "--detach", deps.event.headSha], {\n          cwd: workingDirectory,\n        });\n      } catch (error) {\n        restoreError = error;\n      }\n    }'),
    ("MU30", GH,
     '  return (user as Record<string, unknown>)["type"] === "Bot";',
     "  return true;"),
    ("MU31", GH,
     '  if (typeof row["id"] !== "number" || !Number.isFinite(row["id"])) return false;\n',
     ""),
    ("MU32", RUN,
     "const summaryText = `${notice}\\n\\n${outputs.impactReport}`;",
     "const summaryText = notice;"),
    ("MU33", RUN,
     '  const detail = escapeControlCharacters(result.stderr.trim()) || escapeControlCharacters(result.stdout.trim());',
     '  const detail = escapeControlCharacters(result.stdout.trim());'),
    ("MU34", RUN,
     '    try {\n      await deps.writeSummary(summaryText);\n    } catch {\n      // A failing summary writer never rejects the run. The result still carries the summary text.\n    }',
     "    await deps.writeSummary(summaryText);"),
    ("MU35", RUN, "const SHA_PATTERN = /^[0-9a-f]{7,40}$/i;", "const SHA_PATTERN = /^.*$/;"),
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
