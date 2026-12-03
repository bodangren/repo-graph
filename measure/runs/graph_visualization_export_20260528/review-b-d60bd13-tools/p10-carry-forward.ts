// p10: Phase 1 carry-forwards seen through the real CLI, and the ambiguous candidate list size.
import { join } from "path";
import { Database } from "bun:sqlite";
import { SCRATCH, fill, makeDbAt, runCli, show, smallDb } from "./lib";

const dir = join(SCRATCH, "p10");

// 1. ambiguous list size (10000 candidates, DB from p4)
{
  const db = join(SCRATCH, "ro-ambiguous-10000", "db.sqlite");
  const r = runCli(["export-dot", db, "--from", "dup"], dir.replace("p10", "ro-ambiguous-10000"));
  console.log(`ambiguous 10000: exit=${r.code} ${r.ms} ms stdoutLen=${r.stdout.length} stderrBytes=${r.stderr.length} stderrLines=${r.stderr.split("\n").length - 1}`);
}

// 2. S6c: huge --from value through argv (single arg limit is 128 KiB)
{
  const db = join(dir, "db.sqlite");
  smallDb(db);
  for (const n of [49990, 60000, 120000]) {
    const r = runCli(["export-dot", db, "--from", "a".repeat(n)], dir);
    console.log(`--from ${n} chars: exit=${r.code} ${r.ms} ms stdoutLen=${r.stdout.length} stderr=${show(r.stderr.replace(/a{20,}/g, "a…"), 160)}`);
  }
}

// 3. S2: NULL node id with the real schema
{
  const dbPath = join(dir, "nullid.sqlite");
  const db = makeDbAt(dbPath);
  fill(db, [{ id: "n1", type: "function", name: "n1", file_path: "", package_id: null }], []);
  db.exec("INSERT INTO nodes (id, type, name, file_path) VALUES (NULL, 'function', 'x', '')");
  db.close();
  const r = runCli(["export-dot", dbPath], dir);
  console.log(`NULL id default selection: exit=${r.code} stdoutLen=${r.stdout.length} stderr=${show(r.stderr, 200)}`);
}

// 4. S1: not re-probed; check engine file unchanged in this phase by git (done in shell)

// 5. read-only open really is read-only: attempt a write through the same open options
{
  const dbPath = join(dir, "db.sqlite");
  const ro = new Database(dbPath, { readonly: true });
  try {
    ro.exec("CREATE TABLE zz (a)");
    console.log("readonly handle accepted a write (unexpected)");
  } catch (e) {
    console.log(`readonly handle rejects writes: ${(e as Error).message}`);
  }
  ro.close();
}
