// p8: concurrent writers, kill mid-write (leftover temp), umask modes, tmpfs output, export-html stub.
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { CLI, SCRATCH, TMP, describe, runCli, show, smallDb, tree } from "./lib";

const base = join(SCRATCH, "p8");
rmSync(base, { recursive: true, force: true });
mkdirSync(base, { recursive: true });

// A. umask modes
for (const um of ["000", "077", "022"]) {
  const dir = join(base, `umask-${um}`);
  mkdirSync(dir, { recursive: true });
  const db = join(dir, "db.sqlite");
  smallDb(db);
  const p = Bun.spawnSync(["sh", "-c", `umask ${um}; exec bun "$0" export-dot "$1" -o new/sub/out.dot`, CLI, db], {
    cwd: dir,
    env: { ...process.env, TMPDIR: TMP },
    stdout: "pipe",
    stderr: "pipe",
  } as never);
  console.log(`A umask ${um}: exit=${p.exitCode}`);
  for (const l of tree(dir).filter((x) => !x.startsWith("db.sqlite"))) console.log(`   ${l.replace(/ ino=\d+/, "")}`);
}

// B. concurrent writers to the same output; a reader polls for torn content
{
  const dir = join(base, "race");
  mkdirSync(dir, { recursive: true });
  const db = join(dir, "db.sqlite");
  smallDb(db);
  const out = join(dir, "out.dot");
  const expected = Bun.spawnSync(["bun", CLI, "export-dot", db], { cwd: dir, env: { ...process.env, TMPDIR: TMP }, stdout: "pipe", stderr: "pipe" } as never).stdout.toString().replace(/\n$/, "");
  const procs = Array.from({ length: 12 }, () =>
    Bun.spawn(["bun", CLI, "export-dot", db, "-o", out], { cwd: dir, env: { ...process.env, TMPDIR: TMP }, stdout: "pipe", stderr: "pipe" }),
  );
  let reads = 0;
  let torn = 0;
  let missing = 0;
  const t0 = Date.now();
  while (procs.some((p) => p.exitCode === null) && Date.now() - t0 < 20000) {
    try {
      const s = readFileSync(out, "utf8");
      reads++;
      if (s !== expected) torn++;
    } catch {
      missing++;
    }
    await new Promise((r) => setImmediate(r));
  }
  await Promise.all(procs.map((p) => p.exited));
  console.log(`B concurrent 12 writers: exits=${JSON.stringify(procs.map((p) => p.exitCode))} reads=${reads} tornReads=${torn} missingReads=${missing} final==expected=${readFileSync(out, "utf8") === expected}`);
  console.log(`   leftover temp files: ${readdirSync(dir).filter((f) => f.startsWith(".repo-graph-")).length}`);
}

// C. kill mid-write: leftover temp file? (big DB from p3 longid case)
{
  const big = join(SCRATCH, "scale-longid-1000-20000-15000.sqlite");
  const dir = join(base, "kill");
  mkdirSync(dir, { recursive: true });
  for (const [sig, ms] of [["SIGKILL", 3200], ["SIGINT", 3600], ["SIGTERM", 3900]] as const) {
    const out = join(dir, `out-${sig}.dot`);
    const p = Bun.spawn(["bun", CLI, "export-dot", big, "-o", out], { cwd: dir, env: { ...process.env, TMPDIR: TMP }, stdout: "pipe", stderr: "pipe" });
    await new Promise((r) => setTimeout(r, ms));
    const running = p.exitCode === null;
    if (running) p.kill(sig);
    await p.exited;
    const left = readdirSync(dir).filter((f) => f.startsWith(".repo-graph-"));
    console.log(`C ${sig} at ${ms} ms: stillRunning=${running} exit=${p.exitCode} leftoverTemp=${JSON.stringify(left.map((f) => `${f}:${statSync(join(dir, f)).size}`))} targetExists=${readdirSync(dir).includes(`out-${sig}.dot`)}`);
    for (const f of left) unlinkSync(join(dir, f));
  }
}

// D. output on another filesystem (tmpfs /dev/shm), twice (overwrite)
{
  const dir = join(base, "shm");
  mkdirSync(dir, { recursive: true });
  const db = join(dir, "db.sqlite");
  smallDb(db);
  const shm = "/dev/shm/review-b-d60bd13";
  const r1 = runCli(["export-dot", db, "-o", join(shm, "out.dot")], dir);
  const r2 = runCli(["export-dot", db, "-o", join(shm, "out.dot")], dir);
  console.log(`D tmpfs: exit1=${r1.code} exit2=${r2.code} listing=${JSON.stringify(readdirSync(shm))}`);
  rmSync(shm, { recursive: true, force: true });
}

// E. export-html is advertised in help but has no handler yet
{
  const dir = join(base, "html");
  mkdirSync(dir, { recursive: true });
  const db = join(dir, "db.sqlite");
  smallDb(db);
  const r = runCli(["export-html", db, "-o", "x.html"], dir);
  console.log(`E export-html stub: exit=${r.code} stdoutLen=${r.stdout.length} stderr=${show(r.stderr, 250)} files=${JSON.stringify(readdirSync(dir))}`);
  const h = runCli(["help"], dir);
  console.log(`E help lists export-html line: ${h.stdout.split("\n").filter((l) => l.includes("export-html")).map((l) => l.trim()).join(" | ")}`);
}
