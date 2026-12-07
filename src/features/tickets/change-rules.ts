import type { ChangeType, RiskLevel } from "@/generated/prisma/enums";
import { localParts, zonedInstant } from "./sla/business-time";

/**
 * Changes (PLAN.md §13.1 H): the rules that need no database, shared by the change service, the
 * change form and the calendar. Pure, so they're unit tested and safe in client components.
 */

export const CHANGE_TYPE_LABELS: Record<ChangeType, string> = {
  STANDARD: "Standard",
  NORMAL: "Normal",
  EMERGENCY: "Emergency",
};

export const CHANGE_TYPE_HELP: Record<ChangeType, string> = {
  STANDARD: "Pre-approved, from a template: no approval, straight to Scheduled.",
  NORMAL: "Approved by the change approval group (two of them for High risk).",
  EMERGENCY: "Can't wait: one approval is enough, and a review after it's done is required.",
};

export const RISK_LABELS: Record<RiskLevel, string> = { LOW: "Low", MEDIUM: "Medium", HIGH: "High" };

/** The questionnaire as Admin → Changes saves it (`changes.riskQuestions`). */
export interface RiskQuestions {
  questions: Array<{ id: string; text: string; answers: Array<{ label: string; points: number }> }>;
  mediumFrom: number;
  highFrom: number;
}

/** One answered question, as kept on the change (the words as they were when it was answered). */
export interface RiskAnswer {
  id: string;
  question: string;
  answer: string;
  /** The answer's position, to show it picked again in the form. */
  index: number;
  points: number;
}

export interface RiskResult {
  answers: RiskAnswer[];
  /** Null until every question is answered. */
  score: number | null;
  level: RiskLevel | null;
  missing: number;
}

/** Scores the answers (question ID → answer position): Low, Medium or High once all are answered. */
export function scoreRisk(q: RiskQuestions, picked: Record<string, number>): RiskResult {
  const answers: RiskAnswer[] = [];
  for (const question of q.questions) {
    const index = picked[question.id];
    const a = index === undefined ? undefined : question.answers[index];
    if (a) answers.push({ id: question.id, question: question.text, answer: a.label, index: index!, points: a.points });
  }
  const missing = q.questions.length - answers.length;
  if (missing) return { answers, score: null, level: null, missing };
  const score = answers.reduce((sum, a) => sum + a.points, 0);
  return { answers, score, level: riskLevelOf(score, q), missing: 0 };
}

export function riskLevelOf(score: number, q: Pick<RiskQuestions, "mediumFrom" | "highFrom">): RiskLevel {
  return score >= q.highFrom ? "HIGH" : score >= q.mediumFrom ? "MEDIUM" : "LOW";
}

/** The saved answers back as question ID → answer position, for the form. */
export function pickedFrom(saved: unknown): Record<string, number> {
  if (!Array.isArray(saved)) return {};
  const out: Record<string, number> = {};
  for (const a of saved as Partial<RiskAnswer>[]) {
    if (typeof a?.id === "string" && typeof a.index === "number") out[a.id] = a.index;
  }
  return out;
}

/**
 * How many approvals a change needs (proposal H): one from the group, two different people for a
 * High-risk Normal change. An Emergency change needs one, whatever its risk.
 */
export function approvalsNeeded(changeType: ChangeType, risk: RiskLevel | null): number {
  if (changeType === "STANDARD") return 0;
  return changeType === "NORMAL" && risk === "HIGH" ? 2 : 1;
}

export interface ChangeReadiness {
  changeType: ChangeType;
  reason: string | null;
  implementationPlan: string | null;
  backoutPlan: string | null;
  plannedStart: Date | null;
  plannedEnd: Date | null;
  riskLevel: RiskLevel | null;
}

/**
 * What a change still needs before it goes for approval (Normal, Emergency) or onto the
 * calendar (Standard). Empty when it's ready.
 */
export function missingForApproval(c: ChangeReadiness): string[] {
  const missing: string[] = [];
  if (!c.reason?.trim()) missing.push("the reason");
  if (!c.implementationPlan?.trim()) missing.push("the implementation plan");
  if (!c.backoutPlan?.trim()) missing.push("the backout plan");
  if (!c.plannedStart || !c.plannedEnd) missing.push("the window");
  if (c.changeType !== "STANDARD" && !c.riskLevel) missing.push("every risk question answered");
  return missing;
}

/** "the reason, the window and the backout plan" */
export function listWords(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** Whether two time spans overlap (touching ends don't). */
export const overlaps = (a: { start: Date; end: Date }, b: { start: Date; end: Date }) =>
  a.start < b.end && b.start < a.end;

/** "2027-01-14T22:00" (a datetime-local input, read in the business time zone) → the instant. */
export function fromLocalInput(local: string, tz: string): Date {
  const [date, time] = local.split("T") as [string, string];
  const [h, m] = time.split(":").map(Number) as [number, number];
  return zonedInstant(date, h * 60 + m, tz);
}

/** The instant → "2027-01-14T22:00" in the business time zone, for a datetime-local input. */
export function toLocalInput(d: Date | null | undefined, tz: string): string {
  if (!d) return "";
  const { date, minute } = localParts(d, tz);
  const whole = Math.floor(minute);
  return `${date}T${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}
