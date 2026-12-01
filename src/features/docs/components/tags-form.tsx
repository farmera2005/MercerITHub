"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { setTagsAction } from "../metadata-actions";
import { cleanTags, TagEditor, type TagValue } from "./tag-editor";

/** Standalone tag form for shelves, books and chapters (pages use the details form). */
export function TagsForm({
  entity,
  initial,
}: {
  entity: { type: "SHELF" | "BOOK" | "CHAPTER" | "PAGE"; id: string };
  initial: TagValue[];
}) {
  const router = useRouter();
  const [tags, setTags] = useState<TagValue[]>(initial);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      method="post"
      className="grid gap-3"
      aria-label="Tags"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const res = await setTagsAction({ entity, tags: cleanTags(tags) });
          setMsg(res.ok ? { ok: true, text: "Tags saved." } : { ok: false, text: res.error });
          if (res.ok) router.refresh();
        });
      }}
    >
      <TagEditor value={tags} onChange={setTags} />
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" variant="secondary" disabled={pending}>
          Save tags
        </Button>
        {msg && (
          <span role="status" className={msg.ok ? "text-muted-foreground text-sm" : "text-destructive text-sm"}>
            {msg.text}
          </span>
        )}
      </div>
    </form>
  );
}
