/** Shared with client components (no server imports). */
export type TreeNode =
  | {
      type: "CHAPTER";
      id: string;
      slug: string;
      name: string;
      pages: TreePage[];
    }
  | ({ type: "PAGE" } & TreePage);

export interface TreePage {
  id: string;
  slug: string;
  title: string;
  status: string;
  isSensitive: boolean;
  /** Published with an edit waiting for review. */
  editInReview: boolean;
}
