// h10: CLIENT_LOGIC with prototype-key types, null coordinates (JSON of NaN), and regex-looking queries.
import { CLIENT_LOGIC } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-html-client";

const api = new Function(`${CLIENT_LOGIC}; return { legendTypes, fitView, matchNodesByLabel, nodeDetails, hitTestNode, hitTestEdge };`)() as {
  legendTypes: (n: Array<{ type: string }>) => Array<{ type: string; count: number }>;
  fitView: (xs: unknown[], ys: unknown[], w: number, h: number, p: number) => { x: number; y: number; k: number };
  matchNodesByLabel: (labels: string[], q: string) => number[];
  nodeDetails: (nodes: unknown[], edges: number[][], i: number) => Record<string, unknown>;
  hitTestNode: (xs: unknown[], ys: unknown[], wx: number, wy: number, r: number) => number;
  hitTestEdge: (xs: unknown[], ys: unknown[], e: number[][], wx: number, wy: number, t: number) => number;
};
const out: Record<string, unknown> = {};
out.legendProto = api.legendTypes(["__proto__", "constructor", "toString", "hasOwnProperty", "__proto__", "a"].map((type) => ({ type })));
out.objectPrototypeClean = Object.keys(Object.prototype).length === 0 && ({} as Record<string, unknown>).polluted === undefined;
out.fitNull = api.fitView([null, 5, null], [null, 5, null], 1200, 800, 36);
out.fitEmpty = api.fitView([], [], 1200, 800, 36);
out.fitOne = api.fitView([3], [3], 1200, 800, 36);
out.fitHuge = api.fitView([-1e300, 1e300], [0, 0], 1200, 800, 36);
out.regexQuery = api.matchNodesByLabel(["a.b", "a+b", "(x", "[", "\\"], "(").concat(api.matchNodesByLabel(["a.b", "axb"], "a.b"));
out.regexNoThrow = (() => { try { api.matchNodesByLabel(["x"], "(["); api.matchNodesByLabel(["x"], "*"); return true; } catch { return false; } })();
out.hitNull = api.hitTestNode([null, 1], [null, 1], 0, 0, 10);
out.hitEdgeNaN = api.hitTestEdge([0, 1], [0, 1], [[0, 1]], NaN, NaN, 7);
// the "boot" for big arrays: Math.min.apply limit in this JS engine (Bun/JSC, not Chrome)
const big = new Array(200000).fill(1);
out.applyLimitBun = (() => { try { api.fitView(big, big, 1200, 800, 36); return "ok at 200000"; } catch (e) { return String((e as Error).message); } })();
console.log(JSON.stringify(out, null, 1));
