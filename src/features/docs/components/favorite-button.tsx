"use client";

import { Star } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { toggleFavoriteAction } from "../actions";

export function FavoriteButton({
  type,
  id,
  initial,
}: {
  type: "SHELF" | "BOOK" | "CHAPTER" | "PAGE";
  id: string;
  initial: boolean;
}) {
  const router = useRouter();
  const [on, setOn] = useState(initial);
  const [pending, start] = useTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      aria-pressed={on}
      aria-label={on ? "Remove from favorites" : "Add to favorites"}
      title={on ? "Remove from favorites" : "Add to favorites"}
      onClick={() =>
        start(async () => {
          const res = await toggleFavoriteAction({ type, id });
          if (res.ok) setOn(res.data.favorite);
          router.refresh();
        })
      }
    >
      <Star className={cn(on && "fill-current text-amber-500")} />
    </Button>
  );
}
