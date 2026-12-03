// P6: directory, FIFO and gitlink in the changed set. Every run has a 10 s kill, so a hang shows as signal SIGKILL and ms near 10000.
import { makeProject, commitAll, git, runDiff, runDiffTraced, readOpens, join, mkdirSync, writeFileSync, symlinkSync, rmSync, spawnSync } from "./lib";

function show(label: string, r: ReturnType<typeof runDiff>): void {
  let summary = "";
  try {
    const rep = JSON.parse(r.out);
    summary = rep.files.map((f: any) => `${f.path}:${f.gitStatus}:${f.status}:${f.nodes?.added ?? "null"}:${f.deltaReason ?? "-"}`).join(" | ") + ` unknown=${rep.unknown}`;
  } catch {
    summary = "(no JSON) " + r.out.slice(0, 60);
  }
  console.log(`[${label}] exit=${r.code} signal=${r.signal} ms=${r.ms} ${summary}`);
  if (r.err.trim()) console.log("   stderr:", JSON.stringify(r.err.slice(0, 240)));
}

// Case 1: stored file replaced by a directory that holds an inner .ts (working tree, git diff HEAD)
{
  const p = makeProject("p6-dir", { "src/x.ts": "export function xx(): number { return 1; }\n" });
  rmSync(join(p.root, "src/x.ts"));
  mkdirSync(join(p.root, "src/x.ts"));
  writeFileSync(join(p.root, "src/x.ts/inner.ts"), "export function inner(): number { return 1; }\n");
  git(p.root, "add", "-A");
  show("dir-in-place-of-file staged vs base", runDiff(p.db, ["base", "--json"], p.tmp, { cwd: p.root, timeout: 10000 }));
  commitAll(p.root, "dir");
  show("dir-in-place-of-file --committed", runDiff(p.db, ["base", "--committed", "--json"], p.tmp, { cwd: p.root, timeout: 10000 }));
  show("dir-in-place-of-file human", runDiff(p.db, ["base"], p.tmp, { cwd: p.root, timeout: 10000 }));
}

// Case 2: stored file replaced by a FIFO in the work tree (local action), diff against HEAD
{
  const p = makeProject("p6-fifo", { "src/f.ts": "export function ff(): number { return 1; }\n" });
  rmSync(join(p.root, "src/f.ts"));
  spawnSync("mkfifo", [join(p.root, "src/f.ts")]);
  const t = runDiffTraced(p.db, ["HEAD", "--json"], p.tmp, join(p.base, "trace.txt"), p.root, 10000);
  show("fifo-in-place-of-file (traced)", t);
  console.log("   read-opens of src/f.ts:", readOpens(t.trace, "src/f.ts").filter((l) => !/"src\/f\.ts"/.test(l)).length);
  const t2 = runDiff(p.db, ["HEAD"], p.tmp, { cwd: p.root, timeout: 10000 });
  show("fifo-in-place-of-file human", t2);
}

// Case 3: gitlink (submodule entry) named like a source file, with an empty directory on disk
{
  const p = makeProject("p6-gitlink");
  const head = git(p.root, "rev-parse", "HEAD").trim();
  mkdirSync(join(p.root, "src/mod.ts"));
  git(p.root, "update-index", "--add", "--cacheinfo", `160000,${head},src/mod.ts`);
  commitAll(p.root, "gitlink");
  show("gitlink named mod.ts", runDiff(p.db, ["base", "--committed", "--json"], p.tmp, { cwd: p.root, timeout: 10000 }));
}

// Case 4: unix socket in place of a stored file
{
  const p = makeProject("p6-sock", { "src/s.ts": "export function ss(): number { return 1; }\n" });
  rmSync(join(p.root, "src/s.ts"));
  const r = spawnSync("python3", ["-I", "-c", "import socket,sys; s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1])", join(p.root, "src/s.ts")]);
  console.log("   socket created:", r.status === 0);
  show("socket-in-place-of-file", runDiff(p.db, ["HEAD", "--json"], p.tmp, { cwd: p.root, timeout: 10000 }));
}
