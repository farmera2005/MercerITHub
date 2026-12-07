import { describe, expect, it } from "vitest";
import { DEFAULT_RISK_QUESTIONNAIRE, riskQuestionnaire, settingDefinitions } from "./settings";

describe("Phase 4 settings", () => {
  it("every default parses with its own schema", () => {
    for (const [key, def] of Object.entries(settingDefinitions))
      expect(def.schema.safeParse(def.default).success, key).toBe(true);
  });

  it("start with Teams off and nothing chosen", () => {
    expect(settingDefinitions["teams.enabled"].default).toBe(false);
    expect(settingDefinitions["teams.botAppId"].default).toBe("");
    expect(settingDefinitions["changes.approvalGroupId"].default).toBe("");
    expect(settingDefinitions["problems.knownErrorBookId"].default).toBe("");
  });

  it("the risk questionnaire starts with five questions, scored up to High", () => {
    const q = DEFAULT_RISK_QUESTIONNAIRE;
    expect(q.questions).toHaveLength(5);
    const max = q.questions.reduce((sum, x) => sum + Math.max(...x.answers.map((a) => a.points)), 0);
    expect(q.mediumFrom).toBeLessThan(q.highFrom);
    expect(max).toBeGreaterThanOrEqual(q.highFrom);
  });

  it("refuses a questionnaire whose High starts below Medium, or with two questions of the same ID", () => {
    const bad = riskQuestionnaire.safeParse({ ...DEFAULT_RISK_QUESTIONNAIRE, mediumFrom: 12, highFrom: 6 });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.message).toBe("High must start above Medium.");
    const twice = riskQuestionnaire.safeParse({
      ...DEFAULT_RISK_QUESTIONNAIRE,
      questions: [DEFAULT_RISK_QUESTIONNAIRE.questions[0], DEFAULT_RISK_QUESTIONNAIRE.questions[0]],
    });
    expect(twice.error?.issues[0]?.message).toBe("Two questions have the same ID.");
    const oneAnswer = riskQuestionnaire.safeParse({
      ...DEFAULT_RISK_QUESTIONNAIRE,
      questions: [{ id: "x", text: "Is it risky?", answers: [{ label: "Yes", points: 1 }] }],
    });
    expect(oneAnswer.error?.issues[0]?.message).toBe("Give each question at least two answers.");
  });
});
