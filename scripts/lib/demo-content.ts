import type { PMDoc } from "@/features/docs/content/types";
import { callout, doc, h, howTo, knownError, overview, p, runbook, table, ul, vendor } from "./demo-builders";

/**
 * Demo documentation for `pnpm db:seed`: 13 books and about 60 pages written the way an
 * agricultural co-op's IT team would. People, phone numbers and addresses are fictitious
 * (555-01xx numbers, example.com).
 */

export interface DemoPage {
  title: string;
  doc: PMDoc;
  tags?: Array<[string, string]>;
  owner?: "km" | "agent";
  /** Days from today; negative = overdue (shows on the stale-docs report). */
  reviewInDays?: number;
  sensitive?: boolean;
}
export interface DemoBook {
  shelf: string; // seed shelf slug
  name: string;
  description: string;
  tags?: Array<[string, string]>;
  chapters?: Array<{ name: string; pages: DemoPage[] }>;
  pages?: DemoPage[];
  /** Restricted to Knowledge Managers + this Entra group (by name). */
  restrictToGroup?: string;
}

const escalate = (team: string) =>
  `If the steps don't fix it within 30 minutes, page the ${team} on-call (see "IT on-call and escalation"), and keep the ticket updated.`;

export const DEMO_BOOKS: DemoBook[] = [
  // ── Infrastructure
  {
    shelf: "infrastructure",
    name: "Servers and virtualization",
    description: "The VMware cluster, Windows servers and how we patch them.",
    tags: [["system", "VMware vSphere"]],
    chapters: [
      {
        name: "VMware cluster",
        pages: [
          {
            title: "VMware cluster overview",
            tags: [
              ["type", "overview"],
              ["system", "VMware vSphere"],
            ],
            owner: "km",
            reviewInDays: 120,
            doc: overview({
              summary:
                "Three Dell PowerEdge R760 hosts in the Celina data room run every production VM. vCenter manages the cluster; HA and DRS are on.",
              components: [
                ["esx01 / esx02 / esx03", "ESXi 8 hosts, 512 GB RAM each", "Celina data room, rack A"],
                ["vcsa01", "vCenter Server Appliance", "VM on the cluster"],
                ["PowerStore 1200T", "iSCSI storage, two controllers", "Celina data room, rack A"],
                ["vMotion VLAN 30", "Live migration network", "Core switches"],
              ],
              diagram:
                "flowchart LR\n  Users-->FW[FortiGate]-->Core[Core switches]\n  Core-->ESX1[esx01] & ESX2[esx02] & ESX3[esx03]\n  ESX1 & ESX2 & ESX3-->SAN[(PowerStore)]",
              dependsOn: [
                "Core switches (stacked Meraki MS390)",
                "Active Directory for vCenter sign-in",
                "Veeam for backups",
              ],
              owner: "Infrastructure team. Changes go through the weekly change review.",
              hours: "24/7 for outages; changes Tuesday and Thursday after 6 PM",
            }),
          },
          {
            title: "Put an ESXi host into maintenance mode",
            tags: [
              ["type", "runbook"],
              ["system", "VMware vSphere"],
            ],
            owner: "agent",
            reviewInDays: 45,
            doc: runbook({
              purpose: "Safely empty a host before patching, firmware updates or hardware work.",
              when: "a host needs a reboot, a firmware update or a part replaced.",
              prerequisites: [
                "vCenter admin rights",
                "The other two hosts have enough free memory (check the cluster summary: under 60% used)",
                "An approved change ticket",
              ],
              warning:
                "Never put two hosts into maintenance mode at the same time. HA needs two hosts to keep the scale house VMs running.",
              steps: [
                "In vCenter, open the cluster and confirm DRS is set to Fully Automated.",
                "Right-click the host → Maintenance Mode → Enter Maintenance Mode. Leave 'Move powered-off VMs' ticked.",
                "Wait for vMotion to move every VM. Watch Recent Tasks; it usually takes 5 to 10 minutes.",
                "Confirm the host shows 0 VMs, then do the work.",
                "When finished, right-click → Maintenance Mode → Exit Maintenance Mode. DRS rebalances on its own.",
              ],
              verify: [
                "The host is connected and not in maintenance mode",
                "No VM alarms in vCenter",
                "CompuWeigh at each site can print a test ticket",
              ],
              rollback: ["If vMotion fails for a VM, shut that VM down cleanly in its guest OS and cold-migrate it."],
              escalation: escalate("infrastructure"),
            }),
          },
          {
            title: "Known error: vMotion fails at 21% with a timeout",
            tags: [
              ["type", "known-error"],
              ["system", "VMware vSphere"],
            ],
            owner: "agent",
            reviewInDays: -12,
            doc: knownError({
              symptoms: [
                "vMotion stops at 21% and fails with 'The vMotion migrations failed because the ESX hosts were not able to connect over the vMotion network'",
                "Only happens between esx02 and the other hosts",
              ],
              cause:
                "The vMotion VMkernel port on esx02 lost its jumbo-frame MTU after a NIC driver update and fell back to 1500, while the switch ports expect 9000.",
              workaround: "Cold-migrate the VM (power off, migrate, power on) during a quiet period.",
              fix: [
                "On esx02: Configure → Networking → VMkernel adapters → vmk1 → Edit → set MTU to 9000.",
                "Test from the host shell (see the command below). Replies mean jumbo frames pass.",
                "Retry the vMotion.",
              ],
              command: { language: "bash", text: "vmkping -I vmk1 -d -s 8972 10.30.0.11" },
              related: [
                "See ",
                {
                  text: "Put an ESXi host into maintenance mode",
                  href: "/books/servers-and-virtualization/page/put-an-esxi-host-into-maintenance-mode",
                },
                ".",
              ],
            }),
          },
        ],
      },
      {
        name: "Windows servers",
        pages: [
          {
            title: "Monthly Windows patching",
            tags: [
              ["type", "runbook"],
              ["system", "Windows Server"],
            ],
            owner: "agent",
            reviewInDays: 20,
            doc: runbook({
              purpose:
                "How we patch Windows servers the week after Patch Tuesday, without disturbing harvest operations.",
              prerequisites: [
                "WSUS has approved this month's updates",
                "Veeam's last nightly backup succeeded for every server",
                "No harvest freeze is in effect (October and November: emergencies only)",
              ],
              steps: [
                "Wednesday after Patch Tuesday: patch the test ring (TEST-* servers) and check the event logs next morning.",
                "Thursday 6 PM: patch file and print servers (FS01, PRINT01).",
                "Friday 6 PM: patch application servers, one at a time: AGV01 (Agvance), CW01 (CompuWeigh), SQL01 last.",
                "Reboot domain controllers on different nights: DC01 Friday, DC02 Saturday.",
              ],
              command: {
                language: "powershell",
                text: "Get-HotFix -ComputerName SQL01 | Sort-Object InstalledOn -Descending | Select-Object -First 5",
              },
              verify: [
                "Every server reports 'Up to date' in WSUS",
                "Agvance and CompuWeigh open at a branch",
                "Nightly Veeam jobs succeed the following night",
              ],
              escalation: escalate("infrastructure"),
            }),
          },
          {
            title: "Server naming and IP plan",
            tags: [["type", "reference"]],
            owner: "km",
            reviewInDays: 200,
            doc: doc(
              p("Every server name says what it does and where it is. IP addresses follow the site's /16."),
              h(2, "Names"),
              table(
                ["Pattern", "Meaning", "Example"],
                [
                  ["<ROLE><NN>", "Production server at Celina", "SQL01, FS01"],
                  ["<SITE>-<ROLE><NN>", "Server at a branch", "CWT-CW01 (Coldwater CompuWeigh)"],
                  ["TEST-<ROLE><NN>", "Test ring", "TEST-SQL01"],
                ],
              ),
              h(2, "Address ranges"),
              table(
                ["Range", "Use"],
                [
                  ["10.10.0.0/16", "Celina: servers 10.10.10.0/24, users 10.10.20.0/22"],
                  ["10.20.0.0/16", "Coldwater"],
                  ["10.30.0.0/24", "vMotion (non-routed)"],
                  ["10.99.0.0/24", "Management interfaces (iDRAC, switches)"],
                ],
              ),
              callout("info", "Reserve addresses in the IPAM sheet before you assign them."),
            ),
          },
        ],
      },
    ],
  },
  {
    shelf: "infrastructure",
    name: "Backups",
    description: "Veeam jobs, offsite copies and restore tests.",
    tags: [["system", "Veeam"]],
    pages: [
      {
        title: "Veeam backup jobs",
        tags: [
          ["type", "overview"],
          ["system", "Veeam"],
        ],
        owner: "km",
        reviewInDays: 60,
        doc: overview({
          summary:
            "Veeam Backup & Replication backs up every VM nightly to the Synology repository, then copies to the offsite repository at Coldwater.",
          components: [
            ["VBR01", "Veeam server and console", "VM, Celina"],
            ["NAS01 (Synology RS3621)", "Primary repository, immutable for 14 days", "Celina data room"],
            ["NAS02", "Offsite copy repository", "Coldwater office"],
          ],
          dependsOn: ["vCenter (VM snapshots)", "The VPN between Celina and Coldwater for offsite copies"],
          owner: "Infrastructure team",
        }),
      },
      {
        title: "Restore a file from a Veeam backup",
        tags: [
          ["type", "runbook"],
          ["system", "Veeam"],
        ],
        owner: "agent",
        reviewInDays: 90,
        doc: runbook({
          purpose: "Bring back a deleted or overwritten file from a server's nightly backup.",
          prerequisites: [
            "The server name, the full path and roughly when the file was last good",
            "Access to the Veeam console on VBR01",
          ],
          steps: [
            "Open the Veeam console → Home → Backups → Disk. Find the server's job.",
            "Right-click the server → Restore guest files → Microsoft Windows.",
            "Pick the restore point from before the file went missing.",
            "Browse to the file, right-click → Restore → Keep (restores next to the current file with a RESTORED- prefix).",
            "Tell the user where the file is; let them rename it.",
          ],
          verify: ["The user confirms it's the right version"],
          escalation: escalate("infrastructure"),
        }),
      },
      {
        title: "Quarterly restore test",
        tags: [
          ["type", "runbook"],
          ["system", "Veeam"],
        ],
        owner: "km",
        reviewInDays: -30,
        doc: runbook({
          purpose: "Prove each quarter that we can restore a full VM and that the restored system works.",
          prerequisites: [
            "The isolated restore network (VLAN 99) on the cluster",
            "A test plan agreed with the application owner",
          ],
          steps: [
            "Instant-recover SQL01 into VLAN 99 with a new name (SQL01-RT).",
            "Start it, sign in with the local admin, and check the Agvance database opens.",
            "Record the time from start to usable in the restore log.",
            "Remove the restored VM.",
          ],
          verify: ["Restore log updated", "Time to usable under 2 hours"],
          escalation: "Report failures at the next IT staff meeting and open a problem ticket.",
        }),
      },
    ],
  },

  // ── Network
  {
    shelf: "network",
    name: "Firewalls and VPN",
    description: "FortiGate firewalls at every site, site-to-site VPN and remote access.",
    tags: [["system", "FortiGate"]],
    chapters: [
      {
        name: "FortiGate",
        pages: [
          {
            title: "FortiGate overview",
            tags: [
              ["type", "overview"],
              ["system", "FortiGate"],
            ],
            owner: "km",
            reviewInDays: 150,
            doc: overview({
              summary:
                "Each site has a FortiGate: a 200F HA pair at Celina, 60F or 80F units at the branches. FortiManager pushes shared policies.",
              components: [
                ["FGT-CEL-01/02", "HA pair, internet and site-to-site hub", "Celina"],
                ["FGT-<site>", "Branch firewall and SD-WAN", "Each branch"],
                ["FortiManager VM", "Central policy and firmware", "Celina cluster"],
              ],
              dependsOn: ["Spectrum fiber (primary), Starlink (backup) at most branches"],
              owner: "Network team",
            }),
          },
          {
            title: "Add a firewall rule",
            tags: [
              ["type", "runbook"],
              ["system", "FortiGate"],
            ],
            owner: "agent",
            reviewInDays: 75,
            doc: runbook({
              purpose: "Allow new traffic through the FortiGate in a way that's documented and easy to remove later.",
              prerequisites: [
                "An approved change with source, destination, port and a business reason",
                "FortiManager access",
              ],
              warning:
                "Never use 'all' as a service on an inbound rule. Inbound rules need the security team's approval.",
              steps: [
                "In FortiManager, open the site's policy package.",
                "Create address objects for new hosts (name them like SRV-SQL01).",
                "Add the policy above the deny rules. Put the change ticket number in the comment.",
                "Install the policy package to the device.",
                "Test with the requester.",
              ],
              verify: ["Traffic shows in FortiView with the new policy ID", "The change ticket has the policy ID"],
              escalation: escalate("network"),
            }),
          },
          {
            title: "Known error: branch loses internet after a firmware upgrade",
            tags: [
              ["type", "known-error"],
              ["system", "FortiGate"],
            ],
            owner: "agent",
            reviewInDays: 30,
            doc: knownError({
              symptoms: ["After upgrading a 60F to 7.4.x, the branch has no internet", "Site-to-site VPN stays up"],
              cause:
                "The SD-WAN health-check server was the old Fortinet DNS address, which no longer answers ping, so both WAN links were marked dead.",
              workaround: "Temporarily set the default route to the Spectrum gateway directly.",
              fix: [
                "Network → SD-WAN → Performance SLA: change the target to 1.1.1.1 and 8.8.8.8.",
                "Remove the temporary static route.",
              ],
              command: { language: "bash", text: "diagnose sys sdwan health-check status" },
            }),
          },
        ],
      },
      {
        name: "Remote access",
        pages: [
          {
            title: "Set up FortiClient VPN on a laptop",
            tags: [
              ["type", "how-to"],
              ["system", "FortiClient"],
            ],
            owner: "agent",
            reviewInDays: 100,
            doc: howTo({
              intro: "Staff who work from home or the road use FortiClient to reach file shares and Agvance.",
              steps: [
                "Install FortiClient VPN from Company Portal (Intune).",
                "Open FortiClient → Configure VPN → SSL-VPN. Name: Mercer Landmark. Remote gateway: vpn.mercerlandmark.example.com, port 443.",
                "Tick 'Enable Single Sign On (SSO) for VPN Tunnel'.",
                "Connect, then sign in with your Microsoft account and approve the MFA prompt.",
              ],
              tip: "If you're on a hotel or guest network that blocks VPNs, try your phone's hotspot.",
              trouble: [
                ["'Credential or SSLVPN configuration is wrong'", "Make sure SSO is ticked; don't type a password."],
                [
                  "Connects but file shares don't open",
                  "Restart the laptop while connected so drive mappings refresh.",
                ],
              ],
            }),
          },
        ],
      },
    ],
  },
  {
    shelf: "network",
    name: "Site networks",
    description: "Switching, Wi-Fi and WAN at each location.",
    tags: [["system", "Meraki"]],
    pages: [
      {
        title: "Site network standard",
        tags: [
          ["type", "reference"],
          ["system", "Meraki"],
        ],
        owner: "km",
        reviewInDays: 180,
        doc: doc(
          p("Every location is built the same way so any agent can troubleshoot any site."),
          table(
            ["VLAN", "Name", "Use"],
            [
              ["10", "Servers", "Celina only"],
              ["20", "Users", "Wired desktops and docked laptops"],
              ["40", "Scale house", "CompuWeigh PCs, scale indicators, ticket printers"],
              ["50", "Voice", "Cisco IP phones"],
              ["60", "Guest", "Internet only, captive portal"],
              ["99", "Management", "Switches, APs, iDRAC"],
            ],
          ),
          callout("warning", "The scale house VLAN must never route to Guest. Scale tickets are legal records."),
        ),
      },
      {
        title: "Replace a failed Meraki switch",
        tags: [
          ["type", "runbook"],
          ["system", "Meraki"],
        ],
        owner: "agent",
        reviewInDays: 140,
        doc: runbook({
          purpose: "Swap a dead switch with a spare and bring back the same configuration.",
          prerequisites: [
            "A spare of the same model from the Celina storeroom",
            "Meraki dashboard admin",
            "The failed switch's serial number",
          ],
          steps: [
            "In the dashboard, open Organization → Inventory → claim the spare's serial and add it to the site network.",
            "Open the failed switch → Clone: choose the new switch so it copies port settings.",
            "Physically swap the switch, moving cables port for port (photograph the old one first).",
            "Wait for it to come online and download its config (about 10 minutes).",
            "Start an RMA for the failed unit from the dashboard.",
          ],
          verify: ["All APs and phones at the site are online", "Scale house PCs reach CompuWeigh"],
          escalation: escalate("network"),
        }),
      },
      {
        title: "Wi-Fi networks and who uses them",
        tags: [["type", "reference"]],
        owner: "km",
        reviewInDays: 90,
        doc: doc(
          table(
            ["SSID", "Who", "How they sign in"],
            [
              ["ML-Staff", "Company laptops and phones", "Certificate (Intune pushes it)"],
              ["ML-Scale", "Scale house tablets", "WPA2 key, rotated each harvest"],
              ["ML-Guest", "Visitors and growers", "Captive portal, 8-hour pass"],
            ],
          ),
          p("Growers waiting in the scale line often ask for Wi-Fi: point them to ML-Guest."),
        ),
      },
    ],
  },

  // ── Applications
  {
    shelf: "applications",
    name: "Agvance",
    description: "Agvance accounting, agronomy and grain modules.",
    tags: [["system", "Agvance"]],
    pages: [
      {
        title: "Agvance overview",
        tags: [
          ["type", "overview"],
          ["system", "Agvance"],
        ],
        owner: "km",
        reviewInDays: 110,
        doc: overview({
          summary:
            "Agvance (SSI) runs accounting, grain settlements, agronomy blending and patronage. Users connect through RemoteApp from the AGV01 session host.",
          components: [
            ["AGV01", "RemoteApp session host", "VM, Celina"],
            ["SQL01", "Agvance databases (SQL Server 2022)", "VM, Celina"],
            ["SSI support portal", "Vendor tickets and updates", "SaaS"],
          ],
          dependsOn: ["SQL01", "File share \\\\FS01\\Agvance for reports", "VPN for branches"],
          owner: "Applications team, with Accounting as the business owner",
        }),
      },
      {
        title: "Install an Agvance update",
        tags: [
          ["type", "runbook"],
          ["system", "Agvance"],
        ],
        owner: "agent",
        reviewInDays: 25,
        doc: runbook({
          purpose: "Apply SSI's monthly Agvance update to the session host and database.",
          prerequisites: [
            "Release notes read; any database conversion noted",
            "A full SQL01 backup from the same day",
            "Everyone signed out (send the notice the day before)",
          ],
          steps: [
            "Disable new RemoteApp sign-ins on AGV01: Server Manager → Remote Desktop Services → Collections → Allow new connections: No.",
            "Run the update package from \\\\FS01\\Installs\\Agvance\\<version> as administrator.",
            "If the release notes call for it, run the database conversion from Agvance → Admin → Convert.",
            "Re-enable sign-ins and have Accounting test a settlement.",
          ],
          verify: ["Help → About shows the new version", "A test grain settlement prints"],
          rollback: [
            "Restore SQL01's backup from before the update and reinstall the previous version from the Installs share.",
          ],
          escalation: "Call SSI support (contacts in the SSI vendor profile) if the conversion fails.",
        }),
      },
      {
        title: "Known error: 'Unable to connect to database' at a branch",
        tags: [
          ["type", "known-error"],
          ["system", "Agvance"],
        ],
        owner: "agent",
        reviewInDays: 60,
        doc: knownError({
          symptoms: ["Agvance opens, then shows 'Unable to connect to database'", "Only at one branch; Celina is fine"],
          cause: "The branch's site-to-site VPN is down or flapping, so RemoteApp can't reach SQL01.",
          workaround:
            "Users at the branch can use FortiClient from their laptops to connect through the internet instead.",
          fix: [
            "Check the VPN in FortiManager → VPN monitor.",
            "If it's down, follow the FortiGate known errors; if the ISP is down, call Spectrum.",
          ],
          related: [
            "See ",
            { text: "FortiGate overview", href: "/books/firewalls-and-vpn/page/fortigate-overview" },
            ".",
          ],
        }),
      },
    ],
  },
  {
    shelf: "applications",
    name: "Scale house systems",
    description: "CompuWeigh, scale indicators and ticket printers at every elevator.",
    tags: [["system", "CompuWeigh"]],
    pages: [
      {
        title: "Scale house overview",
        tags: [
          ["type", "overview"],
          ["system", "CompuWeigh"],
        ],
        owner: "km",
        reviewInDays: 45,
        doc: overview({
          summary:
            "Each elevator's scale house has a CompuWeigh PC wired to the truck scale indicator, a ticket printer and a driver kiosk. Tickets sync to Agvance every five minutes.",
          components: [
            ["<SITE>-CW01", "CompuWeigh workstation", "Scale house"],
            ["Rice Lake 920i", "Scale indicator (serial to the PC)", "Scale house"],
            ["Epson TM-U590", "Ticket printer", "Scale house"],
            ["CW01 (Celina)", "CompuWeigh sync service", "VM, Celina"],
          ],
          dependsOn: ["Scale house VLAN 40", "Agvance (ticket import)"],
          owner: "Applications team; the elevator manager is the business owner",
          hours: "Harvest (Sept to Nov): 6 AM to midnight, seven days",
        }),
      },
      {
        title: "Restart CompuWeigh",
        tags: [
          ["type", "runbook"],
          ["system", "CompuWeigh"],
        ],
        owner: "agent",
        reviewInDays: 15,
        doc: runbook({
          purpose: "The first thing to try when the scale house PC stops reading weights or printing tickets.",
          when: "the weight display freezes, tickets print blank weights, or CompuWeigh shows 'Indicator not responding'.",
          prerequisites: [
            "Ask the scale operator to finish or void the current ticket",
            "Remote access to the scale house PC (or someone on site)",
          ],
          warning:
            "Only restart between trucks. Restarting mid-weigh loses the inbound weight and the truck has to weigh again.",
          steps: [
            "Close CompuWeigh normally (File → Exit). If it won't close, end CW.exe in Task Manager.",
            "Restart the CompuWeigh Scale service (command below).",
            "Open CompuWeigh and check the live weight changes when someone steps on the scale.",
            "Print a test ticket from Tools → Test Print.",
          ],
          command: {
            language: "powershell",
            text: "Get-Service -Name 'CompuWeigh*' | Restart-Service -Force\nGet-Service -Name 'CompuWeigh*'",
          },
          verify: ["Live weight updates", "Test ticket prints with a weight", "The next real truck weighs normally"],
          rollback: [
            "If the indicator still doesn't respond, power-cycle the Rice Lake indicator, then restart the service again.",
          ],
          escalation: escalate("applications"),
        }),
      },
      {
        title: "Known error: tickets print blank weights",
        tags: [
          ["type", "known-error"],
          ["system", "CompuWeigh"],
        ],
        owner: "agent",
        reviewInDays: -5,
        doc: knownError({
          symptoms: ["Tickets print, but the gross/tare fields are blank", "The live weight on screen looks fine"],
          cause:
            "The printer driver was updated by Windows Update and reset the paper size, so CompuWeigh's ticket template prints the weight fields off the page.",
          workaround: "Print the ticket again from History after fixing the paper size; the weights are saved.",
          fix: [
            "Devices and Printers → Epson TM-U590 → Printing preferences → Paper size: CW Ticket (3.5 x 7).",
            "Block driver updates for the printer with the Intune policy 'Scale house: no driver updates'.",
          ],
          related: [
            "See ",
            { text: "Restart CompuWeigh", href: "/books/scale-house-systems/page/restart-compuweigh" },
            ".",
          ],
        }),
      },
      {
        title: "Harvest readiness checklist",
        tags: [
          ["type", "checklist"],
          ["system", "CompuWeigh"],
        ],
        owner: "km",
        reviewInDays: 240,
        doc: doc(p("Run this at every elevator in August, before harvest starts."), {
          type: "taskList",
          content: [
            "Scale certified by the state inspector this year",
            "CompuWeigh on the current version",
            "Spare ticket printer and two boxes of ticket stock on site",
            "UPS battery tested (runtime over 20 minutes)",
            "Starlink backup tested: unplug Spectrum, weigh a test truck",
            "ML-Scale Wi-Fi key rotated and given to the elevator manager",
          ].map((t) => ({ type: "taskItem", attrs: { checked: false }, content: [p(t)] })),
        }),
      },
    ],
  },
  {
    shelf: "applications",
    name: "Microsoft 365",
    description: "Exchange Online, Teams, SharePoint and OneDrive.",
    tags: [["system", "Microsoft 365"]],
    pages: [
      {
        title: "Create a shared mailbox",
        tags: [
          ["type", "runbook"],
          ["system", "Exchange Online"],
        ],
        owner: "agent",
        reviewInDays: 80,
        doc: runbook({
          purpose: "Set up a shared mailbox for a team (e.g. grainsales@).",
          prerequisites: ["Exchange admin role", "The manager's approval in the ticket, with the list of members"],
          steps: [
            "Exchange admin center → Recipients → Mailboxes → Add a shared mailbox.",
            "Name it after the team; the address is lowercase with no spaces.",
            "Add members with Full Access and Send As.",
            "Tell the members it appears in Outlook within an hour.",
          ],
          command: {
            language: "powershell",
            text: "Add-MailboxPermission -Identity grainsales -User jdoe -AccessRights FullAccess -AutoMapping $true",
          },
          verify: ["A member sends a test email as the shared mailbox"],
          escalation: escalate("applications"),
        }),
      },
      {
        title: "Recover a deleted OneDrive file",
        tags: [
          ["type", "how-to"],
          ["system", "OneDrive"],
        ],
        owner: "agent",
        reviewInDays: 160,
        doc: howTo({
          intro: "Deleted files stay in the OneDrive recycle bin for 93 days.",
          steps: [
            "Go to onedrive.com and sign in.",
            "Select Recycle bin on the left.",
            "Select the file and choose Restore.",
          ],
          tip: "If it's not there, an admin can restore the whole OneDrive to an earlier time. Open a ticket.",
        }),
      },
      {
        title: "Teams phone and meeting rooms",
        tags: [
          ["type", "overview"],
          ["system", "Teams"],
        ],
        owner: "km",
        reviewInDays: 130,
        doc: overview({
          summary:
            "Office staff use Teams for chat and meetings. Desk phones are still Cisco IP phones; conference rooms have Teams Rooms on Logitech kits.",
          components: [
            ["Teams Rooms", "Board room and two conference rooms in Celina", "Logitech Rally Bar"],
            ["Cisco IP phones", "Desk phones at every site", "Voice VLAN 50"],
          ],
          dependsOn: ["Microsoft 365 E3 licences", "Teams Rooms Pro licences"],
          owner: "Applications team",
        }),
      },
    ],
  },

  // ── Security
  {
    shelf: "security",
    name: "Security operations",
    description: "Incident response, admin access and anything that needs care.",
    restrictToGroup: "IT-Security",
    pages: [
      {
        title: "Security incident first steps",
        tags: [["type", "runbook"]],
        owner: "km",
        reviewInDays: 60,
        doc: runbook({
          purpose:
            "What to do in the first hour when you suspect a compromise (ransomware, a stolen account, a malicious email that people clicked).",
          prerequisites: ["Don't power off affected machines: isolate them", "Start a timeline in the incident ticket"],
          warning:
            "Don't discuss a suspected incident in Teams or email if the account may be compromised. Use your phone.",
          steps: [
            "Isolate the device from Bitdefender GravityZone (Network → Isolate).",
            "Disable the user's account in Entra ID and revoke sessions.",
            "Call the IT manager and the security lead.",
            "If ransomware is suspected, disconnect the site's FortiGate WAN until the scope is known.",
            "Contact the cyber insurance hotline (in the insurance vendor profile) before paying anyone or wiping anything.",
          ],
          verify: ["The device shows Isolated", "Sign-in logs show no new sessions for the user"],
          escalation:
            "The IT manager decides when to involve law enforcement and the insurer's incident response firm.",
        }),
      },
      {
        title: "Break-glass and admin accounts",
        tags: [["type", "reference"]],
        owner: "km",
        reviewInDays: 30,
        sensitive: true,
        doc: doc(
          callout("danger", "Sensitive: don't copy this page into tickets or email."),
          p(
            "Two cloud-only break-glass accounts exist for when Entra ID sign-in or MFA is broken. Their passwords are split in two halves, each in a different safe.",
          ),
          table(
            ["Account", "Where the password is", "Used for"],
            [
              [
                "bg-admin1@…onmicrosoft.com",
                "Half in the Celina safe, half in the Coldwater safe",
                "Entra ID emergencies",
              ],
              [
                "IT Hub break-glass",
                "Password manager vault 'IT Hub BG', TOTP on the IT manager's phone",
                "IT Hub when Entra ID is down",
              ],
            ],
          ),
          p("Any use triggers an alert to the IT manager. Rotate the passwords afterwards."),
        ),
      },
      {
        title: "Phishing email response",
        tags: [["type", "runbook"]],
        owner: "agent",
        reviewInDays: 70,
        doc: runbook({
          purpose: "Handle a reported phishing email so it's removed from every mailbox.",
          prerequisites: ["The reported message (from the Report button or forwarded as an attachment)"],
          steps: [
            "Open Microsoft Defender → Email & collaboration → Explorer and search for the sender or subject.",
            "Select every copy → Take action → Soft delete.",
            "Block the sender in Tenant Allow/Block Lists.",
            "Check whether anyone clicked (Explorer → URL clicks). If someone entered a password, reset it and revoke sessions.",
          ],
          verify: ["No copies left in mailboxes", "The reporter got a thank-you reply"],
          escalation: "If anyone entered credentials, follow Security incident first steps.",
        }),
      },
    ],
  },
  {
    shelf: "security",
    name: "Identity and access",
    description: "Accounts, MFA and access requests.",
    tags: [["system", "Entra ID"]],
    pages: [
      {
        title: "New employee account setup",
        tags: [
          ["type", "runbook"],
          ["system", "Entra ID"],
        ],
        owner: "agent",
        reviewInDays: 35,
        doc: runbook({
          purpose: "Create everything a new employee needs on day one.",
          prerequisites: [
            "HR's new-hire form: name, title, site, manager, start date",
            "The licence type (office or field)",
          ],
          steps: [
            "Create the user in Active Directory in the site's OU (it syncs to Entra ID within 30 minutes).",
            "Add the licence group (LIC-M365-E3 or LIC-M365-F3).",
            "Add the department groups listed on the form.",
            "Assign a laptop in Intune (Autopilot) or a shared device for field staff.",
            "Email the manager the temporary password and the first sign-in instructions.",
          ],
          verify: ["The user signs in and sets up MFA on day one", "Agvance access requested if the form asks for it"],
          escalation: escalate("applications"),
        }),
      },
      {
        title: "Reset MFA for a user",
        tags: [
          ["type", "how-to"],
          ["system", "Entra ID"],
        ],
        owner: "agent",
        reviewInDays: 55,
        doc: howTo({
          intro: "When someone gets a new phone and can't approve sign-ins.",
          steps: [
            "Verify the caller: call them back on the number in the directory, or confirm with their manager.",
            "Entra admin center → Users → the user → Authentication methods → Require re-register multifactor authentication.",
            "Tell them to sign in at aka.ms/mysecurityinfo and add the Authenticator app again.",
          ],
          tip: "Never reset MFA based on an email or Teams message alone.",
        }),
      },
    ],
  },

  // ── Runbooks & DR
  {
    shelf: "runbooks-and-dr",
    name: "Disaster recovery",
    description: "What we do when a site or the data room is down.",
    pages: [
      {
        title: "IT on-call and escalation",
        tags: [["type", "reference"]],
        owner: "km",
        reviewInDays: 14,
        doc: doc(
          p("One person is on call each week (Monday 8 AM to Monday 8 AM). The rota is in the IT Teams channel."),
          h(2, "Escalation"),
          table(
            ["Level", "Who", "When"],
            [
              ["1", "On-call agent (555-0142, forwards to their phone)", "Any outage reported out of hours"],
              [
                "2",
                "Team lead for the area (infrastructure, network, applications)",
                "Not fixed in 30 minutes, or more than one site affected",
              ],
              ["3", "IT manager", "Scale houses down during harvest, any security incident, or anything over 2 hours"],
            ],
          ),
          callout(
            "warning",
            "During harvest, a scale house that can't weigh trucks is a level 3 incident immediately.",
          ),
        ),
      },
      {
        title: "Celina data room outage",
        tags: [["type", "runbook"]],
        owner: "km",
        reviewInDays: 90,
        doc: runbook({
          purpose: "Keep the business running when the Celina data room (cluster, SQL, file servers) is down.",
          when: "the cluster is unreachable, there's a power or cooling failure in the data room, or the building is inaccessible.",
          prerequisites: [
            "The DR binder (printed copy in the Coldwater office)",
            "Veeam replicas at Coldwater are current (checked nightly)",
          ],
          steps: [
            "Call the IT manager: they declare the disaster and own communications.",
            "Fail over SQL01, AGV01 and CW01 to the Coldwater replicas from the Veeam console at Coldwater (Replicas → Failover now).",
            "Update the DNS records for sql01, agv01 and cw01 to the Coldwater addresses (TTL is 5 minutes).",
            "Tell the elevators to keep weighing: CompuWeigh queues tickets locally if the sync server is unreachable.",
            "Post status updates in the IT Teams channel every hour.",
          ],
          verify: ["Agvance opens at a branch", "CompuWeigh tickets sync", "Email is unaffected (cloud)"],
          escalation: "The IT manager decides on failback once Celina is stable for 24 hours.",
        }),
      },
      {
        title: "Branch internet outage",
        tags: [["type", "runbook"]],
        owner: "agent",
        reviewInDays: 40,
        doc: runbook({
          purpose: "Get a branch working when its fiber is down.",
          prerequisites: ["Most branches have Starlink as a backup WAN; check the site list"],
          steps: [
            "Check the FortiGate: if SD-WAN already moved to Starlink, the site is just slower. Tell the branch.",
            "If there's no Starlink, a cellular hotspot from the IT kit can carry the scale house only.",
            "Open a ticket with Spectrum (contact in the vendor profile) and note the ticket number.",
          ],
          verify: ["The branch can reach Agvance and CompuWeigh sync"],
          escalation: escalate("network"),
        }),
      },
      {
        title: "Emergency contacts summary",
        tags: [["type", "reference"]],
        owner: "km",
        reviewInDays: 10,
        doc: doc(
          p("The short version of who to call. Details are in each vendor profile."),
          ul([
            "Spectrum Enterprise (fiber): 555-0101",
            "SSI (Agvance): 555-0123",
            "CompuWeigh support: 555-0135",
            "Dell ProSupport (servers): 555-0150",
            "Cyber insurance hotline: 555-0199",
          ]),
        ),
      },
    ],
  },

  // ── Vendors & Contracts
  {
    shelf: "vendors-and-contracts",
    name: "Vendor profiles",
    description: "Who we buy from, contract terms and how to get support.",
    pages: [
      {
        title: "Spectrum Enterprise",
        tags: [
          ["type", "vendor"],
          ["system", "Spectrum fiber"],
        ],
        owner: "km",
        reviewInDays: 180,
        doc: vendor({
          what: "Fiber internet at Celina and seven branches (500 Mbps to 1 Gbps).",
          contract: [
            ["Account", "8350-0000-1111"],
            ["Term", "36 months, renews March 2028"],
            ["SLA", "4-hour response, 99.9% availability"],
          ],
          contacts: [
            ["Pat Jordan", "Account manager", "555-0102", "pjordan@spectrum.example.com"],
            ["Enterprise support", "24/7 NOC", "555-0101", "support@spectrum.example.com"],
          ],
          support: "Call the NOC with the circuit ID (on the label on the demarc box). Ask for a ticket number.",
          notes: ["Circuit IDs for every site are in the Site network standard page."],
        }),
      },
      {
        title: "SSI (Agvance)",
        tags: [
          ["type", "vendor"],
          ["system", "Agvance"],
        ],
        owner: "km",
        reviewInDays: 150,
        doc: vendor({
          what: "Agvance software, annual maintenance and support.",
          contract: [
            ["Customer number", "ML-4471"],
            ["Maintenance", "Annual, renews July 1"],
            ["Support hours", "7 AM to 6 PM Central, extended during harvest"],
          ],
          contacts: [
            ["Support desk", "Tier 1", "555-0123", "support@ssi.example.com"],
            ["Jamie Lee", "Account rep", "555-0124", "jlee@ssi.example.com"],
          ],
          support: "Open tickets in the SSI portal. Call for anything blocking settlements.",
        }),
      },
      {
        title: "CompuWeigh",
        tags: [
          ["type", "vendor"],
          ["system", "CompuWeigh"],
        ],
        owner: "km",
        reviewInDays: 120,
        doc: vendor({
          what: "Scale house software and indicator integration.",
          contract: [
            ["Licences", "11 sites"],
            ["Support", "Included with annual maintenance"],
          ],
          contacts: [["Support", "Scale software", "555-0135", "help@compuweigh.example.com"]],
          support: "Have the site's licence key ready (on the About screen).",
        }),
      },
      {
        title: "Dell ProSupport",
        tags: [
          ["type", "vendor"],
          ["system", "Dell PowerEdge"],
        ],
        owner: "km",
        reviewInDays: 200,
        doc: vendor({
          what: "Hardware support for the PowerEdge hosts and PowerStore array.",
          contract: [
            ["Level", "ProSupport Plus, 4-hour mission critical"],
            ["Expires", "June 2029"],
          ],
          contacts: [["ProSupport", "24/7", "555-0150", "prosupport@dell.example.com"]],
          support: "Have the service tag ready. SupportAssist opens most cases on its own.",
        }),
      },
      {
        title: "Cyber insurance",
        tags: [["type", "vendor"]],
        owner: "km",
        reviewInDays: 60,
        sensitive: true,
        doc: vendor({
          what: "Cyber liability policy, including incident response services.",
          contract: [
            ["Policy", "CY-2026-008812"],
            ["Retention", "$25,000"],
            ["Renewal", "January 1"],
          ],
          contacts: [["Breach hotline", "24/7 incident response", "555-0199", "claims@insurer.example.com"]],
          support: "Call the hotline before engaging any outside responder: the policy requires their panel firms.",
          notes: ["The policy questionnaire asks about MFA, backups and EDR; keep those pages current."],
        }),
      },
    ],
  },

  // ── Employee Help (visible to everyone)
  {
    shelf: "employee-help",
    name: "Getting started",
    description: "Your first week with IT at Mercer Landmark.",
    pages: [
      {
        title: "Sign in for the first time",
        tags: [
          ["type", "how-to"],
          ["audience", "everyone"],
        ],
        owner: "agent",
        reviewInDays: 90,
        doc: howTo({
          intro: "Your manager gives you a temporary password on your first day.",
          steps: [
            "On your laptop, sign in with your email address and the temporary password.",
            "Choose a new password (at least 14 characters; a short sentence works well).",
            "Install Microsoft Authenticator on your phone when asked, and scan the QR code.",
            "Open Outlook and Teams; they sign in on their own.",
          ],
          tip: "Never share your password or approve a sign-in you didn't start. IT will never ask for your password.",
        }),
      },
      {
        title: "Reset your password",
        tags: [
          ["type", "how-to"],
          ["audience", "everyone"],
        ],
        owner: "agent",
        reviewInDays: 120,
        doc: howTo({
          intro: "You can reset your own password any time, from any device.",
          steps: [
            "Go to passwordreset.microsoftonline.com.",
            "Enter your email and the characters shown.",
            "Approve the prompt in Microsoft Authenticator, then choose a new password.",
          ],
          trouble: [["'Your account is locked'", "Wait 15 minutes, then try again, or call the help desk."]],
        }),
      },
      {
        title: "Connect to Wi-Fi at any location",
        tags: [
          ["type", "how-to"],
          ["audience", "everyone"],
        ],
        owner: "agent",
        reviewInDays: 100,
        doc: howTo({
          intro: "Company laptops and phones join ML-Staff automatically. Personal phones use ML-Guest.",
          steps: ["Choose ML-Guest.", "Accept the terms on the page that opens.", "You're connected for 8 hours."],
        }),
      },
    ],
  },
  {
    shelf: "employee-help",
    name: "Printing and phones",
    description: "Printers, scanners and desk phones.",
    pages: [
      {
        title: "Add a printer",
        tags: [
          ["type", "how-to"],
          ["audience", "everyone"],
        ],
        owner: "agent",
        reviewInDays: 140,
        doc: howTo({
          intro: "Printers are named after their location, like CEL-Front-Office.",
          steps: [
            "Open Settings → Bluetooth & devices → Printers & scanners.",
            "Select Add device and wait for the list.",
            "Choose the printer nearest you, then Add device.",
          ],
          trouble: [["The printer isn't listed", "Type \\\\PRINT01 in File Explorer and double-click the printer."]],
        }),
      },
      {
        title: "Scan to email",
        tags: [
          ["type", "how-to"],
          ["audience", "everyone"],
        ],
        owner: "agent",
        reviewInDays: -3,
        doc: howTo({
          intro: "Every multifunction printer can email a scan to you.",
          steps: [
            "Tap Scan on the printer's screen.",
            "Tap Email, then Me (it uses your badge).",
            "Place the pages face up in the feeder and press Start.",
          ],
        }),
      },
      {
        title: "Set up voicemail on your desk phone",
        tags: [
          ["type", "how-to"],
          ["audience", "everyone"],
        ],
        owner: "agent",
        reviewInDays: 170,
        doc: howTo({
          intro: "Voicemail PINs start as the last four digits of your extension.",
          steps: [
            "Press the Messages button.",
            "Enter the PIN, then follow the prompts to record your name and greeting.",
            "Choose a new PIN.",
          ],
        }),
      },
    ],
  },
];

