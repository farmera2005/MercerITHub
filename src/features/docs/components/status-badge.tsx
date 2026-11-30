import { Lock } from "lucide-react";
import { Badge } from "@/components/ui/badge";

/**
 * Page status: Draft, In review, Published (shown only when asked), and "Edit in review" for a
 * published page with a pending edit. Plus a Sensitive marker.
 */
export function StatusBadge({
  status,
  editInReview,
  isSensitive,
  showPublished = false,
}: {
  status: string;
  editInReview?: boolean;
  isSensitive?: boolean;
  showPublished?: boolean;
}) {
  return (
    <>
      {status === "DRAFT" && (
        <Badge variant="outline" data-testid="status-badge">
          Draft
        </Badge>
      )}
      {status === "IN_REVIEW" && (
        <Badge
          variant="outline"
          className="border-amber-500/50 text-amber-700 dark:text-amber-400"
          data-testid="status-badge"
        >
          In review
        </Badge>
      )}
      {status === "PUBLISHED" && showPublished && !editInReview && (
        <Badge variant="secondary" data-testid="status-badge">
          Published
        </Badge>
      )}
      {status === "PUBLISHED" && editInReview && (
        <Badge variant="outline" data-testid="status-badge">
          Edit in review
        </Badge>
      )}
      {isSensitive && <SensitiveBadge />}
    </>
  );
}

export function SensitiveBadge() {
  return (
    <Badge variant="outline" className="gap-1" data-testid="sensitive-badge">
      <Lock aria-hidden /> Sensitive
    </Badge>
  );
}
