/**
 * Review A probe: the setFailed double escape (Phase 3, brief item 5).
 *
 * Composes the real entrypoint escapeCoreText with the real @actions/core
 * setFailed and captures the workflow command line. The runner unescapes
 * %25 to %, so the annotation shows the single-escaped text.
 */
const writes: string[] = [];
const original = process.stdout.write.bind(process.stdout);
(process.stdout as unknown as { write: (chunk: unknown) => boolean }).write = (chunk: unknown): boolean => {
  writes.push(String(chunk));
  return true;
};

const entry = await import("/home/daniebo/Desktop/repo-graph/.github/actions/repo-graph-action/entry.ts");
const core = await import("/home/daniebo/Desktop/repo-graph/node_modules/@actions/core/lib/core.js");

const hostile = "crit\r\n::x.ts";
const escaped = entry.escapeCoreText(hostile);
core.setFailed(escaped);
(process.stdout as unknown as { write: typeof original }).write = original;

const command = writes.join("");
console.log("raw input:        " + JSON.stringify(hostile));
console.log("escapeCoreText:   " + JSON.stringify(escaped));
console.log("workflow command: " + JSON.stringify(command));
const runnerView = command.replace(/%25/g, "%").replace(/%0D/g, "\r").replace(/%0A/g, "\n");
console.log("runner displays:  " + JSON.stringify(runnerView));
const expected = "::error::crit%250D%250A%253A%253Ax.ts\n";
console.log("matches verify-notes claim: " + (command === expected));
