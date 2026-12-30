/**
 * Contract of the pages that a user of repo-graph reads (track graph_quality_20261228, story S1).
 *
 * USER-1: every page names the Rust version and calls the Bun version deprecated. The list of pages comes from git, so a
 * new page cannot miss the check. Records in `measure/`, vendored code, and test fixtures are not pages.
 * USER-2: the documented option ranges are the ranges of the Rust parsers (`rust/src/cli.rs`, `rust/src/update.rs`).
 */
import { describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..");
const VERSION_STATEMENT = "The Rust version of repo-graph is the only maintained version. The TypeScript version for Bun is deprecated.";
const NOT_PAGES = ["measure/", "rust/vendor/", "rust/tests/fixtures/", "rust/tests/expected/"];

/** The Markdown files of the repository, tracked or new, without the records and the fixtures. */
function pages(): string[] {
  const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.md", "*.mdx"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return listed.split("\0").filter((path) => path !== "" && !NOT_PAGES.some((prefix) => path.startsWith(prefix)));
}

/** The text of a page as one line, without quote markers. */
function proseOf(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8").replace(/^>[ \t]?/gm, "").replace(/\s+/g, " ");
}

describe("user documentation", () => {
  it("USER-1 lists the pages of the repository", () => {
    expect(pages()).toEqual(
      expect.arrayContaining(["README.md", "DESIGN.md", "docs/ci-cd.md", "rust/README.md", "rust/tests/README.md"])
    );
  });

  it("USER-1 every page names the Rust version and calls the Bun version deprecated", () => {
    expect(pages().filter((path) => !proseOf(path).includes(VERSION_STATEMENT))).toEqual([]);
  });

  it("USER-1 the page of the Rust version does not present the Bun version as a peer", () => {
    expect(proseOf("rust/README.md")).not.toContain("Both versions");
  });

  it("USER-2 the pages give --depth and --limit the ranges of the parsers", () => {
    const readme = proseOf("README.md");
    expect(readme).toContain("`diff`, `verify`, and the exports need 1 or more; the other commands accept 0 or more.");
    expect(readme).toContain("`search` prints at most 20, also with `0`. `explore` prints at most 20, and none with `0`.");
    expect(proseOf("rust/README.md")).toContain("`--depth` takes 1 or more in `diff`, `verify`, and the exports.");
  });

  it("USER-2 the pages give the update limits the ranges of the parser", () => {
    const updates = proseOf("docs/updates.md");
    expect(updates).toContain("`REPO_GRAPH_UPDATE_MAX_FILES` takes a positive whole number.");
    expect(updates).toContain("`REPO_GRAPH_MAX_RELATIONSHIP_OWNERS` takes a whole number of 0 or more.");
    expect(proseOf("README.md")).toContain("Most files one update may touch, 1 or more.");
  });
});
