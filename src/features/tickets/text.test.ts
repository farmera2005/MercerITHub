import { describe, expect, it } from "vitest";
import { htmlToText, preview } from "./text";

describe("htmlToText", () => {
  it("keeps paragraphs, line breaks and list items", () => {
    expect(
      htmlToText(
        "<p>Hi,</p><p>The printer on <b>floor 2</b><br>shows E-04.</p><ul><li>Restarted</li><li>Still broken</li></ul>",
      ),
    ).toBe("Hi,\n\nThe printer on floor 2\nshows E-04.\n\n- Restarted\n- Still broken");
  });

  it("keeps code as written and shows image alt text", () => {
    expect(htmlToText('<pre><code>ping  &lt;hostname&gt;</code></pre><p><img alt="screenshot" src="/x"></p>')).toBe(
      "ping  <hostname>\n\n[screenshot]",
    );
  });

  it("is empty for empty input", () => {
    expect(htmlToText("")).toBe("");
    expect(htmlToText("<p></p>")).toBe("");
  });
});

describe("preview", () => {
  it("cuts long text at a word", () => {
    expect(preview("short")).toBe("short");
    expect(preview("one two three four five six seven", 14)).toBe("one two three…");
  });
});
