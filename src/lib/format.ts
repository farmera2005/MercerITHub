/** The time zone IT Hub shows times in (and reads change windows in). */
export const BUSINESS_TZ = process.env.NEXT_PUBLIC_BUSINESS_TIMEZONE ?? "America/New_York";
const TZ = BUSINESS_TZ;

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

/** "1.4 MB" */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** For DATE columns (stored as UTC midnight): "Jan 15, 2026" without a time-zone shift. */
export function formatDay(value: Date | string | null | undefined): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(value));
}

/** Today's date (yyyy-mm-dd) in the business time zone, for comparing with DATE columns. */
export function businessToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    now,
  );
}

/** A DATE column value as yyyy-mm-dd. */
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
