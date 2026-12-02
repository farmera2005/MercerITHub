import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FinishSetupForm } from "@/features/admin/components/finish-setup-form";
import { MicrosoftSignInForm } from "@/features/admin/components/microsoft-sign-in-form";
import { SettingsForm } from "@/features/admin/components/settings-form";
import { SetupNav } from "@/features/admin/components/setup-nav";
import { SiteForm } from "@/features/admin/components/site-form";
import { SitesEditor } from "@/features/admin/components/sites-editor";
import { BreakGlassAddresses } from "@/features/admin/components/breakglass-addresses";
import { getEntraSetup } from "@/features/admin/entra-setup";
import { AdSetupForm } from "@/features/admin/components/ad-setup-form";
import { AiSetupForm } from "@/features/admin/components/ai-setup-form";
import { getAiSetup } from "@/features/ai/setup";
import { getAdSetup } from "@/features/integrations/ad/setup";
import { EmailSetupForm } from "@/features/tickets/components/admin/email-setup-form";
import { getEmailSetup } from "@/features/tickets/email/setup";
import { SETUP_STEPS } from "@/features/admin/schemas";
import {
  breakGlassAccounts,
  getGeneralSettings,
  getSetupState,
  microsoftAdminHasSignedIn,
} from "@/features/admin/setup";
import { neighbours, stepHref, WIZARD_STEPS, type WizardStepId } from "@/features/admin/setup-steps";
import { getSiteSetup } from "@/features/admin/site-setup";
import { listDivisions, listSiteRows, unmappedOfficeLocations } from "@/features/admin/sites";
import { listImportJobs } from "@/features/integrations/bookstack/jobs";
import type { Actor } from "@/server/actor";
import { requireActor } from "@/server/session";
import { StartImportForm } from "../../admin/imports/start-form";
import { IMPORT_STATUS } from "../../admin/imports/import-status";

export async function generateMetadata({ params }: PageProps<"/setup/[step]">): Promise<Metadata> {
  const { step } = await params;
  return { title: `Setup: ${WIZARD_STEPS.find((s) => s.id === step)?.title ?? "IT Hub"}` };
}

function Heading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="grid gap-1">
      <h1 className="text-xl font-semibold">{title}</h1>
      {children && <div className="text-muted-foreground max-w-2xl text-sm">{children}</div>}
    </div>
  );
}

export default async function SetupStepPage({ params }: PageProps<"/setup/[step]">) {
  const { step } = await params;
  if (!WIZARD_STEPS.some((s) => s.id === step)) notFound();
  const id = step as WizardStepId;
  const actor = await requireActor(); // the layout checked admin.settings
  const { prev, next } = neighbours(id);
  const prevHref = prev && stepHref(prev);
  const nextHref = next ? stepHref(next) : "/";
  return <div className="grid gap-6">{await renderStep(id, actor, prevHref, nextHref)}</div>;
}

