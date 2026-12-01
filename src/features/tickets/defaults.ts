import type { Level, Priority, TicketType } from "@/generated/prisma/enums";

/**
 * What a new install starts with (PLAN.md §10.1 proposal I; decisions 29 to 32). Seeded once by
 * the bootstrap; everything here is editable in Admin afterwards.
 */

/** Spec: priority = impact × urgency. */
export const PRIORITY_MATRIX: Record<Level, Record<Level, Priority>> = {
  HIGH: { HIGH: "P1", MEDIUM: "P2", LOW: "P3" },
  MEDIUM: { HIGH: "P2", MEDIUM: "P3", LOW: "P4" },
  LOW: { HIGH: "P3", MEDIUM: "P4", LOW: "P5" },
};

export const TIME_ZONE = "America/New_York";
/** Decision 30: Monday to Friday, 8:00 to 17:00. */
export const BUSINESS_HOURS = { weekdays: [1, 2, 3, 4, 5], startMinute: 8 * 60, endMinute: 17 * 60 };
/** One business day on that calendar, for targets the spec gives in days. */
const DAY = BUSINESS_HOURS.endMinute - BUSINESS_HOURS.startMinute;

export const CALENDARS = {
  business: { name: "Business hours", description: "Monday to Friday, 8:00 to 17:00 (Eastern)." },
  allDay: { name: "24x7", description: "Every hour of every day." },
} as const;

const BOTH: TicketType[] = ["INCIDENT", "SERVICE_REQUEST"];

/** Decision 29: the spec's targets. Minutes are business minutes on the policy's calendar. */
export const SLA_POLICIES: Array<{
  priority: Priority;
  name: string;
  responseMinutes: number;
  resolutionMinutes: number | null;
  calendar: keyof typeof CALENDARS;
  ticketTypes: TicketType[];
}> = [
  {
    priority: "P1",
    name: "P1 Critical",
    responseMinutes: 15,
    resolutionMinutes: 4 * 60,
    calendar: "allDay",
    ticketTypes: BOTH,
  },
  {
    priority: "P2",
    name: "P2 High",
    responseMinutes: 60,
    resolutionMinutes: 8 * 60,
    calendar: "business",
    ticketTypes: BOTH,
  },
  {
    priority: "P3",
    name: "P3 Moderate",
    responseMinutes: 4 * 60,
    resolutionMinutes: 3 * DAY,
    calendar: "business",
    ticketTypes: BOTH,
  },
  {
    priority: "P4",
    name: "P4 Low",
    responseMinutes: DAY,
    resolutionMinutes: 5 * DAY,
    calendar: "business",
    ticketTypes: BOTH,
  },
  {
    priority: "P5",
    name: "P5 Planning",
    responseMinutes: 2 * DAY,
    resolutionMinutes: null,
    calendar: "business",
    ticketTypes: BOTH,
  },
];

/** Spec: "affected service (admin list: AgVantage, Email/M365, Network/Internet, Phones, Printers, site systems...)". */
export const SERVICES: Array<{
  name: string;
  description: string;
  isHarvestCritical?: boolean;
  isSiteSystem?: boolean;
}> = [
  { name: "AgVantage", description: "Grain and agronomy business system.", isHarvestCritical: true },
  { name: "Email/M365", description: "Outlook, Teams, OneDrive, SharePoint and Microsoft 365 accounts." },
  { name: "Network/Internet", description: "Site connections, Wi-Fi, VPN and firewalls." },
  { name: "Phones", description: "Desk phones, mobiles and voicemail." },
  { name: "Printers", description: "Printers, scanners and copiers." },
  { name: "Site systems", description: "Scale house, grain handling and other systems at a site.", isSiteSystem: true },
  { name: "Computers", description: "Laptops, desktops and their software." },
  { name: "Accounts and access", description: "Sign-in, passwords, MFA, groups and permissions." },
];

/** A starter set; two levels (category > subcategory). */
export const CATEGORIES: Array<{ name: string; children: string[] }> = [
  {
    name: "Hardware",
    children: ["Laptop or desktop", "Printer or scanner", "Phone or mobile", "Monitor or accessory"],
  },
  { name: "Software", children: ["Not working", "Install or update", "License"] },
  { name: "Accounts and access", children: ["Password or MFA", "Permissions", "New or changed account"] },
  { name: "Network", children: ["Internet or site link", "Wi-Fi", "VPN"] },
  { name: "Email and Microsoft 365", children: ["Outlook", "Teams", "OneDrive or SharePoint"] },
  { name: "Other", children: [] },
];

export const SERVICE_DESK_GROUP = { name: "Service Desk", description: "First line for every ticket." };
