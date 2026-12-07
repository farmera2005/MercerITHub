import { describe, expect, it } from "vitest";
import { helpText, messageText, parseCommand } from "./commands";

describe("parseCommand", () => {
  it("reads the three commands, with or without a slash", () => {
    expect(parseCommand("/new printer is jammed")).toEqual({ kind: "new", text: "printer is jammed" });
    expect(parseCommand("new")).toEqual({ kind: "new", text: "" });
    expect(parseCommand("status INC-000123")).toEqual({ kind: "status", key: "INC-000123" });
    expect(parseCommand("/status inc-123")).toEqual({ kind: "status", key: "inc-123" });
    expect(parseCommand("Status: INC-000123")).toEqual({ kind: "status", key: "INC-000123" });
    expect(parseCommand("mytickets")).toEqual({ kind: "mytickets" });
    expect(parseCommand("/mytickets")).toEqual({ kind: "mytickets" });
    expect(parseCommand("my tickets")).toEqual({ kind: "mytickets" });
  });

  it("status on its own lists their tickets", () => {
    expect(parseCommand("status")).toEqual({ kind: "mytickets" });
  });

  it("a ticket key on its own is its status", () => {
    expect(parseCommand("INC-000123")).toEqual({ kind: "status", key: "INC-000123" });
    expect(parseCommand("REQ-42")).toEqual({ kind: "status", key: "REQ-42" });
  });

  it("anything else is a new ticket, whole (new starter isn't the new command)", () => {
    expect(parseCommand("New starter needs a laptop")).toEqual({ kind: "new", text: "New starter needs a laptop" });
    expect(parseCommand("help me, Outlook keeps crashing")).toEqual({
      kind: "new",
      text: "help me, Outlook keeps crashing",
    });
    expect(parseCommand("statusbar in Excel is gone")).toEqual({ kind: "new", text: "statusbar in Excel is gone" });
  });

  it("greetings, thanks and help get a short answer", () => {
    expect(parseCommand("Hi!")).toEqual({ kind: "hello" });
    expect(parseCommand("good morning")).toEqual({ kind: "hello" });
    expect(parseCommand("thanks")).toEqual({ kind: "thanks" });
    expect(parseCommand("Thank you!")).toEqual({ kind: "thanks" });
    expect(parseCommand("help")).toEqual({ kind: "help" });
    expect(parseCommand("/help")).toEqual({ kind: "help" });
    expect(parseCommand("?")).toEqual({ kind: "help" });
  });
});

describe("messageText", () => {
  it("turns Teams' HTML into text", () => {
    expect(messageText("<p>Printer&nbsp;jammed</p><p>Room 2 &amp; 3</p>")).toBe("Printer jammed\nRoom 2 & 3");
    expect(messageText("line one<br>line two")).toBe("line one\nline two");
  });
  it("leaves plain text alone", () => {
    expect(messageText("  a < b and c > d  ")).toBe("a < b and c > d");
    expect(messageText(undefined)).toBe("");
  });
});

describe("helpText", () => {
  it("greets by first name and lists the commands", () => {
    const t = helpText("Riley Requester");
    expect(t.startsWith("Hi Riley.")).toBe(true);
    expect(t).toContain("status INC-000123");
    expect(t).toContain("mytickets");
  });
});
