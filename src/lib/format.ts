const TZ = process.env.NEXT_PUBLIC_BUSINESS_TIMEZONE ?? "America/New_York";

/** "Nov 30, 2026, 2:05 PM" in the business time zone. */
export function formatDateTime(value: Date | string | null | undefined): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: TZ }).format(
    new Date(value),
  );
}

export function formatDate(value: Date | string | null | undefined): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: TZ }).format(new Date(value));
}

export const ROLE_NAMES: Record<string, string> = {
  REQUESTER: "Requester",
  AGENT: "Agent",
  APPROVER: "Approver",
  KNOWLEDGE_MANAGER: "Knowledge Manager",
  ADMIN: "Admin",
};
