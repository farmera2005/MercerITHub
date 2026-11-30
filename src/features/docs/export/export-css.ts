/**
 * Stylesheet embedded in HTML and PDF exports. Standalone (no Tailwind), and designed to print:
 * callouts carry a text label and a border, code is dark-on-light with a border, and each page
 * of a chapter or book export starts on a new sheet.
 */
export const EXPORT_CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
html { font-size: 15px; }
body {
  margin: 0 auto; max-width: 820px; padding: 32px 24px 64px;
  font-family: "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif;
  line-height: 1.65; color: #1a1a1a; background: #fff;
}
a { color: #1d5c3a; }
.export-meta { color: #666; font-size: 12px; margin: 0 0 8px; }
.export-cover { border-bottom: 2px solid #1a1a1a; margin-bottom: 24px; padding-bottom: 16px; }
.export-cover h1 { font-size: 30px; margin: 0; line-height: 1.2; }
.export-cover p.description { color: #444; margin: 8px 0 0; }
.export-toc { margin: 16px 0 0; padding-left: 20px; }
.export-toc li { margin: 2px 0; }
.export-toc .chapter { font-weight: 600; margin-top: 8px; list-style: none; margin-left: -20px; }
.export-note { color: #666; font-size: 12px; font-style: italic; }
.chapter-title { font-size: 24px; margin: 40px 0 4px; padding-bottom: 4px; border-bottom: 2px solid #1a1a1a; }
article.export-page { margin-top: 32px; }
article.export-page + article.export-page { border-top: 1px solid #ccc; padding-top: 24px; }
h1.page-title { font-size: 26px; line-height: 1.25; margin: 0 0 4px; }
.page-meta { color: #666; font-size: 12px; margin: 0 0 16px; }
.sensitive { border: 2px solid #1a1a1a; padding: 6px 10px; font-size: 12px; font-weight: 600; margin: 0 0 16px; }
.sensitive::before { content: "SENSITIVE \\2014  "; }

.doc-content > * + * { margin-top: 14px; }
.doc-content h1 { font-size: 22px; margin-top: 28px; }
.doc-content h2 { font-size: 19px; margin-top: 28px; padding-bottom: 3px; border-bottom: 1px solid #ccc; }
.doc-content h3 { font-size: 16px; margin-top: 22px; }
.doc-content h4 { font-size: 15px; margin-top: 18px; }
.doc-content :is(h1, h2, h3, h4) { line-height: 1.3; break-after: avoid; }
.doc-content p { margin: 0; }
.doc-content ul, .doc-content ol { padding-left: 24px; margin-bottom: 0; }
.doc-content li + li { margin-top: 3px; }
.doc-content li > p { margin: 0; }
.doc-content ul[data-type="taskList"] { list-style: none; padding-left: 4px; }
.doc-content ul[data-type="taskList"] li { display: flex; gap: 8px; align-items: flex-start; }
.doc-content ul[data-type="taskList"] li > label { margin-top: 2px; }
.doc-content blockquote { margin-left: 0; padding-left: 14px; border-left: 4px solid #999; color: #444; font-style: italic; }
.doc-content code { font-family: Consolas, "Cascadia Mono", Menlo, monospace; font-size: 0.9em; background: #f2f2f2; border-radius: 3px; padding: 1px 4px; }
.doc-content pre {
  font-family: Consolas, "Cascadia Mono", Menlo, monospace; font-size: 12.5px; line-height: 1.5;
  background: #f7f7f7; border: 1px solid #bbb; border-radius: 6px; padding: 12px 14px;
  white-space: pre-wrap; overflow-wrap: anywhere; break-inside: avoid;
}
.doc-content pre code { background: none; padding: 0; font-size: inherit; }
.doc-content table { width: 100%; border-collapse: collapse; font-size: 13px; break-inside: auto; }
.doc-content th, .doc-content td { border: 1px solid #999; padding: 5px 8px; text-align: left; vertical-align: top; }
.doc-content th { background: #eee; }
.doc-content tr { break-inside: avoid; }
.doc-content img { max-width: 100%; height: auto; border: 1px solid #ddd; border-radius: 4px; break-inside: avoid; }
.doc-content hr { border: 0; border-top: 1px solid #ccc; margin: 20px 0; }
.doc-content details { border: 1px solid #bbb; border-radius: 6px; padding: 8px 14px; }
.doc-content details > summary { font-weight: 600; }
.doc-content div[data-callout] { border: 1px solid #888; border-left-width: 5px; border-radius: 4px; padding: 10px 14px; break-inside: avoid; }
.doc-content div[data-callout]::before { display: block; font-size: 11px; font-weight: 700; letter-spacing: 0.06em; margin-bottom: 4px; }
.doc-content div[data-callout="info"] { border-color: #2563a8; background: #eef4fb; }
.doc-content div[data-callout="info"]::before { content: "NOTE"; }
.doc-content div[data-callout="success"] { border-color: #1d7a45; background: #edf7f1; }
.doc-content div[data-callout="success"]::before { content: "TIP"; }
.doc-content div[data-callout="warning"] { border-color: #a86a00; background: #fdf5e6; border-style: solid dashed solid solid; }
.doc-content div[data-callout="warning"]::before { content: "WARNING"; }
.doc-content div[data-callout="danger"] { border-color: #b3261e; background: #fcecea; border-left-style: double; border-left-width: 6px; }
.doc-content div[data-callout="danger"]::before { content: "DANGER"; }
.doc-content div[data-callout] > * + * { margin-top: 8px; }
.doc-content div[data-include] { border: 1px dashed #999; border-radius: 6px; padding: 10px 12px; }
.doc-content .doc-include-source, .doc-content .doc-include-denied { color: #666; font-size: 12px; font-style: italic; }
.doc-content .hljs-comment, .doc-content .hljs-quote { color: #6a737d; font-style: italic; }
.doc-content .hljs-keyword, .doc-content .hljs-selector-tag, .doc-content .hljs-built_in { color: #6f42c1; }
.doc-content .hljs-string, .doc-content .hljs-attr { color: #116329; }
.doc-content .hljs-number, .doc-content .hljs-literal { color: #953800; }
.doc-content .hljs-title, .doc-content .hljs-section, .doc-content .hljs-function { color: #0550ae; }
.doc-content .hljs-variable, .doc-content .hljs-params { color: #82071e; }

@page { size: Letter; margin: 16mm 14mm 18mm; }
@media print {
  body { max-width: none; padding: 0; }
  a { color: inherit; }
  .doc-content a[href^="http"]::after { content: " (" attr(href) ")"; font-size: 10px; color: #555; overflow-wrap: anywhere; }
  .break-before { break-before: page; }
}
`;
