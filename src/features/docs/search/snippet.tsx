/** Renders snippet segments as text, with matches in <mark>. Never HTML from the server. */
export function Snippet({ segments }: { segments: Array<{ text: string; hit: boolean }> }) {
  return (
    <>
      {segments.map((s, i) =>
        s.hit ? (
          <mark key={i} className="rounded-sm bg-amber-200/70 px-0.5 text-inherit dark:bg-amber-500/30">
            {s.text}
          </mark>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </>
  );
}
