import { describe, expect, it } from "vitest";
import { DEFAULT_RISK_QUESTIONNAIRE } from "@/server/settings";
import {
  approvalsNeeded,
  fromLocalInput,
  missingForApproval,
  pickedFrom,
  scoreRisk,
  toLocalInput,
} from "./change-rules";

describe("risk", () => {
  const q = DEFAULT_RISK_QUESTIONNAIRE;

  it("is scored once every question is answered", () => {
    const partial = scoreRisk(q, { reach: 1 });
    expect(partial).toMatchObject({ score: null, level: null, missing: q.questions.length - 1 });
    const low = scoreRisk(q, Object.fromEntries(q.questions.map((x) => [x.id, 0])));
    expect(low).toMatchObject({ score: 0, level: "LOW", missing: 0 });
    const high = scoreRisk(q, Object.fromEntries(q.questions.map((x) => [x.id, x.answers.length - 1])));
    expect(high.level).toBe("HIGH");
    expect(high.answers[0]).toMatchObject({ id: "reach", question: q.questions[0]!.text, index: 3 });
  });

  it("thresholds: Medium from mediumFrom, High from highFrom", () => {
    const one = {
      questions: [{ id: "a", text: "Q?", answers: [0, 5, 6, 12].map((points) => ({ label: `${points}`, points })) }],
      mediumFrom: 6,
      highFrom: 12,
    };
    expect([0, 1, 2, 3].map((i) => scoreRisk(one, { a: i }).level)).toEqual(["LOW", "LOW", "MEDIUM", "HIGH"]);
  });

  it("an answer out of range counts as unanswered; saved answers come back for the form", () => {
    expect(scoreRisk(q, { reach: 9 }).answers).toHaveLength(0);
    const r = scoreRisk(q, { reach: 2, service: 1 });
    expect(pickedFrom(r.answers)).toEqual({ reach: 2, service: 1 });
    expect(pickedFrom(null)).toEqual({});
  });
});

describe("approvals", () => {
  it("one from the group; two for a High-risk Normal change; one for any Emergency; none for Standard", () => {
    expect(approvalsNeeded("NORMAL", "LOW")).toBe(1);
    expect(approvalsNeeded("NORMAL", "MEDIUM")).toBe(1);
    expect(approvalsNeeded("NORMAL", "HIGH")).toBe(2);
    expect(approvalsNeeded("EMERGENCY", "HIGH")).toBe(1);
    expect(approvalsNeeded("STANDARD", "LOW")).toBe(0);
  });

  it("a change needs its reason, plans, window and risk before approval", () => {
    const ready = {
      changeType: "NORMAL" as const,
      reason: "Why",
      implementationPlan: "How",
      backoutPlan: "Undo",
      plannedStart: new Date(),
      plannedEnd: new Date(),
      riskLevel: "LOW" as const,
    };
    expect(missingForApproval(ready)).toEqual([]);
    expect(missingForApproval({ ...ready, plannedEnd: null, riskLevel: null })).toEqual([
      "the window",
      "every risk question answered",
    ]);
    expect(missingForApproval({ ...ready, changeType: "STANDARD", riskLevel: null })).toEqual([]);
  });
});

describe("local times", () => {
  it("datetime-local values are read and written in the business time zone", () => {
    const tz = "America/New_York";
    const winter = fromLocalInput("2027-01-14T22:00", tz);
    expect(winter.toISOString()).toBe("2027-01-15T03:00:00.000Z");
    expect(toLocalInput(winter, tz)).toBe("2027-01-14T22:00");
    const summer = fromLocalInput("2027-07-14T22:00", tz);
    expect(summer.toISOString()).toBe("2027-07-15T02:00:00.000Z");
    expect(toLocalInput(null, tz)).toBe("");
  });
});
