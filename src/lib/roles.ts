/** How roles read in the UI. Requester is everyone's base role and isn't shown alongside others. */
export const ROLE_LABELS: Record<string, string> = {
  AGENT: "Agent",
  APPROVER: "Approver",
  KNOWLEDGE_MANAGER: "Knowledge Manager",
  ADMIN: "Admin",
  REQUESTER: "Requester",
};

export function labelRoles(roles: readonly string[]): string[] {
  const labels = roles.filter((r) => r !== "REQUESTER").map((r) => ROLE_LABELS[r] ?? r);
  return labels.length ? labels : ["Requester"];
}