/** More pages, added to the books above by name (keeps the structure readable). */
const EXTRA: Array<{ book: string; chapter?: string; page: DemoPage }> = [
  {
    book: "Servers and virtualization",
    chapter: "Windows servers",
    page: {
      title: "Known error: server disk space alert on C:",
      tags: [
        ["type", "known-error"],
        ["system", "Windows Server"],
      ],
      owner: "agent",
      reviewInDays: 50,
      doc: knownError({
        symptoms: ["SolarWinds alert 'Volume C: below 10% free'", "Usually on AGV01 or the print server"],
        cause: "User profile caches and Windows Update leftovers grow on the RemoteApp and print servers.",
        workaround: "Free a few GB straight away with Disk Cleanup (System files).",
        fix: [
          "Run the cleanup script below as administrator.",
          "If it's still under 15%, extend the disk in vCenter by 20 GB and extend C: in Disk Management.",
        ],
        command: {
          language: "powershell",
          text: "Dism.exe /Online /Cleanup-Image /StartComponentCleanup\nRemove-Item C:\\Windows\\Temp\\* -Recurse -Force -ErrorAction SilentlyContinue",
        },
      }),
    },
  },
  {
    book: "Servers and virtualization",
    chapter: "Windows servers",
    page: {
      title: "Decommission a server",
      tags: [
        ["type", "runbook"],
        ["system", "Windows Server"],
      ],
      owner: "km",
      reviewInDays: 210,
      doc: runbook({
        purpose: "Retire a server cleanly so nothing still depends on it.",
        prerequisites: ["An approved change", "The application owner confirms nothing uses it"],
        steps: [
          "Shut the VM down (don't delete it) and wait two weeks for anyone to complain.",
          "Remove it from Veeam jobs, SolarWinds and WSUS.",
          "Delete the computer object in Active Directory and its DNS records.",
          "Delete the VM, then update the IPAM sheet.",
        ],
        verify: ["No monitoring alerts mention it", "Its name is free in IPAM"],
        escalation: "Ask the team lead before deleting anything with data on it.",
      }),
    },
  },
  {
    book: "Backups",
    page: {
      title: "Known error: Veeam job fails with 'Failed to create VM snapshot'",
      tags: [
        ["type", "known-error"],
        ["system", "Veeam"],
      ],
      owner: "agent",
      reviewInDays: 40,
      doc: knownError({
        symptoms: [
          "The nightly job emails a failure for one VM",
          "The VM shows 'Virtual machine disks consolidation is needed'",
        ],
        cause: "An earlier snapshot wasn't removed, usually after a host lost storage briefly.",
        workaround: "Run that VM's backup again by hand after consolidating.",
        fix: [
          "In vCenter, right-click the VM → Snapshots → Consolidate.",
          "Retry the job for that VM from the Veeam console.",
        ],
      }),
    },
  },
  {
    book: "Firewalls and VPN",
    chapter: "Remote access",
    page: {
      title: "Known error: FortiClient stuck at 98%",
      tags: [
        ["type", "known-error"],
        ["system", "FortiClient"],
      ],
      owner: "agent",
      reviewInDays: 65,
      doc: knownError({
        symptoms: ["FortiClient sits at 'Connecting… 98%' then drops", "Happens on some home networks only"],
        cause: "The home router uses the same 10.10.x.x range as Celina, so routes collide.",
        workaround: "Connect through a phone hotspot for now.",
        fix: ["Ask the user to change their home router's LAN range to 192.168.50.0/24 (most routers: LAN settings)."],
      }),
    },
  },
  {
    book: "Firewalls and VPN",
    chapter: "FortiGate",
    page: {
      title: "Site-to-site VPN overview",
      tags: [
        ["type", "overview"],
        ["system", "FortiGate"],
      ],
      owner: "km",
      reviewInDays: 160,
      doc: overview({
        summary:
          "Every branch connects to Celina with an IPsec tunnel over its primary internet link, and a second tunnel over Starlink when the branch has it.",
        components: [
          ["Hub", "FGT-CEL HA pair", "Celina"],
          ["Spokes", "Branch FortiGates, SD-WAN picks the best tunnel", "Branches"],
        ],
        dependsOn: ["ISP links at each site", "FortiManager templates for new branches"],
        owner: "Network team",
      }),
    },
  },
  {
    book: "Site networks",
    page: {
      title: "Add a wireless access point",
      tags: [
        ["type", "runbook"],
        ["system", "Meraki"],
      ],
      owner: "agent",
      reviewInDays: 95,
      doc: runbook({
        purpose: "Extend Wi-Fi coverage, for example to a new office or a grain bin control room.",
        prerequisites: ["An MR46 from stock", "A PoE switch port on the management VLAN"],
        steps: [
          "Claim the AP in the dashboard and add it to the site network.",
          "Name it <SITE>-AP-<location>, and add the 'staff' and 'guest' tags.",
          "Mount it and patch it to a PoE port set to the AP port profile.",
          "Wait for it to show online and pick up its config.",
        ],
        verify: ["Clients connect on ML-Staff and ML-Guest in the new area"],
        escalation: escalate("network"),
      }),
    },
  },
  {
    book: "Agvance",
    page: {
      title: "Give a user access to Agvance",
      tags: [
        ["type", "runbook"],
        ["system", "Agvance"],
      ],
      owner: "agent",
      reviewInDays: 85,
      doc: runbook({
        purpose: "Set up Agvance for a new employee in accounting, grain or agronomy.",
        prerequisites: ["The manager's request saying which modules and locations"],
        steps: [
          "Add the user to the AD group APP-Agvance (gives the RemoteApp icon).",
          "In Agvance → Admin → Users, create the user with the same username as Windows.",
          "Copy security from a co-worker in the same role, then adjust locations.",
          "Ask the user to sign out of Windows and back in to see the icon.",
        ],
        verify: ["The user opens Agvance and sees their location"],
        escalation: escalate("applications"),
      }),
    },
  },
  {
    book: "Agvance",
    page: {
      title: "Month-end close: before and after",
      tags: [
        ["type", "checklist"],
        ["system", "Agvance"],
      ],
      owner: "km",
      reviewInDays: -20,
      doc: doc(
        p("Accounting closes the month in Agvance on the first business day. IT's part:"),
        h(2, "Before"),
        {
          type: "taskList",
          content: ["Take an extra SQL01 backup labelled MONTHEND", "Check no Agvance update is scheduled"].map(
            (t) => ({
              type: "taskItem",
              attrs: { checked: false },
              content: [p(t)],
            }),
          ),
        },
        h(2, "After"),
        {
          type: "taskList",
          content: ["Confirm the close finished (Accounting emails IT)", "Keep the MONTHEND backup for 13 months"].map(
            (t) => ({
              type: "taskItem",
              attrs: { checked: false },
              content: [p(t)],
            }),
          ),
        },
      ),
    },
  },
  {
    book: "Scale house systems",
    page: {
      title: "Replace a ticket printer",
      tags: [
        ["type", "runbook"],
        ["system", "CompuWeigh"],
      ],
      owner: "agent",
      reviewInDays: 70,
      doc: runbook({
        purpose: "Swap a failed Epson ticket printer at a scale house.",
        prerequisites: ["The spare printer from the scale house cabinet", "A box of ticket stock"],
        steps: [
          "Unplug the old printer and connect the spare to the same USB port.",
          "Set the paper size to CW Ticket (3.5 x 7) in Printing preferences.",
          "In CompuWeigh → Setup → Printers, select the new printer.",
          "Print a test ticket, then ship the failed unit to Celina for repair.",
        ],
        verify: ["A test ticket prints with the logo and weights"],
        escalation: escalate("applications"),
      }),
    },
  },
  {
    book: "Microsoft 365",
    page: {
      title: "Known error: Outlook keeps asking for a password",
      tags: [
        ["type", "known-error"],
        ["system", "Outlook"],
      ],
      owner: "agent",
      reviewInDays: 45,
      doc: knownError({
        symptoms: ["Outlook shows 'Need password' every few minutes", "Usually after a password change"],
        cause: "Old credentials cached in Windows Credential Manager.",
        workaround: "Use Outlook on the web (outlook.office.com) for now.",
        fix: [
          "Close Outlook. Open Credential Manager → Windows Credentials.",
          "Remove every entry that starts with MicrosoftOffice16_Data.",
          "Open Outlook and sign in once.",
        ],
      }),
    },
  },
  {
    book: "Microsoft 365",
    page: {
      title: "Set up work email on a phone",
      tags: [
        ["type", "how-to"],
        ["audience", "everyone"],
        ["system", "Outlook"],
      ],
      owner: "agent",
      reviewInDays: 150,
      doc: howTo({
        intro: "Company email on phones uses the Outlook app (not the built-in mail app).",
        steps: [
          "Install Microsoft Outlook from the App Store or Google Play.",
          "Open it and enter your work email address.",
          "Approve the sign-in in Microsoft Authenticator.",
          "If asked, install Company Portal and allow it to protect work data.",
        ],
      }),
    },
  },
  {
    book: "Identity and access",
    page: {
      title: "Offboard a departing employee",
      tags: [
        ["type", "runbook"],
        ["system", "Entra ID"],
      ],
      owner: "km",
      reviewInDays: 25,
      doc: runbook({
        purpose: "Remove access on the employee's last day, keeping their mail and files for the manager.",
        prerequisites: ["HR's termination notice with the last day and the manager's name"],
        warning: "For involuntary terminations, do steps 1 and 2 while HR is meeting the employee.",
        steps: [
          "Disable the AD account and revoke Entra ID sessions.",
          "Reset the password and remove MFA methods.",
          "Convert the mailbox to shared and give the manager access.",
          "Give the manager access to the OneDrive (Microsoft 365 admin → user → OneDrive → Get access).",
          "Wipe or retire the user's devices in Intune; collect the laptop.",
          "After 30 days, remove licences and delete the account.",
        ],
        verify: ["Sign-in logs show no new sign-ins", "The manager can open the mailbox"],
        escalation: "Ask the IT manager about legal holds before deleting anything.",
      }),
    },
  },
  {
    book: "Disaster recovery",
    page: {
      title: "Power outage at a branch",
      tags: [["type", "runbook"]],
      owner: "agent",
      reviewInDays: 55,
      doc: runbook({
        purpose: "Keep the scale house weighing during a power cut.",
        prerequisites: [
          "Every scale house has a UPS for the PC, indicator and printer (about 30 minutes)",
          "Most elevators have a generator",
        ],
        steps: [
          "Ask the elevator manager whether the generator has started.",
          "If not, tell the scale operator to save tickets in progress and shut CompuWeigh down cleanly before the UPS runs out.",
          "When power returns, start the PC first, then CompuWeigh, then weigh a test truck.",
        ],
        verify: ["Tickets queued during the outage synced to Agvance"],
        escalation: escalate("applications"),
      }),
    },
  },
  {
    book: "Vendor profiles",
    page: {
      title: "Bitdefender GravityZone",
      tags: [
        ["type", "vendor"],
        ["system", "Bitdefender"],
      ],
      owner: "km",
      reviewInDays: 190,
      doc: vendor({
        what: "Endpoint protection (EDR) on every server, laptop and scale house PC.",
        contract: [
          ["Licences", "420 endpoints"],
          ["Renewal", "September 30"],
        ],
        contacts: [["Partner support", "Reseller", "555-0161", "security@reseller.example.com"]],
        support: "Open cases in the GravityZone console (Help → Support).",
      }),
    },
  },
  {
    book: "Vendor profiles",
    page: {
      title: "Microsoft licensing",
      tags: [
        ["type", "vendor"],
        ["system", "Microsoft 365"],
      ],
      owner: "km",
      reviewInDays: 100,
      doc: vendor({
        what: "Microsoft 365 E3 and F3 licences through a CSP partner, billed monthly.",
        contract: [
          ["Office staff", "M365 E3 (about 180)"],
          ["Field staff", "M365 F3 (about 220)"],
          ["Billing", "Monthly, true-up any time"],
        ],
        contacts: [["CSP partner", "Licensing desk", "555-0170", "licensing@csp.example.com"]],
        support: "Add or remove licences through the partner portal; changes apply within an hour.",
      }),
    },
  },
  {
    book: "Getting started",
    page: {
      title: "How to get help from IT",
      tags: [
        ["type", "how-to"],
        ["audience", "everyone"],
      ],
      owner: "km",
      reviewInDays: 60,
      doc: howTo({
        intro: "The quickest way to get help is a ticket: it reaches whoever is free, and you can follow its progress.",
        steps: [
          "Search IT Hub first: many answers are a few clicks away.",
          "Open a ticket from IT Hub (Phase 2) or email the help desk.",
          "For anything stopping a scale house or several people, call extension 4357 (HELP).",
        ],
        tip: "Include what you were doing, any error message (a screenshot helps), and your location.",
      }),
    },
  },
];

