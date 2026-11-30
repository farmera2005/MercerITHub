import "server-only";
import { z } from "zod";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { assertCan } from "@/server/authz";
import { db } from "@/server/db";
import { NotFoundError } from "@/server/errors";
import { mutate } from "@/server/mutate";
import { ensureBlockIds } from "../content/ids";
import { renderDocHtml } from "../content/render";
import type { PMDoc, PMNode } from "../content/types";
import { PMDocSchema } from "../content/doc-schema";

export async function listTemplates(activeOnly = true) {
  return db.pageTemplate.findMany({
    where: activeOnly ? { isActive: true } : {},
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
}

const stripIds = (n: PMNode): PMNode => ({
  ...n,
  ...(n.attrs ? { attrs: { ...n.attrs, id: undefined } } : {}),
  ...(n.content ? { content: n.content.map(stripIds) } : {}),
});

/** A template's content with fresh block ids, ready to start a page from. */
export async function templateContent(templateId: string): Promise<{ name: string; content: PMDoc }> {
  const t = await db.pageTemplate.findUnique({ where: { id: templateId } });
  if (!t) throw new NotFoundError("Template not found.");
  return { name: t.name, content: ensureBlockIds(stripIds(t.contentJson as unknown as PMDoc) as PMDoc) };
}

export const UpdateTemplateInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  content: PMDocSchema,
  isActive: z.boolean().default(true),
});

/** Create or update a template (Knowledge Managers). */
export async function saveTemplate(actor: Actor, input: z.output<typeof UpdateTemplateInput>) {
  assertCan(actor, "docs.manageTemplates");
  await renderDocHtml(input.content); // validates against the schema
  return mutate(actor, async (tx) => {
    const data = {
      name: input.name,
      description: input.description || null,
      contentJson: input.content as object,
      isActive: input.isActive,
      updatedById: actor.userId,
    };
    const before = input.id ? await tx.pageTemplate.findUnique({ where: { id: input.id } }) : null;
    if (input.id && !before) throw new NotFoundError("Template not found.");
    const t = before
      ? await tx.pageTemplate.update({ where: { id: before.id }, data })
      : await tx.pageTemplate.create({ data: { ...data, kind: "CUSTOM", createdById: actor.userId } });
    await audit(tx, {
      action: before ? "template.update" : "template.create",
      entityType: "template",
      entityId: t.id,
      summary: t.name,
      before: before ? { name: before.name, isActive: before.isActive } : undefined,
      after: { name: t.name, isActive: t.isActive },
    });
    return t;
  });
}
