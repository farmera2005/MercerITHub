"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { approveAction, rejectAction, restoreRevisionAction } from "../review-actions";

export function RestoreButton({
  pageId,
  revisionId,
  version,
}: {
  pageId: string;
  revisionId: string;
  version: number;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() => {
        if (!confirm(`Restore version ${version}? This creates a new version with its content.`)) return;
        start(async () => {
          const res = await restoreRevisionAction({ pageId, revisionId });
          if (!res.ok) return alert(res.error);
          router.push(res.data.url);
          router.refresh();
        });
      }}
    >
      Restore
    </Button>
  );
}

export function ReviewButtons({ revisionId }: { revisionId: string }) {
  const router = useRouter();
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <div className="grid max-w-xl gap-2">
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Textarea
        aria-label="Review comment"
        placeholder="Comment (required to reject)"
        value={comment}
        onChange={(e) => setComment(e.target.value)}
      />
      <div className="flex gap-2">
        <Button
          disabled={pending}
          onClick={() =>
            start(async () => {
              const res = await approveAction({ revisionId, comment: comment || undefined });
              if (!res.ok) return setError(res.error);
              router.push(res.data.url);
              router.refresh();
            })
          }
        >
          Approve and publish
        </Button>
        <Button
          variant="outline"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const res = await rejectAction({ revisionId, comment });
              if (!res.ok) return setError(res.fieldErrors?.comment ?? res.error);
              router.push(res.data.url);
              router.refresh();
            })
          }
        >
          Reject
        </Button>
      </div>
    </div>
  );
}
