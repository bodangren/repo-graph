import { describe, expect, it } from "bun:test";

/**
 * Phase 2 Red fix round — comment-upsert tests (GH-1 to GH-8).
 *
 * Track: ci_cd_integration_20260528. Strategy: test-strategy.md
 * section 9 plus section 'Phase 2 fix round' (GH-7, GH-8, MU26-MU35).
 * The modules exist (Green Phase 2 landed), so these tests run against the
 * real `graphing-tools/action-github.ts` through a non-literal dynamic
 * import. No test type-imports the module, so `bun run typecheck` stays
 * green. All state is in memory; no network call, no token, no file write.
 *
 * Contract Green must provide (strategy sections 7.1 and 7.5):
 *   `MARKER = "<!-- repo-graph-impact -->"`.
 *   `GhComment` with `id`, `body`, and optional `user: { login, type }`.
 *     `user` stays optional so a malformed row is skippable, never fatal.
 *   `GitHubClient` with
 *     `listComments(opts: { per_page: number; page: number }):
 *       Promise<GhComment[]>`,
 *     `createComment(body: string): Promise<GhComment>`,
 *     `updateComment(id: number, body: string): Promise<GhComment>`.
 *   `upsertComment(client, marker, body): Promise<"created" | "updated">`.
 *   List with `per_page: 100`, starting at page 1. Follow the next page while
 *   the current page holds exactly 100 comments; stop after 10 pages.
 *   A comment matches only when its trimmed body starts with the marker AND
 *   `user?.type` is `"Bot"`. A human comment that holds the marker text is
 *   never updated; when only a human marker comment exists, a new comment is
 *   created. A row with a missing or non-numeric id, or a non-string body,
 *   is skipped and its id is never passed to `updateComment`.
 *   On a match update the first match in list order (lowest page, then lowest
 *   index) with the new body and create nothing. On a miss create once with
 *   the new body.
 */

const MARKER = "<!-- repo-graph-impact -->";
const BOT = { login: "repo-graph-bot", type: "Bot" };
const HUMAN = { login: "mallory", type: "User" };

interface GhComment {
  id?: number | string;
  body?: string;
  user?: { login?: string; type?: string };
}

interface GitHubClient {
  listComments(opts: { per_page: number; page: number }): Promise<GhComment[]>;
  createComment(body: string): Promise<GhComment>;
  updateComment(id: number, body: string): Promise<GhComment>;
}

interface GithubModule {
  upsertComment: (client: GitHubClient, marker: string, body: string) => Promise<"created" | "updated">;
}

/** Load the github module through a non-literal import (keeps typecheck green). */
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

/** A bot comment that the upsert may match. */
function bot(id: number, body: string): GhComment {
  return { id, body, user: { ...BOT } };
}

/** A human comment that the upsert must never match. */
function human(id: number, body: string): GhComment {
  return { id, body, user: { ...HUMAN } };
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
    pages[10][50] = bot(1051, `${MARKER}\ntoo far`);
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
      [bot(7, `${MARKER}\nold report`), ...filler(99, 8)],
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
      [bot(205, `${MARKER}\nold report`), ...filler(4, 206)],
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
    const { client, calls } = fakeClient([[bot(11, `see report\n${MARKER}`)]]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew`);
    expect(calls.update).toEqual([]);
    expect(calls.create).toEqual([`${MARKER}\nnew`]);
    expect(result).toBe("created");
  });

  it("matches a body that starts with the marker after leading whitespace", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([[bot(12, `  \n ${MARKER}\nold`)]]);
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
      [bot(3, `${MARKER}\nfirst`), bot(9, `${MARKER}\nsecond`)],
    ]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew`);
    expect(calls.update).toEqual([{ id: 3, body: `${MARKER}\nnew` }]);
    expect(calls.create).toEqual([]);
    expect(result).toBe("updated");
  });
});

describe("GH-7 only bot comments match the marker", () => {
  it("skips a human marker comment and updates the later bot marker", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([
      [human(11, `${MARKER}\nplanted`), bot(12, `${MARKER}\nold report`)],
    ]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew report`);
    expect(calls.update).toEqual([{ id: 12, body: `${MARKER}\nnew report` }]);
    expect(calls.create).toEqual([]);
    expect(result).toBe("updated");
  });

  it("creates when only a human marker comment exists", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([[human(11, `${MARKER}\nplanted`)]]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew report`);
    expect(calls.update).toEqual([]);
    expect(calls.create).toEqual([`${MARKER}\nnew report`]);
    expect(result).toBe("created");
  });

  it("creates when the marker row has no user at all", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([[{ id: 13, body: `${MARKER}\nno user` }]]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew report`);
    expect(calls.update).toEqual([]);
    expect(calls.create).toEqual([`${MARKER}\nnew report`]);
    expect(result).toBe("created");
  });
});

describe("GH-8 rows without a usable id are never updated", () => {
  it("skips a marker row with no id and updates the valid bot marker", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([
      [{ body: `${MARKER}\nno id`, user: { ...BOT } }, bot(22, `${MARKER}\nold`)],
    ]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew`);
    expect(calls.update).toEqual([{ id: 22, body: `${MARKER}\nnew` }]);
    expect(calls.create).toEqual([]);
    expect(result).toBe("updated");
  });

  it("skips a marker row with a non-numeric id and updates the valid bot marker", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([
      [{ id: "abc", body: `${MARKER}\nbad id`, user: { ...BOT } }, bot(23, `${MARKER}\nold`)],
    ]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew`);
    expect(calls.update).toEqual([{ id: 23, body: `${MARKER}\nnew` }]);
    expect(result).toBe("updated");
  });

  it("creates when the only marker row has no id and never passes undefined to update", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([
      [{ body: `${MARKER}\nno id`, user: { ...BOT } }],
    ]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew`);
    expect(calls.update).toEqual([]);
    expect(calls.create).toEqual([`${MARKER}\nnew`]);
    expect(result).toBe("created");
  });

  it("skips a row with no body without throwing", async () => {
    const github = await loadGithub();
    const { client, calls } = fakeClient([
      [{ id: 30, user: { ...BOT } }, bot(31, `${MARKER}\nold`)],
    ]);
    const result = await github.upsertComment(client, MARKER, `${MARKER}\nnew`);
    expect(calls.update).toEqual([{ id: 31, body: `${MARKER}\nnew` }]);
    expect(result).toBe("updated");
  });
});
