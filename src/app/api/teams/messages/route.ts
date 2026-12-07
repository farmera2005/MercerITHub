import { handleTeamsRequest } from "@/features/integrations/teams/inbound";

/** The Teams bot's messaging endpoint (PLAN.md §13.1 B); see handleTeamsRequest. */
export async function POST(req: Request): Promise<Response> {
  return handleTeamsRequest(req);
}
