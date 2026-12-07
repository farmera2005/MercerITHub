"use client";

import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { deleteTicketAction } from "../ticket-actions";

/** Admins (decision 12d): the ticket goes to the recycle bin for 30 days, then back to the queue. */
export function DeleteTicketButton({ id, ticketKey }: { id: string; ticketKey: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-danger justify-self-start"
      disabled={pending}
      data-testid="delete-ticket"
      onClick={() => {
        if (!confirm(`Delete ${ticketKey}? It stays in the recycle bin for 30 days, where an Admin can restore it.`))
          return;
        start(async () => {
          const res = await deleteTicketAction({ id });
          if (!res.ok) return alert(res.error);
          router.push(`${res.data.url}?deleted=${encodeURIComponent(res.data.key)}`);
          router.refresh();
        });
      }}
    >
      <Trash2 /> Delete ticket
    </Button>
  );
}
