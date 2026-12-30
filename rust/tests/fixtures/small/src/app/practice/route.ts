import { teamSchema } from "../../schema";

export const mode = "practice";

export async function POST(request: Request) {
  return Response.json(teamSchema.parse(await request.json()));
}