for (const e of EXTRA) {
  const book = DEMO_BOOKS.find((b) => b.name === e.book);
  if (!book) throw new Error(`demo content: no book ${e.book}`);
  if (e.chapter) {
    const chapter = book.chapters?.find((c) => c.name === e.chapter);
    if (!chapter) throw new Error(`demo content: no chapter ${e.chapter}`);
    chapter.pages.push(e.page);
  } else {
    (book.pages ??= []).push(e.page);
  }
}

/** Sites (placeholders until Admins fill in Settings), by division. */
export const DEMO_SITES: Array<{ name: string; code: string; division: string; address: string }> = [
  { name: "Celina", code: "CEL", division: "Corporate", address: "100 Main St, Celina (example)" },
  { name: "Coldwater", code: "CWT", division: "Grain", address: "20 Elevator Rd, Coldwater (example)" },
  { name: "St. Henry", code: "STH", division: "Feed", address: "5 Mill St, St. Henry (example)" },
  { name: "Minster", code: "MIN", division: "Agronomy", address: "8 Farm Rd, Minster (example)" },
  { name: "Fort Recovery", code: "FTR", division: "Energy", address: "3 Depot St, Fort Recovery (example)" },
  { name: "Rockford", code: "RKF", division: "Grain", address: "11 River Rd, Rockford (example)" },
];

/** A page that includes another page's section (to show includes in the demo). */
export const DEMO_INCLUDE = {
  into: "Celina data room outage",
  from: "IT on-call and escalation",
};

export const DEMO_PAGE_COUNT = DEMO_BOOKS.reduce(
  (n, b) => n + (b.pages?.length ?? 0) + (b.chapters ?? []).reduce((m, c) => m + c.pages.length, 0),
  0,
);
