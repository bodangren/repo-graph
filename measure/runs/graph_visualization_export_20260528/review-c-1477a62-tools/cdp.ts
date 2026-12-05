// Minimal Chrome DevTools protocol client for Review C Phase 3 (bun, no dependency).
import { mkdirSync } from "node:fs";

export type Chrome = {
  proc: ReturnType<typeof Bun.spawn>;
  port: number;
  profile: string;
};

export async function launch(scratch: string, port: number, width = 1280, height = 800): Promise<Chrome> {
  const profile = `${scratch}/chrome-profile-${port}`;
  mkdirSync(profile, { recursive: true });
  const proc = Bun.spawn(
    [
      "google-chrome",
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      `--window-size=${width},${height}`,
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore", env: { ...process.env, TMPDIR: `${scratch}/tmp` } },
  );
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) return { proc, port, profile };
    } catch {}
    await Bun.sleep(100);
  }
  throw new Error("chrome did not start");
}

export function killChrome(c: Chrome) {
  // kill only the processes that use this profile directory
  Bun.spawnSync(["pkill", "-f", "--", `--user-data-dir=${c.profile}`]);
}

export class Page {
  ws!: WebSocket;
  id = 0;
  pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  listeners: Array<(method: string, params: any) => void> = [];
  console: string[] = [];
  exceptions: string[] = [];
  requests: string[] = [];

  static async open(c: Chrome): Promise<Page> {
    const list = (await (await fetch(`http://127.0.0.1:${c.port}/json/list`)).json()) as any[];
    const target = list.find((t) => t.type === "page")!;
    const p = new Page();
    p.ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((res, rej) => {
      p.ws.onopen = () => res();
      p.ws.onerror = (e) => rej(e);
    });
    p.ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id !== undefined) {
        const w = p.pending.get(msg.id);
        if (w) {
          p.pending.delete(msg.id);
          if (msg.error) w.reject(new Error(JSON.stringify(msg.error)));
          else w.resolve(msg.result);
        }
      } else {
        if (msg.method === "Runtime.consoleAPICalled") p.console.push(`${msg.params.type}: ${msg.params.args.map((a: any) => a.value ?? a.description).join(" ")}`);
        if (msg.method === "Runtime.exceptionThrown") p.exceptions.push(JSON.stringify(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text));
        if (msg.method === "Network.requestWillBeSent") p.requests.push(msg.params.request.url);
        for (const l of p.listeners) l(msg.method, msg.params);
      }
    };
    await p.send("Page.enable");
    await p.send("Runtime.enable");
    await p.send("Network.enable");
    return p;
  }

  send(method: string, params: any = {}): Promise<any> {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T = any>(expression: string): Promise<T> {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error("eval failed: " + JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
    return r.result.value as T;
  }

  async navigate(url: string): Promise<number> {
    const t0 = performance.now();
    const loaded = new Promise<void>((res) => {
      const l = (m: string) => {
        if (m === "Page.loadEventFired") {
          this.listeners = this.listeners.filter((x) => x !== l);
          res();
        }
      };
      this.listeners.push(l);
    });
    await this.send("Page.navigate", { url });
    await loaded;
    return performance.now() - t0;
  }

  async viewport(width: number, height: number, dpr = 1, mobile = false) {
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: dpr, mobile });
  }

  async mouse(type: "mousePressed" | "mouseReleased" | "mouseMoved" | "mouseWheel", x: number, y: number, extra: any = {}) {
    await this.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" || type === "mouseWheel" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1, ...extra });
  }

  async click(x: number, y: number) {
    await this.mouse("mouseMoved", x, y);
    await this.mouse("mousePressed", x, y);
    await this.mouse("mouseReleased", x, y);
  }

  async screenshot(path: string) {
    const r = await this.send("Page.captureScreenshot", { format: "png" });
    await Bun.write(path, Buffer.from(r.data, "base64"));
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

/** Injected before any page script: records the 2D canvas calls of the last frame. Skipped when the hash holds "noinst". */
export const RECORDER = `
(function(){
  if (location.hash.indexOf("noinst") >= 0) return;
  var proto = CanvasRenderingContext2D.prototype;
  var log = window.__log = { draws: 0, ops: [] };
  ["clearRect","translate","scale","beginPath","moveTo","lineTo","arc","stroke","fill"].forEach(function(name){
    var orig = proto[name];
    proto[name] = function(){
      if (name === "clearRect") { log.ops = []; log.draws++; }
      var a = Array.prototype.slice.call(arguments);
      log.ops.push([name, a, this.fillStyle, this.strokeStyle, this.lineWidth]);
      return orig.apply(this, arguments);
    };
  });
  window.__summary = function(limit){
    var ops = log.ops, t = { x: 0, y: 0, k: 1 }, kind = "", last = null, line = null;
    var fills = [], rings = [], lines = 0, hot = 0;
    for (var i = 0; i < ops.length; i++) {
      var o = ops[i], n = o[0], a = o[1];
      if (n === "translate") { t.x = a[0]; t.y = a[1]; }
      else if (n === "scale") { t.k = a[0]; }
      else if (n === "arc") { last = { x: a[0], y: a[1], r: a[2] }; kind = "arc"; }
      else if (n === "moveTo") { line = { x1: a[0], y1: a[1] }; kind = "line"; }
      else if (n === "lineTo") { line.x2 = a[0]; line.y2 = a[1]; }
      else if (n === "fill") { fills.push({ x: last.x, y: last.y, r: last.r, c: o[2] }); }
      else if (n === "stroke") {
        if (kind === "arc") rings.push({ x: last.x, y: last.y, r: last.r, c: o[3], lw: o[4] });
        else { lines++; if (o[3] === "#ef4444") hot++; }
      }
    }
    return { draws: log.draws, t: t, fills: limit === 0 ? fills.length : fills, rings: rings, lines: lines, hot: hot };
  };
})();
`;
