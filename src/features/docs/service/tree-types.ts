/** Shared with client components (no server imports). */
export type TreeNode =
  | {
      type: "CHAPTER";
      id: string;
      slug: string;
      name: string;
      pages: Array<{ id: string; slug: string; title: string; status: string; isSensitive: boolean }>;
    }
  | { type: "PAGE"; id: string; slug: string; title: string; status: string; isSensitive: boolean };
