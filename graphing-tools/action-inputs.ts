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

function globToRegexSource(pattern: string): string {
  let source = "";
  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index];
    if (character === "*" && pattern[index + 1] === "*") {
      index++;
      if (pattern[index + 1] === "/") {
        source += "(?:.*/)?";
        index++;
      } else {
        source += ".*";
      }
    } else if (character === "*") {
      source += "[^/]*";
    } else if (character === "?") {
      source += "[^/]";
    } else {
      source += character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return source;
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
  return globs.some((glob) => {
    const normalizedGlob = normalizePath(glob);
    return new RegExp(`^${globToRegexSource(normalizedGlob)}$`).test(normalizedPath);
  });
}
