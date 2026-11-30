import { z } from "zod";
import type { PMDoc } from "./types";

/** zod check for a ProseMirror document (shape only; the schema check happens when rendering). */
export const PMDocSchema = z.custom<PMDoc>(
  (v) => !!v && typeof v === "object" && (v as PMDoc).type === "doc" && Array.isArray((v as PMDoc).content),
  "Invalid document",
);
