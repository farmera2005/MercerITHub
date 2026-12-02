import { describe, expect, it } from "vitest";
import { csvRow, parseCsv } from "./csv";

describe("parseCsv", () => {
  it("reads quoted cells with commas, quotes and line breaks", () => {
    expect(parseCsv('title,notes\r\n"Printer, jammed","said ""help""\nthen left"\n\nplain,x')).toEqual([
      ["title", "notes"],
      ["Printer, jammed", 'said "help"\nthen left'],
      ["plain", "x"],
    ]);
  });

  it("reads tab-separated text pasted from a spreadsheet", () => {
    expect(parseCsv("a\tb\nc\td")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("round-trips what csvRow writes", () => {
    const cells = ["one", 'two "quoted"', "three,\nlines"];
    expect(parseCsv(csvRow(cells))).toEqual([cells]);
  });
});
