"use client";

import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { deleteEntityAction } from "../actions";

export function DeleteButton({
  type,
  id,
  name,
  returnTo,
}: {
  type: "SHELF" | "BOOK" | "CHAPTER" | "PAGE";
  id: string;
  name: string;
  returnTo: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const what = { SHELF: "shelf", BOOK: "book and everything in it", CHAPTER: "chapter and its pages", PAGE: "page" }[
    type
  ];
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      onClick={() => {
        if (!confirm(`Delete the ${what} "${name}"? It stays in the recycle bin for 30 days.`)) return;
        start(async () => {
          const res = await deleteEntityAction({ type, id, returnTo });
          if (!res.ok) return alert(res.error);
          router.push(res.data.url);
          router.refresh();
        });
      }}
    >
      <Trash2 /> Delete
    </Button>
  );
}
