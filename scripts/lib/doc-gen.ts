import type { PMDoc, PMNode } from "@/features/docs/content/types";

/**
 * Deterministic, realistic-looking IT documentation for the perf seed (and demo data).
 * Same seed, same output, so benchmark runs are comparable.
 */

export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
    chance: (p: number) => next() < p,
  };
}
export type Rng = ReturnType<typeof rng>;

export const SYSTEMS = [
  "FortiGate",
  "FortiClient VPN",
  "Meraki switches",
  "Ubiquiti access points",
  "Active Directory",
  "Entra ID",
  "Intune",
  "Exchange Online",
  "SharePoint",
  "Teams",
  "VMware vSphere",
  "Hyper-V",
  "Veeam Backup",
  "Synology NAS",
  "SQL Server",
  "CompuWeigh",
  "Agvance",
  "Plex scheduling",
  "SolarWinds",
  "Windows Server 2022",
  "Dell PowerEdge",
  "HP LaserJet printers",
  "Zebra label printers",
  "Cisco IP phones",
  "Starlink backup WAN",
  "Spectrum fiber",
  "Bitdefender GravityZone",
  "KnowBe4",
  "Duo MFA",
  "Okta",
] as const;

export const SITES = [
  "Celina",
  "Coldwater",
  "St. Henry",
  "Minster",
  "Fort Recovery",
  "Rockford",
  "Mendon",
  "Wapakoneta",
  "Sidney",
  "Greenville",
] as const;

const TOPICS = [
  "Install and configure",
  "Troubleshooting",
  "Restart procedure",
  "Backup and restore",
  "Patch schedule",
  "Licensing",
  "User onboarding",
  "Firmware upgrade",
  "Monitoring and alerts",
  "Disaster recovery",
  "Certificate renewal",
  "Network diagram",
  "Vendor escalation",
  "Known issues",
  "Decommissioning",
] as const;

const SECTIONS = [
  "Overview",
  "Prerequisites",
  "Symptoms",
  "Cause",
  "Resolution",
  "Verification",
  "Rollback",
  "Escalation",
  "References",
  "Change history",
  "Contacts",
  "Notes",
] as const;

const VERBS = ["Check", "Restart", "Verify", "Confirm", "Open", "Update", "Disable", "Enable", "Export", "Review"];
const OBJECTS = [
  "the service account password",
  "the scheduled task on the app server",
  "the DHCP scope options",
  "the firewall policy for the scale house VLAN",
  "the VPN tunnel status",
  "the license server",
  "the replication job",
  "the print queue",
  "the certificate chain",
  "the SQL Agent jobs",
  "the DNS forwarders",
  "the RADIUS client settings",
  "the backup retention policy",
  "the MFA enrolment",
  "the switch port VLAN assignment",
  "the UPS runtime",
];
const PHRASES = [
  "after hours, once the last truck has weighed out",
  "before the morning shift starts at 6:00",
  "and record the result in the ticket",
  "from the jump box, not from a workstation",
  "with the vendor on the phone if production is down",
  "and wait two minutes before testing again",
  "using the break-glass account only if Entra ID is unavailable",
  "and notify the site manager when finished",
];
const COMMANDS = [
  "Get-Service -Name 'CompuWeigh*' | Restart-Service -Force",
  "ping -n 20 <hostname>",
  "ipconfig /flushdns && ipconfig /registerdns",
  "Test-NetConnection -ComputerName <server> -Port 1433",
  "diagnose vpn tunnel list",
  "Get-ADUser -Identity <username> -Properties LockedOut",
  "robocopy \\\\nas01\\share D:\\restore /MIR /R:2 /W:5",
  "show interfaces status | include connected",
  "Get-VBRJob | Where-Object { $_.GetLastResult() -ne 'Success' }",
  "certutil -verify -urlfetch server.cer",
];

const text = (t: string): PMNode => ({ type: "text", text: t });
const para = (t: string): PMNode => ({ type: "paragraph", content: [text(t)] });
const heading = (level: number, t: string): PMNode => ({ type: "heading", attrs: { level }, content: [text(t)] });

function sentence(r: Rng, system: string, site: string): string {
  const s = `${r.pick(VERBS)} ${r.pick(OBJECTS)} for ${system}`;
  const where = r.chance(0.4) ? ` at the ${site} site` : "";
  return `${s}${where} ${r.pick(PHRASES)}.`;
}

function paragraph(r: Rng, system: string, site: string): string {
  return Array.from({ length: r.int(2, 4) }, () => sentence(r, system, site)).join(" ");
}

export interface GeneratedPage {
  title: string;
  system: string;
  site: string;
  doc: PMDoc;
}

/** A page of roughly `blocks` anchored blocks: headings, paragraphs, lists, code and callouts. */
export function generatePage(r: Rng, blocks = 30): GeneratedPage {
  const system = r.pick(SYSTEMS);
  const site = r.pick(SITES);
  const topic = r.pick(TOPICS);
  const title = `${system}: ${topic}${r.chance(0.3) ? ` (${site})` : ""}`;
  const content: PMNode[] = [para(`${topic} for ${system}. ${paragraph(r, system, site)}`)];
  let count = 1;
  while (count < blocks) {
    content.push(heading(2, r.pick(SECTIONS)));
    count++;
    const kind = r.next();
    if (kind < 0.45) {
      content.push(para(paragraph(r, system, site)));
      count++;
    } else if (kind < 0.7) {
      const items = r.int(3, 5);
      content.push({
        type: r.chance(0.5) ? "orderedList" : "bulletList",
        content: Array.from({ length: items }, () => ({
          type: "listItem",
          content: [para(sentence(r, system, site))],
        })),
      });
      count += items;
    } else if (kind < 0.85) {
      content.push({
        type: "codeBlock",
        attrs: { language: r.pick(["powershell", "bash", "text"]) },
        content: [text(Array.from({ length: r.int(1, 3) }, () => r.pick(COMMANDS)).join("\n"))],
      });
      count++;
    } else {
      content.push({
        type: "callout",
        attrs: { variant: r.pick(["info", "warning", "danger", "success"]) },
        content: [para(sentence(r, system, site))],
      });
      count++;
    }
    if (r.chance(0.5)) {
      content.push(para(paragraph(r, system, site)));
      count++;
    }
  }
  return { title, system, site, doc: { type: "doc", content } };
}

/** Search terms that occur in generated pages, from rare to common. */
export const SEARCH_TERMS = {
  systems: SYSTEMS,
  sites: SITES,
  words: [
    "certificate",
    "replication",
    "VLAN",
    "retention",
    "RADIUS",
    "forwarders",
    "UPS",
    "license",
    "MFA",
    "printer",
  ],
  phrases: ['"scale house"', '"service account"', '"last truck"', '"jump box"', '"break-glass account"'],
  commands: ["Restart-Service", "robocopy", "certutil", "hostname", "Get-ADUser"],
} as const;
