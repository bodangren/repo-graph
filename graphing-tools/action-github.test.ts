import { describe, expect, it } from "bun:test";

/**
 * Phase 2 Red — failing comment-upsert tests for the action (GH-1 to GH-6).
 *
 * Track: ci_cd_integration_20260528. Strategy: test-strategy.md section 9.
 * Every test fails at Red: `graphing-tools/action-github.ts` is absent, so
 * the loader throws the named missing-module error. No test type-imports the
 * new module, so `bun run typecheck` stays green. All state is in memory;
 * no network call, no token, no file write.
 *
 * Contract names Green must provide (strategy section 7.1 and 7.5):
 *   `MARKER = "<!-- repo-graph-impact -->"`.
 *   `GitHubClient` with
 *     `listComments(opts: { per_page: number; page: number }):
 *       Promise<Array<{ id: number; body: string }>>`,
 *     `createComment(body: string): Promise<{ id: number; body: string }>`,
 *     `updateComment(id: number, body: string):
 *       Promise<{ id: number; body: string }>`.
 *   `upsertComment(client, marker, body): Promise<"created" | "updated">`.
 *   List with `per_page: 100`, starting at page 1. Follow the next page while
 *   the current page holds exactly 100 comments; stop after 10 pages.
 *   A comment matches when its trimmed body starts with the marker.
 *   On a match update the first match in list order (lowest page, then lowest
 *   index) with the new body and create nothing. On a miss create once with
 *   the new body.
 */

const MARKER = "<!-- repo-graph-impact -->";

interface GhComment {
  id: number;
  body: string;
}

interface GitHubClient {
  listComments(opts: { per_page: number; page: number }): Promise<GhComment[]>;
  createComment(body: string): Promise<GhComment>;
  updateComment(id: number, body: string): Promise<GhComment>;
}

interface GithubModule {
  upsertComment: (client: GitHubClient, marker: string, body: string) => Promise<"created" | "updated">;
}

/** Load the not-yet-existing github module, or throw a named missing-module error. */
async function loadGithub(): Promise<GithubModule> {
  try {
    return (await import("./" + "action-github")) as GithubModule;
  } catch {
    throw new Error("missing module: graphing-tools/action-github.ts");
  }
}

interface CallLog {
  list: Array<{ per_page: number; page: number }>;
  create: string[];
  update: Array<{ id: number; body: string }>;
}

/** In-memory fake client over fixed pages; records every call. */
function fakeClient(pages: GhComment[][]): { client: GitHubClient; calls: CallLog } {
  const calls: CallLog = { list: [], create: [], update: [] };
  let nextId = 9000;
  const client: GitHubClient = {
    async listComments(opts) {
      calls.list.push({ ...opts });
      return pages[opts.page - 1] ?? [];
    },
    async createComment(body) {
      calls.create.push(body);
      nextId += 1;
      return { id: nextId, body };
    },
    async updateComment(id, body) {
      calls.update.push({ id, body });
      return { id, body };
    },
  };
  return { client, calls };
}

/** Numbered filler comments whose bodies never hold the marker. */
function filler(count: number, startId: number): GhComment[] {
  const out: GhComment[] = [];
  for (let index = 0; index < count; index++) {
    out.push({ id: startId + index, body: `review note ${startId + index}` });
  }
  return out;
}

describe("GH-1 comment pages are walked with per_page 100 to the last page", () => {
  it("reads two pages with per_page 100 and creates once when the marker is absent", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([filler(100, 1), filler(3, 101)]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew body`);
    expect(calls.list).toEqual([
      { per_page: 100, page: 1 },
      { per_page: 100, page: 2 },
    ]);
    expect(calls.create).toEqual([`${MARKER}\nnew body`]);
    expect(calls.update).toEqual([]);
    expect(result).toBe("created");
  });

  it("reads at most 10 pages: a marker past the cap is missed and a comment is created", async () => {
    const github = await loadGithub();
    const pages: GhComment[][] = [];
    for (let page = 0; page < 11; page++) {
      pages.push(filler(100, 1 + page * 100));
    }
    pages[10][50] = { id: 1051, body: `${MARKER}\ntoo far` };
    const { client, calls } = fakeClient(pages);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew body`);
    expect(calls.list.length).toBe(10);
    expect(calls.list[9]).toEqual({ per_page: 100, page: 10 });
    expect(calls.update).toEqual([]);
    expect(calls.create).toEqual([`${MARKER}\nnew body`]);
    expect(result).toBe("created");
  });
});

describe("GH-2 marker on page 1 updates that comment and creates nothing", () => {
  it("updates the marker id with the new body and returns updated", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([
      [{ id: 7, body: `${MARKER}\nold report` }, ...filler(99, 8)],
      filler(2, 200),
    ]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew report`);
    expect(calls.update).toEqual([{ id: 7, body: `${MARKER}\nnew report` }]);
    expect(calls.create).toEqual([]);
    expect(result).toBe("updated");
  });
});

describe("GH-3 marker on page 2 updates the page 2 id", () => {
  it("walks past the full first page and updates the page 2 marker", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([
      filler(100, 1),
      [{ id: 205, body: `${MARKER}\nold report` }, ...filler(4, 206)],
    ]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew report`);
    expect(calls.list.length).toBeGreaterThanOrEqual(2);
    expect(calls.list[0]).toEqual({ per_page: 100, page: 1 });
    expect(calls.list[1]).toEqual({ per_page: 100, page: 2 });
    expect(calls.update).toEqual([{ id: 205, body: `${MARKER}\nnew report` }]);
    expect(calls.create).toEqual([]);
    expect(result).toBe("updated");
  });
});

describe("GH-4 no marker creates one comment (control)", () => {
  it("creates once with the body and returns created", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([[{ id: 1, body: "plain review" }]]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nreport`);
    expect(calls.create).toEqual([`${MARKER}\nreport`]);
    expect(calls.update).toEqual([]);
    expect(result).toBe("created");
  });
});

describe("GH-5 match means the trimmed body starts with the marker", () => {
  it("does not match a body that holds the marker after other text", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([[{ id: 11, body: `see report\n${MARKER}` }]]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew`);
    expect(calls.update).toEqual([]);
    expect(calls.create).toEqual([`${MARKER}\nnew`]);
    expect(result).toBe("created");
  });

  it("matches a body that starts with the marker after leading whitespace", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([[{ id: 12, body: `  \n ${MARKER}\nold` }]]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew`);
    expect(calls.update).toEqual([{ id: 12, body: `${MARKER}\nnew` }]);
    expect(calls.create).toEqual([]);
    expect(result).toBe("updated");
  });
});

describe("GH-6 two marker comments update only the first in list order", () => {
  it("updates the lowest id and creates nothing", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([
      [{ id: 3, body: `${MARKER}\nfirst` }, { id: 9, body: `${MARKER}\nsecond` }],
    ]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew`);
    expect(calls.update).toEqual([{ id: 3, body: `${MARKER}\nnew` }]);
    expect(calls.create).toEqual([]);
    expect(result).toBe("updated");
  });
});
