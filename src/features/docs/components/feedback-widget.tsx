"use client";

import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { submitFeedbackAction } from "../metadata-actions";

/** "Was this helpful?" One vote per person per page; voting again changes it. */
export function FeedbackWidget({
  pageId,
  initial,
}: {
  pageId: string;
  initial: { helpful: boolean; comment: string | null } | null;
}) {
  const [vote, setVote] = useState<boolean | null>(initial?.helpful ?? null);
  const [comment, setComment] = useState(initial?.comment ?? "");
  const [stage, setStage] = useState<"ask" | "comment" | "done">(initial ? "done" : "ask");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const send = (helpful: boolean, text?: string, next: "comment" | "done" = "done") =>
    start(async () => {
      const res = await submitFeedbackAction({ pageId, helpful, comment: text || undefined });
      if (!res.ok) return setError(res.error);
      setError(null);
      setVote(helpful);
      setStage(next);
    });

  return (
    <section className="no-print mt-10 rounded-lg border p-4" aria-label="Page feedback" data-testid="feedback">
      {stage === "done" ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm" role="status">
          Thanks for the feedback{vote === false ? ". We'll look at improving this page" : ""}.
          <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setStage("ask")}>
            Change
          </Button>
        </p>
      ) : (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">Was this page helpful?</span>
            <Button
              size="sm"
              variant={vote === true ? "default" : "outline"}
              disabled={pending}
              onClick={() => send(true, comment, "comment")}
            >
              <ThumbsUp /> Yes
            </Button>
            <Button
              size="sm"
              variant={vote === false ? "default" : "outline"}
              disabled={pending}
              onClick={() => send(false, comment, "comment")}
            >
              <ThumbsDown /> No
            </Button>
          </div>
          {stage === "comment" && vote !== null && (
            <form
              method="post"
              className="grid gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                send(vote, comment);
              }}
            >
              <Textarea
                aria-label="Feedback comment"
                placeholder={vote ? "Anything we could add? (optional)" : "What was missing or wrong? (optional)"}
                value={comment}
                maxLength={2000}
                onChange={(e) => setComment(e.target.value)}
              />
              <div>
                <Button type="submit" size="sm" variant="secondary" disabled={pending}>
                  Send comment
                </Button>
              </div>
            </form>
          )}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