async function renderStep(id: WizardStepId, actor: Actor, prevHref: string | undefined, nextHref: string) {
  switch (id) {
    case "welcome":
      return (
        <>
          <Heading title="Set up IT Hub">
            A few steps to get IT Hub ready for everyone. Each one can be skipped and changed later under Admin.
          </Heading>
          <ol className="grid list-decimal gap-3 pl-5 text-sm">
            <li>
              <strong>Address and HTTPS.</strong> The name people will use, and where its certificate comes from. Plain
              HTTP is fine to start with.
            </li>
            <li>
              <strong>Active Directory.</strong> Network-account sign-in over LDAPS: the domain controllers, a read-only
              service account, your internal root CA certificate, and which AD groups give which role.
            </li>
            <li>
              <strong>Microsoft sign-in.</strong> Register IT Hub in Entra ID and enter its IDs and secret. You need an
              Entra administrator for the admin consent (about 10 minutes).
            </li>
            <li>
              <strong>Email</strong> (optional for now). The help desk mailbox, and the Exchange commands that let IT
              Hub use only that mailbox. Email stays off until you switch over from NinjaOne.
            </li>
            <li>
              <strong>Sites.</strong> Your locations, and the Entra office locations that mean each one.
            </li>
            <li>
              <strong>Settings and alerts.</strong> Upload size, page review interval, where the emergency account may
              sign in from, who hears about it.
            </li>
            <li>
              <strong>BookStack import</strong> (optional). The old docs, with a BookStack API token.
            </li>
          </ol>
          <div>
            <Button asChild data-testid="setup-start">
              <Link href={nextHref}>Start</Link>
            </Button>
          </div>
        </>
      );

    case "address": {
      const view = await getSiteSetup();
      return (
        <>
          <Heading title="Address and HTTPS">
            IT Hub answers on plain HTTP until you choose how its HTTPS certificate is made. Microsoft sign-in needs
            HTTPS, so do this first if you can; you can also skip it and come back.
          </Heading>
          <SiteForm view={view} />
          <SetupNav step="address" prevHref={prevHref} nextHref={nextHref} />
        </>
      );
    }

    case "active-directory": {
      const view = await getAdSetup();
      return (
        <>
          <Heading title="Active Directory">
            People sign in with their network account (over LDAPS); roles come from AD groups, and people, managers and
            offices from AD. You can skip this and use Microsoft sign-in only.
          </Heading>
          <AdSetupForm key={`${view.urls.join()}|${view.baseDn}|${view.bindDn}|${view.enabled}`} view={view} />
          <SetupNav step="active-directory" prevHref={prevHref} nextHref={nextHref} />
        </>
      );
    }

    case "microsoft": {
      const [view, ad] = await Promise.all([getEntraSetup(await headers()), getAdSetup()]);
      return (
        <>
          <Heading title="Microsoft sign-in">
            {ad.active
              ? '"Sign in with Microsoft" stays on the sign-in page as an option to the network account. It leads to the same account, with roles from the AD groups you mapped. You can skip this.'
              : "Everyone signs in with their Microsoft 365 account; their roles come from the app roles you assign in Entra. Until this works, only the break-glass account can sign in."}
          </Heading>
          <MicrosoftSignInForm view={view} />
          <SetupNav
            step="microsoft"
            prevHref={prevHref}
            nextHref={nextHref}
            canContinue={view.ready}
            continueHint="Enter the tenant ID, client ID and secret first, or skip this for now."
          />
        </>
      );
    }

    case "email": {
      const view = await getEmailSetup(await headers());
      return (
        <>
          <Heading title="Email">
            Emails to the help desk mailbox become tickets, and replies go out from it. You can set the mailbox up now
            and leave email off until you switch over from NinjaOne.
          </Heading>
          <EmailSetupForm key={`${view.mailbox}|${view.companyDomains.join(",")}|${view.connection}`} view={view} />
          <SetupNav step="email" prevHref={prevHref} nextHref={nextHref} />
        </>
      );
    }

    case "ai": {
      const view = await getAiSetup();
      return (
        <>
          <Heading title="AI">
            Claude answers IT staff&apos;s questions from the docs and suggests how to handle tickets; Voyage AI powers
            the search behind it. Enter both keys and check them; you can turn AI on now or later in Admin → AI.
          </Heading>
          <AiSetupForm key={`${view.anthropicKeySet}|${view.voyageKeySet}|${view.enabled}`} view={view} compact />
          <SetupNav step="ai" prevHref={prevHref} nextHref={nextHref} />
        </>
      );
    }

    case "sites": {
      const [sites, divisions, unmapped] = await Promise.all([
        listSiteRows(),
        listDivisions(),
        unmappedOfficeLocations(),
      ]);
      return (
        <>
          <Heading title="Sites">
            Add the places people work. Each person&apos;s site comes from their Office location in Entra ID, matched to
            the names you list here.
          </Heading>
          <SitesEditor sites={sites} divisions={divisions} unmapped={unmapped} />
          <SetupNav
            step="sites"
            prevHref={prevHref}
            nextHref={nextHref}
            canContinue={sites.some((s) => s.isActive)}
            continueHint="Add at least one site, or skip this for now."
          />
        </>
      );
    }

    case "settings":
      return (
        <>
          <Heading title="Settings and alerts">The defaults suit most teams; change what you need and save.</Heading>
          <SettingsForm values={await getGeneralSettings()} />
          <BreakGlassAddresses />
          <SetupNav step="settings" prevHref={prevHref} nextHref={nextHref} />
        </>
      );

    case "bookstack": {
      const jobs = await listImportJobs(actor);
      return (
        <>
          <Heading title="Import from BookStack">
            Copies shelves, books, chapters and pages, with images, attachments and tags. Start with a dry run and read
            its report; running it again later only updates what changed.
          </Heading>
          <StartImportForm stayOnPage />
          {jobs.length > 0 && (
            <ul className="grid gap-1 text-sm" data-testid="setup-import-jobs">
              {jobs.slice(0, 5).map((j) => (
                <li key={j.id} className="flex items-center gap-2">
                  <Badge variant={IMPORT_STATUS[j.status].variant}>{IMPORT_STATUS[j.status].label}</Badge>
                  <Link href={`/admin/imports/${j.id}`} className="hover:underline">
                    {j.dryRun ? "Dry run" : "Import"} from {(j.options as { baseUrl?: string }).baseUrl}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <SetupNav step="bookstack" prevHref={prevHref} nextHref={nextHref} canContinue={jobs.length > 0} />
        </>
      );
    }

    case "finish": {
      const [state, entra, msAdmin, breakGlass, site] = await Promise.all([
        getSetupState(),
        getEntraSetup(),
        microsoftAdminHasSignedIn(),
        breakGlassAccounts(),
        getSiteSetup(),
      ]);
      const continueAt = !site.onServer && site.url?.startsWith("https://") ? site.url : undefined;
      const activeBreakGlass = breakGlass.filter((b) => b.isActive);
      return (
        <>
          <Heading title={state.completedAt ? "Setup is finished" : "Finish"}>
            {state.completedAt
              ? "Everything below can still be changed under Admin."
              : "Check the summary, then finish. Admins are no longer sent here after that."}
          </Heading>
          <ul className="grid gap-2 text-sm" data-testid="setup-summary">
            {SETUP_STEPS.map((s) => {
              const title = WIZARD_STEPS.find((w) => w.id === s)!.title;
              const outcome = state.steps[s];
              return (
                <li key={s} className="flex items-center gap-2">
                  <Badge variant={outcome === "done" ? "default" : "outline"}>
                    {outcome === "done" ? "Done" : outcome === "skipped" ? "Skipped" : "Not visited"}
                  </Badge>
                  <Link href={stepHref(s)} className="hover:underline">
                    {title}
                  </Link>
                </li>
              );
            })}
          </ul>
          <div className="grid gap-1 text-sm">
            <p>
              <strong>Microsoft sign-in:</strong>{" "}
              {!entra.ready
                ? "not set up. Only the break-glass account can sign in."
                : msAdmin
                  ? "working: an Admin has signed in with Microsoft."
                  : "set up, but no Admin has signed in with Microsoft yet. Test it on the Microsoft sign-in step."}
            </p>
            <p>
              <strong>Address:</strong>{" "}
              {site.onServer
                ? `${site.url} (set on the server).`
                : site.url
                  ? `${site.url}. After finishing, IT Hub answers only there (plain HTTP redirects to it), and everyone signs in again there, you included.`
                  : "not set: IT Hub answers on any address, over plain HTTP."}
            </p>
            <p>
              <strong>Break-glass:</strong>{" "}
              {activeBreakGlass.length > 0 ? `on (${activeBreakGlass.map((b) => b.username).join(", ")}).` : "off."}
            </p>
          </div>
          {state.completedAt ? (
            <div>
              <Button asChild>
                <Link href="/">Back to IT Hub</Link>
              </Button>
            </div>
          ) : (
            <FinishSetupForm
              canDisableBreakGlass={msAdmin && activeBreakGlass.length > 0}
              signedInWithBreakGlass={!!actor.isBreakGlass}
              continueAt={continueAt}
            />
          )}
        </>
      );
    }
  }
}
