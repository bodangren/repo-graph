// q1b: control for q1. A plain-object grouping (the hazard the brief names) must fail on the same prototype keys,
// so the key list in q1 is able to detect that mistake. The product code uses a Map and is not touched.
const KEYS = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "", "a\0b", "proto"];
type Row = { id: string; file_path: string };
const rows: Row[] = KEYS.flatMap((k, i) => [0, 1].map((j) => ({ id: `k${i}_${j}`, file_path: k })));

function mapGroup(rs: Row[]): Map<string, Row[]> {
  const m = new Map<string, Row[]>();
  for (const r of rs) {
    const group = m.get(r.file_path) ?? [];
    group.push(r);
    m.set(r.file_path, group);
  }
  return m;
}
function objectGroup(rs: Row[]): Record<string, Row[]> {
  const o: Record<string, Row[]> = {};
  for (const r of rs) {
    const group = o[r.file_path] ?? [];
    group.push(r);
    o[r.file_path] = group;
  }
  return o;
}

const m = mapGroup(rows);
console.log(`Map grouping: keys=${m.size} (expected ${KEYS.length}) rows=${[...m.values()].reduce((a, g) => a + g.length, 0)} (expected ${rows.length})`);
for (const k of KEYS) {
  try {
    const single = objectGroup(rows.filter((r) => r.file_path === k));
    const got = Object.getOwnPropertyDescriptor(single, k)?.value?.length ?? "no own key";
    const viaIndex = Array.isArray(single[k]) ? (single[k] as Row[]).length : `not an array (${typeof single[k]})`;
    console.log(`plain object, key ${JSON.stringify(k)}: own entries=${got}, o[k] -> ${viaIndex}`);
  } catch (e) {
    console.log(`plain object, key ${JSON.stringify(k)}: THROWS ${(e as Error).constructor.name}: ${(e as Error).message}`);
  }
}
console.log(`Object.prototype untouched after the control: ${JSON.stringify(Object.keys(Object.prototype))} ({}).k0_0=${(({}) as Record<string, unknown>).k0_0}`);
