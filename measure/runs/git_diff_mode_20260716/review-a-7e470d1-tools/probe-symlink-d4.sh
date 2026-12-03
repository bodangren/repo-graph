#!/usr/bin/env bash
# Review A (7e470d1): a git-listed symlink that is current by metadata (spec D2 line 48) but has new target content.
# Run: bash measure/runs/git_diff_mode_20260716/review-a-7e470d1-tools/probe-symlink-d4.sh <scratch-dir> <repo-graph.ts>
set -u
S="$1"; RG="$2"
rm -rf "$S"; mkdir -p "$S/repo/src"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
g() { git -C "$S/repo" -c user.name=T -c user.email=t@example.com -c commit.gpgsign=false "$@"; }
cd "$S/repo"
printf '{"compilerOptions":{"strict":true},"include":["src/**/*.ts"]}\n' > tsconfig.json
printf 'export function one(): number {\n  return 1;\n}\n' > src/t1.ts
printf 'export function two(): number {\n  return 2;\n}\n' > src/t2.ts
touch -d @1700000000 src/t1.ts src/t2.ts
ln -s t1.ts src/link.ts
g init -q; g add -A; g commit -q -m c1
bun "$RG" scan "$S/repo" "$S/g.db" >/dev/null 2>&1 || echo "scan failed"
rm src/link.ts; ln -s t2.ts src/link.ts
timeout 60 bun "$RG" diff "$S/g.db" HEAD --json --strict > "$S/out.json" 2> "$S/err.txt"; echo "exit=$?"
cat "$S/err.txt"
python3 -I -c 'import json,sys; r=json.load(open(sys.argv[1])); [print(" ",f["path"],f["status"],f.get("deltaReason","-")) for f in r["files"]]' "$S/out.json"
