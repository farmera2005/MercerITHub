import { describe, expect, it } from "vitest";
import { formSchema, isShown, type FieldDef } from "./forms";

const fields: FieldDef[] = [
  { key: "employeeName", label: "Name", type: "TEXT", required: true },
  { key: "manager", label: "Manager", type: "USER", required: true },
  { key: "startDate", label: "Start date", type: "DATE", required: true },
  { key: "item", label: "Item", type: "SELECT", options: ["Laptop", "Monitor"], required: true },
  { key: "model", label: "Model", type: "TEXT", required: true, showIf: { field: "item", equals: "Laptop" } },
  { key: "extras", label: "Extras", type: "MULTI_SELECT", options: ["Dock", "Mouse"] },
  { key: "needsAgVantage", label: "AgVantage", type: "CHECKBOX" },
];
const MANAGER = "0193c5a1-0000-7000-8000-000000000001";

describe("catalog forms", () => {
  it("accepts a complete submission and normalises it", () => {
    const r = formSchema(fields).safeParse({
      employeeName: "  Jo Smith ",
      manager: MANAGER,
      startDate: "2027-01-04",
      item: "Laptop",
      model: "Latitude 5450",
      extras: ["Dock", "Dock"],
      unknownField: "dropped",
    });
    expect(r.success).toBe(true);
    expect(r.data).toEqual({
      employeeName: "Jo Smith",
      manager: MANAGER,
      startDate: "2027-01-04",
      item: "Laptop",
      model: "Latitude 5450",
      extras: ["Dock"],
      needsAgVantage: false,
    });
  });

  it("names every missing or wrong field", () => {
    const r = formSchema(fields).safeParse({ item: "Tablet", manager: "not-an-id", startDate: "04/01/2027" });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.message).sort()).toEqual([
      "Item: pick one of the options.",
      "Manager: pick a person.",
      "Name: required.",
      "Start date: pick a date.",
    ]);
  });

  it("skips fields hidden by show-if, even required ones", () => {
    expect(isShown(fields[4]!, { item: "Monitor" })).toBe(false);
    const r = formSchema(fields).safeParse({
      employeeName: "Jo",
      manager: MANAGER,
      startDate: "2027-01-04",
      item: "Monitor",
      model: "ignored",
    });
    expect(r.success).toBe(true);
    expect(r.data).not.toHaveProperty("model");
  });
});
