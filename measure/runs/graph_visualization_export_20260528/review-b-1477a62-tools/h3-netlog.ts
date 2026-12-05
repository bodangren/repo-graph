// h3: load an exported page from file:// in headless Chrome with a net log and no DNS; list every URL and host the net stack saw.
// usage: bun h3-netlog.ts <html file> <label>
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { SCRATCH } from "./lib";

const file = process.argv[2]!;
const label = process.argv[3] ?? "net";
const profile = join(SCRATCH, "chrome-profile-" + label);
mkdirSync(profile, { recursive: true });
const netlog = join(SCRATCH, `netlog-${label}.json`);
const proc = Bun.spawn(
  [
    "google-chrome",
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--disable-extensions",
    "--disable-background-networking",
    `--user-data-dir=${profile}`,
    "--virtual-time-budget=8000",
    "--host-resolver-rules=MAP * ~NOTFOUND",
    `--log-net-log=${netlog}`,
    "--net-log-capture-mode=Everything",
    "--dump-dom",
    `file://${file}`,
  ],
  { cwd: SCRATCH, stdout: "pipe", stderr: "pipe", killSignal: "SIGKILL" },
);
const timer = setTimeout(() => proc.kill("SIGKILL"), 60000);
const [dom] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
await proc.exited;
clearTimeout(timer);
const rendered = dom.match(/data-rendered="(\d+)"/)?.[1];
const j = JSON.parse(readFileSync(netlog, "utf8"));
const urls = new Set<string>();
const hosts = new Set<string>();
const srcNames: Record<number, string> = {};
for (const [name, id] of Object.entries(j.constants.logSourceType as Record<string, number>)) srcNames[id] = name;
const urlRequestUrls = new Set<string>();
for (const e of j.events) {
  const p = e.params ?? {};
  if (typeof p.url === "string") {
    urls.add(p.url);
    if (srcNames[e.source?.type] === "URL_REQUEST") urlRequestUrls.add(p.url);
  }
  if (typeof p.host === "string") hosts.add(p.host);
}
const out = {
  label,
  exit: proc.exitCode,
  domBytes: dom.length,
  rendered,
  scriptsInDom: (dom.match(/<script/g) ?? []).length,
  imgInDom: (dom.match(/<img/g) ?? []).length,
  events: j.events.length,
  urlRequestUrls: [...urlRequestUrls],
  allUrlsCount: urls.size,
  allUrlsSample: [...urls].slice(0, 12),
  hosts: [...hosts].slice(0, 12),
};
writeFileSync(join(SCRATCH, `h3-${label}.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
