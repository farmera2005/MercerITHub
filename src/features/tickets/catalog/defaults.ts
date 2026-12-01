import type { Level } from "@/generated/prisma/enums";
import type { FieldDef, ShowIf } from "./forms";

/**
 * The spec's catalog v1 (PLAN.md §10.1 proposal I): seven items with their forms, approvals and
 * fulfilment checklists. Seeded once by the bootstrap; Admins edit them under Admin → Catalog.
 */
export interface CatalogSeed {
  slug: string;
  name: string;
  description: string;
  icon: string;
  defaultUrgency: Level;
  service?: string;
  fields: FieldDef[];
  /** "manager": the form's manager, else the requester's (design D). */
  approvals: Array<"manager">;
  tasks: Array<{ title: string; description?: string; condition?: ShowIf }>;
}

export const CATALOG: CatalogSeed[] = [
  {
    slug: "new-employee",
    name: "New employee setup",
    description: "Accounts, email, groups, a computer and AgVantage for someone starting.",
    icon: "user-plus",
    defaultUrgency: "MEDIUM",
    service: "Accounts and access",
    fields: [
      { key: "employeeName", label: "Their name", type: "TEXT", required: true },
      { key: "jobTitle", label: "Job title", type: "TEXT", required: true },
      { key: "manager", label: "Their manager", type: "USER", required: true, helpText: "Approves the request." },
      { key: "site", label: "Site", type: "SITE", required: true },
      { key: "startDate", label: "Start date", type: "DATE", required: true },
      { key: "needsComputer", label: "Needs a computer", type: "CHECKBOX" },
      {
        key: "computer",
        label: "Which computer",
        type: "SELECT",
        options: ["Laptop", "Desktop"],
        required: true,
        showIf: { field: "needsComputer", equals: true },
      },
      { key: "needsAgVantage", label: "Needs AgVantage", type: "CHECKBOX" },
      { key: "notes", label: "Anything else", type: "TEXTAREA" },
    ],
    approvals: ["manager"],
    tasks: [
      { title: "Create the AD account" },
      { title: "Assign a Microsoft 365 license" },
      { title: "Add to groups and distribution lists" },
      { title: "Prepare the computer", condition: { field: "needsComputer", equals: true } },
      { title: "Set up AgVantage access", condition: { field: "needsAgVantage", equals: true } },
      { title: "Send the welcome details to the manager" },
    ],
  },
  {
    slug: "employee-departure",
    name: "Employee departure",
    description: "Turn off access, keep their mailbox and collect equipment when someone leaves.",
    icon: "user-minus",
    defaultUrgency: "MEDIUM",
    service: "Accounts and access",
    fields: [
      { key: "employee", label: "Who is leaving", type: "USER", required: true },
      { key: "lastDay", label: "Last day", type: "DATE", required: true },
      { key: "manager", label: "Their manager", type: "USER", required: true, helpText: "Approves the request." },
      { key: "mailboxTo", label: "Give their mailbox to", type: "USER" },
      { key: "collectEquipment", label: "Collect a computer or phone", type: "CHECKBOX" },
      { key: "notes", label: "Anything else", type: "TEXTAREA" },
    ],
    approvals: ["manager"],
    tasks: [
      { title: "Disable the AD account at the end of the last day" },
      { title: "Remove the Microsoft 365 license (keep the mailbox as shared)" },
      { title: "Give mailbox access to the named person" },
      { title: "Remove AgVantage access" },
      { title: "Collect the equipment", condition: { field: "collectEquipment", equals: true } },
    ],
  },
  {
    slug: "password-reset",
    name: "Password or MFA reset",
    description: "Locked out, forgot your password, or a new phone for the authenticator.",
    icon: "key-round",
    defaultUrgency: "HIGH",
    service: "Accounts and access",
    fields: [
      {
        key: "what",
        label: "What do you need",
        type: "SELECT",
        options: ["Password", "Authenticator (MFA)", "Both"],
        required: true,
      },
      { key: "phone", label: "A phone number we can reach you on", type: "TEXT", required: true },
    ],
    approvals: [],
    tasks: [
      { title: "Verify who they are (call back on a known number)" },
      { title: "Reset and confirm they can sign in" },
    ],
  },
  {
    slug: "software",
    name: "Software request",
    description: "Install or license an application.",
    icon: "app-window",
    defaultUrgency: "LOW",
    service: "Computers",
    fields: [
      { key: "software", label: "Software", type: "TEXT", required: true },
      { key: "reason", label: "What it's for", type: "TEXTAREA", required: true },
      { key: "forWhom", label: "For someone else", type: "USER", helpText: "Leave empty if it's for you." },
    ],
    approvals: ["manager"],
    tasks: [{ title: "Check the license and cost" }, { title: "Install and confirm it works" }],
  },
  {
    slug: "hardware",
    name: "Hardware request",
    description: "A laptop, monitor, dock, headset or phone.",
    icon: "laptop",
    defaultUrgency: "LOW",
    service: "Computers",
    fields: [
      {
        key: "item",
        label: "What do you need",
        type: "SELECT",
        options: ["Laptop", "Monitor", "Dock", "Keyboard or mouse", "Headset", "Mobile phone", "Other"],
        required: true,
      },
      {
        key: "details",
        label: "Details",
        type: "TEXTAREA",
        helpText: "Model, size, or what's wrong with the current one.",
      },
      { key: "neededBy", label: "Needed by", type: "DATE" },
    ],
    approvals: ["manager"],
    tasks: [{ title: "Order or take from stock" }, { title: "Set up and deliver" }],
  },
  {
    slug: "access",
    name: "Folder or system access",
    description: "Access to a shared folder, a SharePoint site or an application.",
    icon: "folder-lock",
    defaultUrgency: "MEDIUM",
    service: "Accounts and access",
    fields: [
      {
        key: "resource",
        label: "Folder, site or system",
        type: "TEXT",
        required: true,
        helpText: "e.g. \\\\fs01\\Grain\\Contracts",
      },
      { key: "level", label: "Access", type: "SELECT", options: ["Read", "Edit", "Full control"], required: true },
      { key: "reason", label: "Why", type: "TEXTAREA", required: true },
    ],
    approvals: ["manager"],
    tasks: [{ title: "Grant the access (group, not the person directly)" }, { title: "Confirm with the requester" }],
  },
  {
    slug: "new-site-network",
    name: "New site network setup",
    description: "Internet, firewall, switches and Wi-Fi for a new or moved site.",
    icon: "network",
    defaultUrgency: "MEDIUM",
    service: "Network/Internet",
    fields: [
      { key: "siteName", label: "Site", type: "TEXT", required: true },
      { key: "address", label: "Address", type: "TEXTAREA", required: true },
      { key: "goLive", label: "Needed by", type: "DATE", required: true },
      { key: "people", label: "About how many people", type: "TEXT" },
      { key: "wifi", label: "Needs Wi-Fi", type: "CHECKBOX" },
      { key: "notes", label: "Anything else", type: "TEXTAREA" },
    ],
    approvals: ["manager"],
    tasks: [
      { title: "Order the internet circuit" },
      { title: "Configure the FortiGate and VPN" },
      { title: "Install switches" },
      { title: "Install Wi-Fi access points", condition: { field: "wifi", equals: true } },
      { title: "Test, then document the site in the docs" },
    ],
  },
];
