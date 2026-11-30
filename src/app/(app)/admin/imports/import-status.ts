export const IMPORT_STATUS = {
  QUEUED: { label: "Queued", variant: "outline" as const },
  RUNNING: { label: "Running", variant: "outline" as const },
  SUCCEEDED: { label: "Finished", variant: "secondary" as const },
  FAILED: { label: "Failed", variant: "destructive" as const },
  CANCELLED: { label: "Cancelled", variant: "outline" as const },
};
