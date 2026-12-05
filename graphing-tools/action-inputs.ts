/** Parsed inputs used by the GitHub Action. */
export interface ActionInputs {
  baseRef: string;
  workingDirectory: string;
  githubToken: string;
  commentOnPr: boolean;
  failOnImpact: boolean;
  criticalPaths: string[];
}

const INPUT_KEYS = {
  baseRef: "INPUT_BASE-REF",
  workingDirectory: "INPUT_WORKING-DIRECTORY",
  githubToken: "INPUT_GITHUB-TOKEN",
  commentOnPr: "INPUT_COMMENT-ON-PR",
  failOnImpact: "INPUT_FAIL-ON-IMPACT",
  criticalPaths: "INPUT_CRITICAL-PATHS",
} as const;

function parseBoolean(value: string | undefined, fallback: boolean, name: string): boolean {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return fallback;
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new Error(`Usage: ${name} must be true or false.`);
}

type GlobToken = { kind: "literal"; value: string } | { kind: "star" | "globstar" | "globstar-directory" | "question" };

function tokenizeGlob(pattern: string): GlobToken[] {
  const tokens: GlobToken[] = [];
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index];
    if (character === "*" && pattern[index + 1] === "*") {
      if (pattern[index + 2] === "/") {
        tokens.push({ kind: "globstar-directory" });
        index += 2;
      } else {
        tokens.push({ kind: "globstar" });
        index++;
      }
    } else if (character === "*") {
      tokens.push({ kind: "star" });
    } else if (character === "?") {
      tokens.push({ kind: "question" });
    } else {
      tokens.push({ kind: "literal", value: character });
    }
  }
  return tokens;
}

function matchesGlob(path: string, pattern: string): boolean {
  const tokens = tokenizeGlob(pattern);
  let previous = new Uint8Array(path.length + 1);
  previous[0] = 1;

  for (const token of tokens) {
    const current = new Uint8Array(path.length + 1);
    if (token.kind === "star" || token.kind === "globstar" || token.kind === "globstar-directory") {
      current[0] = previous[0];
    }
    let globstarDirectoryReachable = previous[0] === 1;
    for (let index = 1; index <= path.length; index++) {
      const character = path[index - 1];
      if (token.kind === "literal") {
        current[index] = previous[index - 1] && character === token.value ? 1 : 0;
      } else if (token.kind === "question") {
        current[index] = previous[index - 1] && character !== "/" ? 1 : 0;
      } else if (token.kind === "star") {
        current[index] =
          previous[index] || (character !== "/" && current[index - 1]) ? 1 : 0;
      } else if (token.kind === "globstar") {
        current[index] = previous[index] || current[index - 1] ? 1 : 0;
      } else {
        current[index] =
          previous[index] || (character === "/" && globstarDirectoryReachable) ? 1 : 0;
        globstarDirectoryReachable ||= previous[index] === 1;
      }
    }
    previous = current;
  }
  return previous[path.length] === 1;
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * Read and validate action inputs from the supplied environment.
 *
 * @param env Environment values supplied by the action runner.
 * @returns The normalized action inputs.
 */
export function parseActionInputs(env: Record<string, string | undefined>): ActionInputs {
  const baseRef = env[INPUT_KEYS.baseRef] || env.GITHUB_BASE_REF || "";
  const paths = (env[INPUT_KEYS.criticalPaths] ?? "")
    .split(/[,\n]/)
    .map((path) => path.trim())
    .filter(Boolean);

  return {
    baseRef,
    workingDirectory: env[INPUT_KEYS.workingDirectory] || ".",
    githubToken: env[INPUT_KEYS.githubToken] || "",
    commentOnPr: parseBoolean(env[INPUT_KEYS.commentOnPr], true, "comment-on-pr"),
    failOnImpact: parseBoolean(env[INPUT_KEYS.failOnImpact], false, "fail-on-impact"),
    criticalPaths: paths,
  };
}

/**
 * Check whether a project-relative path matches one of the critical-path globs.
 *
 * @param path Changed path to check.
 * @param globs Project-relative glob patterns.
 * @returns Whether a pattern matches the whole normalized path.
 */
export function matchesCriticalPath(path: string, globs: string[]): boolean {
  const normalizedPath = normalizePath(path);
  return globs.some((glob) => matchesGlob(normalizedPath, normalizePath(glob)));
}
