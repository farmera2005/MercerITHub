"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { removeJobAction, retryJobAction, runNowAction } from "./actions";

export function FailedJobButtons({ queue, jobId }: { queue: string; jobId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (fn: typeof retryJobAction) =>
    start(async () => {
      const res = await fn({ queue: queue as never, jobId });
      if (!res.ok) alert(res.error);
      router.refresh();
    });
  return (
    <div className="flex gap-2">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => run(retryJobAction)}>
        Retry
      </Button>
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(removeJobAction)}>
        Remove
      </Button>
    </div>
  );
}

export function RunNowButton({ scheduleId }: { scheduleId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await runNowAction({ scheduleId });
          if (!res.ok) alert(res.error);
          router.refresh();
        })
      }
    >
      Run now
    </Button>
  );
}
