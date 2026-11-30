"use client";

import { useEffect, useRef } from "react";

const ANCHORABLE =
  "h1[id],h2[id],h3[id],h4[id],p[id],li[id],pre[id],table[id],blockquote[id],div[data-callout][id],details[id]";

/**
 * Renders sanitized page HTML (rendered and sanitized on the server), then enhances it:
 * copy-link buttons on headings/paragraphs, highlight of the #anchor target, Mermaid diagrams.
 */
export function DocContent({ html, testId = "page-content" }: { html: string; testId?: string }) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;

    // Copy-link buttons
    for (const el of root.querySelectorAll<HTMLElement>(ANCHORABLE)) {
      if (el.querySelector(":scope > .doc-copy-link") || el.closest("[data-include]")) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "doc-copy-link no-print";
      btn.setAttribute("aria-label", "Copy link to this paragraph");
      btn.title = "Copy link";
      btn.textContent = "#";
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        const url = `${location.origin}${location.pathname}#${el.id}`;
        try {
          await navigator.clipboard.writeText(url);
          btn.textContent = "✓";
        } catch {
          btn.textContent = "!";
        }
        history.replaceState(null, "", `#${el.id}`);
        setTimeout(() => (btn.textContent = "#"), 1500);
      });
      el.classList.add("doc-anchorable");
      el.prepend(btn);
    }

    // Highlight the linked block
    const highlight = () => {
      const id = decodeURIComponent(location.hash.slice(1));
      if (!id) return;
      const target = root.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`);
      if (!target) return;
      target.scrollIntoView({ block: "start" });
      target.classList.add("doc-anchor-highlight");
      setTimeout(() => target.classList.remove("doc-anchor-highlight"), 2500);
    };
    highlight();
    window.addEventListener("hashchange", highlight);

    // Mermaid diagrams (loaded only when the page has one)
    const diagrams = [...root.querySelectorAll<HTMLElement>("div[data-mermaid]")];
    if (diagrams.length) {
      void import("mermaid").then(async ({ default: mermaid }) => {
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral" });
        for (const [i, d] of diagrams.entries()) {
          const source = d.textContent ?? "";
          try {
            const { svg } = await mermaid.render(`mmd-${Date.now()}-${i}`, source);
            d.innerHTML = svg;
          } catch {
            d.classList.add("doc-mermaid-error");
          }
        }
      });
    }
    return () => window.removeEventListener("hashchange", highlight);
  }, [html]);

  return <article ref={ref} className="doc-content" data-testid={testId} dangerouslySetInnerHTML={{ __html: html }} />;
}
