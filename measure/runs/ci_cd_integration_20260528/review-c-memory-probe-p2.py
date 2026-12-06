import os
import subprocess

scratch = "/home/daniebo/.cache/repo-graph-scratch/rv-c-p2"
env = dict(os.environ)
env["REPO_GRAPH_MAX_RSS_MB"] = "1"
result = subprocess.run(
    [
        "bun",
        "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts",
        "scan",
        ".",
        os.path.join(scratch, "mem.db"),
    ],
    cwd=os.path.join(scratch, "apps", "x"),
    env=env,
    capture_output=True,
    text=True,
)
print("exit", result.returncode)
print("stdout_len", len(result.stdout))
print("stderr", repr(result.stderr[:300]))
