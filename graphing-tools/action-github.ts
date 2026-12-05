/** One pull-request comment as the upsert logic reads it. */
export interface GhComment {
  id: number;
  body: string;
}

/** The slice of the GitHub API that the comment upsert uses. */
export interface GitHubClient {
  listComments(opts: { per_page: number; page: number }): Promise<GhComment[]>;
  createComment(body: string): Promise<GhComment>;
  updateComment(id: number, body: string): Promise<GhComment>;
}

/** Marker prefix that identifies the bot comment on a pull request. */
export const MARKER = "<!-- repo-graph-impact -->";

const COMMENTS_PER_PAGE = 100;
const MAX_PAGES = 10;

/**
 * Create the report comment, or update the first existing marker comment.
 *
 * Pages are read with `per_page: 100` from page 1. The walk follows the next
 * page while a page holds exactly 100 comments, and it stops after 10 pages.
 * A comment matches when its trimmed body starts with the marker.
 *
 * @param client Injected GitHub client.
 * @param marker Marker prefix that identifies the report comment.
 * @param body New comment body.
 * @returns Whether the comment was created or updated.
 */
export async function upsertComment(
  client: GitHubClient,
  marker: string,
  body: string
): Promise<"created" | "updated"> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const comments = await client.listComments({ per_page: COMMENTS_PER_PAGE, page });
    const match = comments.find((comment) => comment.body.trim().startsWith(marker));
    if (match) {
      await client.updateComment(match.id, body);
      return "updated";
    }
    if (comments.length < COMMENTS_PER_PAGE) break;
  }
  await client.createComment(body);
  return "created";
}
