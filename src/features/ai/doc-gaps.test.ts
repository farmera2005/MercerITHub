import { describe, expect, it } from "vitest";

// groupQuestions is pure; the module's server-only import is stubbed by the unit project.
import { groupQuestions } from "./doc-gaps";

describe("groupQuestions", () => {
  it("groups questions that share most of their words, and keeps different ones apart", () => {
    const groups = groupQuestions([
      { question: "How do I reset the scale indicator at Celina?" },
      { question: "reset scale indicator celina" },
      { question: "Who orders toner for the office printers?" },
      { question: "How to reset the Celina scale indicator" },
    ]);
    expect(groups.map((g) => g.length)).toEqual([3, 1]);
  });
});
