"use client";

import { Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { tagSuggestionsAction } from "../metadata-actions";

export interface TagValue {
  name: string;
  value: string;
}

/** Fetches suggestions (debounced) into a <datalist> for native autocomplete. */
function useSuggestions(q: string, name?: string) {
  const [items, setItems] = useState<string[]>([]);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    const t = setTimeout(async () => {
      const res = await tagSuggestionsAction({ q, name });
      if (res.ok && n === seq.current) setItems(res.data);
    }, 200);
    return () => clearTimeout(t);
  }, [q, name]);
  return items;
}

function TagRow({
  tag,
  index,
  onChange,
  onRemove,
}: {
  tag: TagValue;
  index: number;
  onChange: (t: TagValue) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const [focus, setFocus] = useState<"name" | "value" | null>(null);
  const names = useSuggestions(focus === "name" ? tag.name : "", undefined);
  const values = useSuggestions(
    focus === "value" ? tag.value : "",
    focus === "value" && tag.name ? tag.name : undefined,
  );
  return (
    <div className="flex items-center gap-2" data-testid="tag-row">
      <Input
        aria-label={`Tag ${index + 1} name`}
        placeholder="Name (e.g. system)"
        value={tag.name}
        list={`${id}-names`}
        maxLength={60}
        onFocus={() => setFocus("name")}
        onChange={(e) => onChange({ ...tag, name: e.target.value })}
      />
      <datalist id={`${id}-names`}>
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <Input
        aria-label={`Tag ${index + 1} value`}
        placeholder="Value (optional)"
        value={tag.value}
        list={`${id}-values`}
        maxLength={120}
        onFocus={() => setFocus("value")}
        onChange={(e) => onChange({ ...tag, value: e.target.value })}
      />
      <datalist id={`${id}-values`}>
        {focus === "value" && tag.name && values.map((v) => <option key={v} value={v} />)}
      </datalist>
      <Button type="button" variant="ghost" size="icon" aria-label={`Remove tag ${index + 1}`} onClick={onRemove}>
        <X />
      </Button>
    </div>
  );
}

/** Name/value tag rows with autocomplete from existing tags. Empty names are dropped on save. */
export function TagEditor({ value, onChange }: { value: TagValue[]; onChange: (tags: TagValue[]) => void }) {
  return (
    <div className="grid gap-2">
      {value.map((t, i) => (
        <TagRow
          key={i}
          tag={t}
          index={i}
          onChange={(nt) => onChange(value.map((x, j) => (j === i ? nt : x)))}
          onRemove={() => onChange(value.filter((_, j) => j !== i))}
        />
      ))}
      <div>
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...value, { name: "", value: "" }])}>
          <Plus /> Add tag
        </Button>
      </div>
    </div>
  );
}

export const cleanTags = (tags: TagValue[]) =>
  tags.map((t) => ({ name: t.name.trim(), value: t.value.trim() })).filter((t) => t.name);
