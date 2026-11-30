export const shelfUrl = (slug: string) => `/shelves/${slug}`;
export const bookUrl = (slug: string) => `/books/${slug}`;
export const chapterUrl = (bookSlug: string, chapterSlug: string) => `/books/${bookSlug}/chapter/${chapterSlug}`;
export const pageUrl = (bookSlug: string, pageSlug: string, anchor?: string) =>
  `/books/${bookSlug}/page/${pageSlug}${anchor ? `#${anchor}` : ""}`;
