/** Shared by seed-perf.ts and bench-search.ts. */
export const PERF_GROUP = "Perf Plant Ops";

/** <DATABASE_URL db>_perf, or PERF_DATABASE_URL. */
export function perfDatabaseUrl(): string {
  if (process.env.PERF_DATABASE_URL) return process.env.PERF_DATABASE_URL;
  const url = new URL(process.env.DATABASE_URL ?? "postgresql://ithub:ithub@localhost:5432/ithub");
  url.pathname = `${url.pathname.replace(/_perf$/, "")}_perf`;
  return url.toString();
}
