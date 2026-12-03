// Q6: the scan-current warning for a symlink advises `repo-graph update <db> <symlink>`. What does update do with that path?
// Uses a scratch copy of the DB from q1-outside-file-match (a symlink to an outside file with equal size and mtime). Strace shows read-opens.
import { SCRATCH, join, CLI, cleanEnv, spawnSync, sha, readFileSync, existsSync } from "./lib";
import { copyFileSync } from "fs";

const b = join(SCRATCH, "work", "q1-outside-file-match");
const db = join(b, "advice.db");
copyFileSync(join(b, "proj.db"), db);
const link = join(b, "proj/src/a.ts");
const trace = join(b, "tmp/trace-advice.txt");
const r = spawnSync("strace", ["-f", "-qq", "--kill-on-exit", "-e", "trace=openat", "-s", "120", "-o", trace, "bun", CLI, "update", db, link], {
  env: cleanEnv({ TMPDIR: join(b, "tmp") }), encoding: "utf8", cwd: join(b, "proj"), timeout: 30000, killSignal: "SIGKILL",
});
console.log("update exit", r.status, "signal", r.signal);
console.log("stdout:", JSON.stringify(r.stdout.slice(0, 300)));
console.log("stderr:", JSON.stringify(r.stderr.slice(0, 300)));
const t = existsSync(trace) ? readFileSync(trace, "utf8").split("\n") : [];
const reads = t.filter((l) => l.includes("src/a.ts") && /O_RDONLY/.test(l) && !/O_PATH|ENOENT/.test(l));
const outsideReads = t.filter((l) => l.includes("outside/same.ts") && /O_RDONLY/.test(l) && !/O_PATH|ENOENT/.test(l));
console.log("read-opens of the symlink path:", reads.length, "| read-opens naming the outside target:", outsideReads.length);
console.log("DB changed by update:", sha(join(b, "proj.db")) !== sha(db));
