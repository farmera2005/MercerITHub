"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { restoreEntityAction } from "@/features/docs/actions";

export function RestoreButton({ type, id }: { type: "SHELF" | "BOOK" | "CHAPTER" | "PAGE"; id: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await restoreEntityAction({ type, id });
          if (!res.ok) alert(res.error);
          router.refresh();
        })
      }
    >
      Restore
    </Button>
  );
}
