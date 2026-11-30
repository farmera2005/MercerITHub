import { describe, expect, it } from "vitest";
import { sanitizeHtml } from "./sanitize";

describe("sanitizeHtml", () => {
  it("removes scripts, handlers, styles and dangerous URLs", () => {
    const dirty = `<p id="a" onclick="x()" style="color:red">Hi<script>alert(1)</script></p>
      <a href="javascript:alert(1)">bad</a><img src="https://evil.example/pixel.gif" onerror="x()">
      <iframe src="https://evil.example"></iframe>`;
    const clean = sanitizeHtml(dirty);
    expect(clean).not.toMatch(/script|onclick|onerror|style=|javascript:|iframe|evil\.example/);
    expect(clean).toContain('<p id="a">Hi</p>');
  });

  it("keeps our content: ids, code languages, callouts, task checkboxes, own images, safe links", () => {
    const html = `<h2 id="h1">T</h2><pre><code class="language-bash evil">ls</code></pre>
      <div class="callout callout-warning" data-callout="warning"><p>x</p></div>
      <ul data-type="taskList"><li data-checked="true"><label><input type="checkbox" checked></label><p>done</p></li></ul>
      <img src="/api/files/abc" alt="diagram"><a href="https://example.com">ext</a><a href="/books/x/page/y#p1">int</a>`;
    const clean = sanitizeHtml(html);
    expect(clean).toContain('<h2 id="h1">');
    expect(clean).toContain('class="language-bash"');
    expect(clean).toContain('data-callout="warning"');
    const input = /<input[^>]*>/.exec(clean)?.[0] ?? "";
    expect(input).toContain('type="checkbox"');
    expect(input).toContain("disabled");
    expect(clean).toContain('src="/api/files/abc"');
    expect(clean).toContain('rel="noopener noreferrer"');
    expect(clean).toContain('href="/books/x/page/y#p1"');
  });
});
