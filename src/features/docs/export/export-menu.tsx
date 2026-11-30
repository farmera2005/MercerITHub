"use client";

import { Download, Printer } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { requestExportAction } from "./actions";

const FORMATS = [
  { key: "md", format: "MARKDOWN", label: "Markdown", hint: "(.md, or .zip with images)" },
  { key: "html", format: "HTML", label: "Web page", hint: "(.html, images included)" },
  { key: "pdf", format: "PDF", label: "PDF", hint: "" },
] as const;

/**
 * Export menu for a page, chapter or book. Pages and chapters download straight away; books
 * are built in the background and appear on the Exports page.
 */
export function ExportMenu({
  type,
  id,
  print = false,
}: {
  type: "PAGE" | "CHAPTER" | "BOOK";
  id: string;
  print?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" disabled={pending}>
          <Download /> Export
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>
          {type === "BOOK" ? "Export book (runs in the background)" : "Download as"}
        </DropdownMenuLabel>
        {FORMATS.map((f) =>
          type === "BOOK" ? (
            <DropdownMenuItem
              key={f.key}
              onSelect={() =>
                start(async () => {
                  const res = await requestExportAction({ type, id, format: f.format });
                  if (!res.ok) return alert(res.error);
                  router.push(res.data.url);
                })
              }
            >
              {f.label} <span className="text-muted-foreground text-xs">{f.hint}</span>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem key={f.key} asChild>
              <a href={`/api/export/${type.toLowerCase()}/${id}?format=${f.key}`} download>
                {f.label} <span className="text-muted-foreground text-xs">{f.hint}</span>
              </a>
            </DropdownMenuItem>
          ),
        )}
        {print && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => window.print()}>
              <Printer /> Print
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
