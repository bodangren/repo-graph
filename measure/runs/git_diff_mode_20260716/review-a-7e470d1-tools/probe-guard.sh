#!/usr/bin/env bash
# Review A (7e470d1) probe: D4 on unsafe paths, over-budget files, and metadata-current symlinks.
# Run: bash measure/runs/git_diff_mode_20260716/review-a-7e470d1-tools/probe-guard.sh <scratch-dir> <repo-graph.ts>
set -u
S="$1"; RG="$2"
rm -rf "$S"; mkdir -p "$S/repo/src"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
g() { git -C "$S/repo" -c user.name=T -c user.email=t@example.com -c commit.gpgsign=false "$@"; }
fn() { printf 'export function %s(): number {\n  return 1;\n}\n' "$1"; }
cd "$S/repo"
printf '{"compilerOptions":{"strict":true},"include":["src/**/*.ts"]}\n' > tsconfig.json
for n in outx fifo other plain hashtarget; do fn "$n" > "src/$n.ts"; done
ln -s hashtarget.ts src/hash.ts
g init -q; g add -A; g commit -q -m c1
bun "$RG" scan "$S/repo" "$S/g.db" >/dev/null 2>&1 || echo "scan failed"
printf 'SECRET\n' > "$S/outside.ts"
rm src/outx.ts; ln -s "$S/outside.ts" src/outx.ts
rm src/fifo.ts; mkfifo src/fifo.ts
fn plain2 >> src/plain.ts
# hash.ts: same size, same floored mtime, other target content.
M=$(stat -c %Y src/hashtarget.ts); fn hashtargeX > src/hashtarget.ts; touch -d "@$M" src/hashtarget.ts
echo "== unsafe outside symlink, plain stale, hash symlink (no fifo) =="
mv src/fifo.ts "$S/fifo.keep"; fn fifo > src/fifo.ts; touch -d "@$(( $(date +%s) - 100000 ))" src/fifo.ts
timeout 60 bun "$RG" diff "$S/g.db" HEAD --json --strict > "$S/out1.json" 2> "$S/err1.txt"; echo "exit=$?"
cat "$S/err1.txt"
python3 -I -c 'import json,sys; r=json.load(open(sys.argv[1])); [print(" ",f["path"],f["status"],f.get("deltaReason","-"),f["nodes"]) for f in r["files"]]; print("  warnings", len(r["warnings"]))' "$S/out1.json"
echo "== fifo in place of a tracked file =="
rm src/fifo.ts; mv "$S/fifo.keep" src/fifo.ts
timeout 30 bun "$RG" diff "$S/g.db" HEAD --json > "$S/out2.json" 2> "$S/err2.txt"; echo "exit=$? (124 = timeout, hang)"
head -c 600 "$S/err2.txt"; echo
python3 -I -c 'import json,sys; r=json.load(open(sys.argv[1])); [print(" ",f["path"],f["status"],f.get("deltaReason","-")) for f in r["files"]]' "$S/out2.json" 2>/dev/null || echo "  no JSON on stdout"
rm -f src/fifo.ts
