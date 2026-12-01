"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import {
  AssignmentGroupInput,
  CalendarInput,
  CannedResponseInput,
  CatalogItemInput,
  CategoryInput,
  DeleteByIdInput,
  HolidayInput,
  PriorityMatrixInput,
  RemoveHolidayInput,
  SeasonalPeriodInput,
  ServiceInput,
  SetActiveInput,
  SlaPolicyInput,
} from "./schemas";
import {
  addHoliday,
  deleteCalendar,
  deleteCannedResponse,
  deleteSeasonalPeriod,
  removeHoliday,
  saveAssignmentGroup,
  saveCalendar,
  saveCannedResponse,
  saveCategory,
  savePriorityMatrix,
  saveSeasonalPeriod,
  saveService,
  saveSlaPolicy,
  setActive,
  setGroupAssignable,
} from "./service/config";
import { deleteCatalogItem, saveCatalogItem } from "./service/catalog";

/** Server actions behind Admin → Service desk (PLAN.md §10.3.2). */
const configure = { permission: "servicedesk.configure" } as const;
const done = (...paths: string[]) => paths.forEach((p) => revalidatePath(p));

export const saveServiceAction = serverAction(
  ServiceInput,
  async (actor, input) => {
    const s = await saveService(actor, input);
    done("/admin/services");
    return { id: s.id };
  },
  configure,
);

export const saveCategoryAction = serverAction(
  CategoryInput,
  async (actor, input) => {
    const c = await saveCategory(actor, input);
    done("/admin/services");
    return { id: c.id };
  },
  configure,
);

export const setActiveAction = serverAction(
  SetActiveInput.extend({ kind: z.enum(["service", "category", "group", "slaPolicy"]) }),
  async (actor, { kind, ...input }) => {
    await setActive(actor, kind, input);
    done("/admin/services", "/admin/assignment-groups", "/admin/sla");
  },
  configure,
);

export const saveAssignmentGroupAction = serverAction(
  AssignmentGroupInput,
  async (actor, input) => {
    const g = await saveAssignmentGroup(actor, input);
    done("/admin/assignment-groups");
    return { id: g.id };
  },
  configure,
);

export const setGroupAssignableAction = serverAction(
  SetActiveInput,
  async (actor, input) => {
    await setGroupAssignable(actor, input);
    done("/admin/assignment-groups");
  },
  configure,
);

export const savePriorityMatrixAction = serverAction(
  PriorityMatrixInput,
  async (actor, input) => {
    await savePriorityMatrix(actor, input);
    done("/admin/priority");
  },
  configure,
);

export const saveSlaPolicyAction = serverAction(
  SlaPolicyInput,
  async (actor, input) => {
    const p = await saveSlaPolicy(actor, input);
    done("/admin/sla");
    return { id: p.id };
  },
  configure,
);

export const saveCalendarAction = serverAction(
  CalendarInput,
  async (actor, input) => {
    const c = await saveCalendar(actor, input);
    done("/admin/calendars", "/admin/sla");
    return { id: c.id };
  },
  configure,
);

export const deleteCalendarAction = serverAction(
  DeleteByIdInput,
  async (actor, { id }) => {
    await deleteCalendar(actor, id);
    done("/admin/calendars");
  },
  configure,
);

export const addHolidayAction = serverAction(
  HolidayInput,
  async (actor, input) => {
    await addHoliday(actor, input);
    done("/admin/calendars");
  },
  configure,
);

export const removeHolidayAction = serverAction(
  RemoveHolidayInput,
  async (actor, input) => {
    await removeHoliday(actor, input);
    done("/admin/calendars");
  },
  configure,
);

export const saveSeasonalPeriodAction = serverAction(
  SeasonalPeriodInput,
  async (actor, input) => {
    const p = await saveSeasonalPeriod(actor, input);
    done("/admin/calendars");
    return { id: p.id };
  },
  configure,
);

export const deleteSeasonalPeriodAction = serverAction(
  DeleteByIdInput,
  async (actor, { id }) => {
    await deleteSeasonalPeriod(actor, id);
    done("/admin/calendars");
  },
  configure,
);

/** Agents save their own; sharing with everyone is checked in the service (Admins only). */
export const saveCannedResponseAction = serverAction(
  CannedResponseInput,
  async (actor, input) => {
    const r = await saveCannedResponse(actor, input);
    done("/admin/canned-responses");
    return { id: r.id };
  },
  { permission: "tickets.work" },
);

export const deleteCannedResponseAction = serverAction(
  DeleteByIdInput,
  async (actor, { id }) => {
    await deleteCannedResponse(actor, id);
    done("/admin/canned-responses");
  },
  { permission: "tickets.work" },
);

// ── Admin → Catalog (§10.3.7)

const catalog = { permission: "catalog.manage" } as const;

export const saveCatalogItemAction = serverAction(
  CatalogItemInput,
  async (actor, input) => {
    const item = await saveCatalogItem(actor, input);
    done("/admin/catalog", "/portal");
    return { id: item.id, slug: item.slug };
  },
  catalog,
);

export const deleteCatalogItemAction = serverAction(
  DeleteByIdInput,
  async (actor, { id }) => {
    await deleteCatalogItem(actor, id);
    done("/admin/catalog", "/portal");
  },
  catalog,
);
