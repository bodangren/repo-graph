// Review B probe 5: parseActionInputs hostile values, prototype safety,
// error-text leakage.
const { parseActionInputs } = await import(
  "/home/daniebo/Desktop/repo-graph/graphing-tools/action-inputs.ts"
);

// 1. huge string
const huge = "z".repeat(2_000_000);
const outHuge = parseActionInputs({ "INPUT_BASE-REF": huge });
console.log("huge baseRef accepted, length:", outHuge.baseRef.length, "=== input?", outHuge.baseRef === huge);

// 2. NUL and newline and control chars in values
const dirty = "main\u0000\n\u0007\u001b[31m";
const outDirty = parseActionInputs({ "INPUT_BASE-REF": dirty, "INPUT_WORKING-DIRECTORY": "a\u0000b", "INPUT_CRITICAL-PATHS": "x\u0000.ts\ny\u0007.ts" });
console.log("dirty baseRef round-trips:", outDirty.baseRef === dirty);
console.log("dirty criticalPaths:", JSON.stringify(outDirty.criticalPaths));

// 3. prototype pollution attempts through env keys
const hostileEnv = JSON.parse('{"__proto__": {"polluted": "yes"}, "constructor": {"prototype": {"polluted2": "yes"}}, "INPUT_COMMENT-ON-PR": "false"}');
const outProto = parseActionInputs(hostileEnv);
console.log("commentOnPr read correctly:", outProto.commentOnPr === false);
console.log("Object.prototype.polluted after call:", (Object.prototype as Record<string, unknown>)["polluted"]);
console.log("returned own keys:", Object.keys(outProto).sort().join(","));
console.log("returned.polluted:", (outProto as Record<string, unknown>)["polluted"]);
console.log("({} as any).polluted:", ({} as Record<string, unknown>)["polluted"]);

// 4. error text must not echo the hostile value (control chars, secret-like text)
for (const value of ["yes\u0007\u001b[31m sk-SECRET-VALUE\nnext", "1\n<!-- marker -->"]) {
  let message = "";
  try {
    parseActionInputs({ "INPUT_COMMENT-ON-PR": value });
  } catch (e) {
    message = String((e as Error).message);
  }
  console.log("usage error message:", JSON.stringify(message));
  console.log("  echoes hostile value?", message.includes("sk-SECRET") || message.includes("SECRET") || message.includes("\u0007") || message.includes("\u001b") || message.includes("<!--"));
}

// 5. numbers where text is expected (env is always strings in production)
let numResult = "";
try {
  const r = parseActionInputs({ "INPUT_BASE-REF": 123 as unknown as string });
  numResult = "accepted: " + JSON.stringify(r.baseRef);
} catch (e) {
  numResult = "throws: " + String(e);
}
console.log("numeric env value:", numResult);

// 6. env read once, never eval'd: static proof below in grep; here check no global mutation
console.log("globalThis untouched keys:", Object.keys(globalThis).length > 0 ? "n/a" : "n/a");
