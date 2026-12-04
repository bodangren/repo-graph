const MEMORY_LIMIT_ENV = "REPO_GRAPH_MAX_RSS_MB";
const DEFAULT_MEMORY_LIMIT_MIB = 4096;
const MEBIBYTE_BYTES = 1024 * 1024;

/** Options for a deterministic RSS budget check. */
export interface MemoryBudgetOptions {
  limitBytes?: number | null;
  readRss?: number | (() => number);
}

/** Error raised when a memory budget check exceeds its configured limit. */
export class MemoryBudgetError extends Error {
  readonly code = "memory-budget";

  constructor(
    readonly stage: string,
    readonly rssMiB: number,
    readonly limitMiB: number,
  ) {
    super(
      `memory budget exceeded at ${stage}: RSS ${rssMiB} MiB > limit ${limitMiB} MiB (${MEMORY_LIMIT_ENV}); rerun with a higher limit or narrow the scope`,
    );
    this.name = "MemoryBudgetError";
  }
}

/**
 * Parse the RSS limit in MiB.
 *
 * @param raw Raw environment value, or `undefined` when unset.
 * @returns The limit in MiB, or `null` when the guard is disabled.
 * @throws Usage error when the value is not a positive integer or disable value.
 */
export function parseMemoryLimit(raw?: string): number | null {
  if (raw === undefined || raw === "") return DEFAULT_MEMORY_LIMIT_MIB;
  const value = raw.trim();
  if (value === "0" || value.toLowerCase() === "off") return null;
  if (!/^[0-9]+$/.test(value)) {
    throw new Error(`Usage: ${MEMORY_LIMIT_ENV} must be a positive integer, 0, or off`);
  }
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error(`Usage: ${MEMORY_LIMIT_ENV} must be a positive integer, 0, or off`);
  }
  return limit;
}

/**
 * Stop work when the current RSS reaches the configured limit.
 *
 * @param stage Stage name included in the error.
 * @param options Optional limit and RSS reader for deterministic checks.
 * @returns Nothing when the process remains within its budget.
 * @throws MemoryBudgetError when RSS reaches or exceeds the limit.
 */
export function checkMemoryBudget(
  stage: string,
  options: MemoryBudgetOptions = {},
): void {
  const limitBytes = options.limitBytes === undefined
    ? memoryLimitBytes()
    : options.limitBytes;
  if (limitBytes === null) return;
  const rssBytes = typeof options.readRss === "function"
    ? options.readRss()
    : typeof options.readRss === "number"
      ? options.readRss
      : process.memoryUsage().rss;
  if (rssBytes < limitBytes) return;
  const limitMiB = Math.floor(limitBytes / MEBIBYTE_BYTES);
  const rssMiB = Math.ceil(rssBytes / MEBIBYTE_BYTES);
  throw new MemoryBudgetError(stage, rssMiB, limitMiB);
}

/**
 * Read the effective process limit as bytes.
 *
 * @returns The configured RSS limit, or `null` when disabled.
 */
export function memoryLimitBytes(): number | null {
  const limitMiB = parseMemoryLimit(process.env[MEMORY_LIMIT_ENV]);
  return limitMiB === null ? null : limitMiB * MEBIBYTE_BYTES;
}
