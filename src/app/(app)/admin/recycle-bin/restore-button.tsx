"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { restoreEntityAction } from "@/features/docs/actions";
import { restoreTicketAction } from "@/features/tickets/ticket-actions";

export function RestoreButton({
  type,
  id,
  label,
}: {
  type: "SHELF" | "BOOK" | "CHAPTER" | "PAGE" | "TICKET";
  id: string;
  /** Accessible name, e.g. "Restore INC-000123". */
  label?: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      aria-label={label}
      onClick={() =>
        start(async () => {
          const res = type === "TICKET" ? await restoreTicketAction({ id }) : await restoreEntityAction({ type, id });
          if (!res.ok) alert(res.error);
          router.refresh();
        })
      }
    >
      Restore
    </Button>
  );
}
