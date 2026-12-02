import { execFileSync } from "child_process";

/** Run git with an argument vector, returning undefined when git fails. */
export function runGit(args: string[], cwd: string): string | undefined {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
}

/**
 * Resolve a user-supplied git ref to one commit sha. The ref must be one
 * revision: ranges, a leading dash, and anything that is not a commit give an
 * error. The caller uses the sha for every later git read, so all reads see
 * the same revision.
 *
 * @param ref The user-supplied git ref.
 * @param cwd The git working directory.
 * @returns The resolved commit sha, or an error message.
 */
export function resolveGitRef(ref: string, cwd: string): { sha: string } | { error: string } {
  if (ref === "" || ref.startsWith("-") || ref.includes("..") || /\s/.test(ref)) {
    return { error: `The git ref is not valid: ${ref}. Use one revision, not a range.` };
  }
  const out = runGit(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], cwd);
  const sha = out?.trim() ?? "";
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return { error: `The git ref does not name a commit: ${ref}.` };
  return { sha };
}
