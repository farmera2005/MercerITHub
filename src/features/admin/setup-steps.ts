/** The setup wizard's pages, in order. Shared by the server pages and the client navigation. */
export const WIZARD_STEPS = [
  { id: "welcome", title: "Welcome" },
  { id: "address", title: "Address and HTTPS" },
  { id: "active-directory", title: "Active Directory" },
  { id: "microsoft", title: "Microsoft sign-in" },
  { id: "email", title: "Email" },
  { id: "ai", title: "AI" },
  { id: "sites", title: "Sites" },
  { id: "settings", title: "Settings and alerts" },
  { id: "bookstack", title: "BookStack import" },
  { id: "finish", title: "Finish" },
] as const;

export type WizardStepId = (typeof WIZARD_STEPS)[number]["id"];

export function stepHref(id: WizardStepId): string {
  return `/setup/${id}`;
}

export function neighbours(id: WizardStepId): { prev?: WizardStepId; next?: WizardStepId } {
  const i = WIZARD_STEPS.findIndex((s) => s.id === id);
  return { prev: WIZARD_STEPS[i - 1]?.id, next: WIZARD_STEPS[i + 1]?.id };
}
