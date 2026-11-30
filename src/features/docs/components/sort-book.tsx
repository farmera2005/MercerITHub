"use client";

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, FileText, Folder, GripVertical } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { reorderBookAction } from "../actions";

export type SortItem = { type: "CHAPTER" | "PAGE"; id: string; label: string; inChapter: boolean };

/**
 * Drag-and-drop (or keyboard / arrow buttons) ordering of one book. Pages indented under a
 * chapter belong to the nearest chapter above them; outdented pages sit at the book's top level.
 */
export function SortBook({ bookId, initial }: { bookId: string; initial: SortItem[] }) {
  const router = useRouter();
  const [items, setItems] = useState(initial);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const [pending, start] = useTransition();
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length) return;
    setItems((xs) => arrayMove(xs, from, to));
  };
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    move(
      items.findIndex((i) => i.id === e.active.id),
      items.findIndex((i) => i.id === e.over!.id),
    );
  };
  const setIndent = (id: string, inChapter: boolean) =>
    setItems((xs) => xs.map((x) => (x.id === id ? { ...x, inChapter } : x)));

  function save() {
    let chapter: string | null = null;
    const payload = items.map((i) => {
      if (i.type === "CHAPTER") {
        chapter = i.id;
        return { type: i.type, id: i.id, chapterId: null };
      }
      return { type: i.type, id: i.id, chapterId: i.inChapter ? chapter : null };
    });
    start(async () => {
      const res = await reorderBookAction({ bookId, items: payload });
      setMessage(res.ok ? { ok: true, text: "Order saved." } : { ok: false, text: res.error });
      router.refresh();
    });
  }

  // For each row: is there a chapter above it? (Pages can only be indented under a chapter.)
  const afterChapter = items.map((_, i) => items.slice(0, i + 1).some((x) => x.type === "CHAPTER"));
  return (
    <div className="grid gap-4">
      {message && (
        <Alert variant={message.ok ? "default" : "destructive"}>
          <AlertDescription>{message.text}</AlertDescription>
        </Alert>
      )}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
          <ul className="grid gap-1" data-testid="sort-list">
            {items.map((item, index) => {
              const indented = item.type === "PAGE" && item.inChapter && afterChapter[index]!;
              return (
                <SortableRow
                  key={item.id}
                  item={item}
                  indented={indented}
                  onUp={() => move(index, index - 1)}
                  onDown={() => move(index, index + 1)}
                  onIndent={
                    item.type === "PAGE" && afterChapter[index] ? () => setIndent(item.id, !item.inChapter) : undefined
                  }
                />
              );
            })}
          </ul>
        </SortableContext>
      </DndContext>
      <div>
        <Button onClick={save} disabled={pending}>
          Save order
        </Button>
      </div>
    </div>
  );
}

function SortableRow({
  item,
  indented,
  onUp,
  onDown,
  onIndent,
}: {
  item: SortItem;
  indented: boolean;
  onUp: () => void;
  onDown: () => void;
  onIndent?: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "bg-background flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm",
        indented && "ml-8",
        isDragging && "shadow-lg",
      )}
      data-testid={`sort-item-${item.label}`}
    >
      <button
        type="button"
        className="text-muted-foreground cursor-grab"
        aria-label={`Drag ${item.label}`}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="size-4" />
      </button>
      {item.type === "CHAPTER" ? (
        <Folder className="size-4" aria-hidden />
      ) : (
        <FileText className="size-4" aria-hidden />
      )}
      <span className={cn("flex-1 truncate", item.type === "CHAPTER" && "font-medium")}>{item.label}</span>
      <Button variant="ghost" size="icon" className="size-7" onClick={onUp} aria-label={`Move ${item.label} up`}>
        <ArrowUp />
      </Button>
      <Button variant="ghost" size="icon" className="size-7" onClick={onDown} aria-label={`Move ${item.label} down`}>
        <ArrowDown />
      </Button>
      {onIndent && (
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          onClick={onIndent}
          aria-label={indented ? `Take ${item.label} out of the chapter` : `Put ${item.label} in the chapter above`}
        >
          {indented ? <ArrowLeft /> : <ArrowRight />}
        </Button>
      )}
    </li>
  );
}
