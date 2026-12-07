"use client";

import { createContext, useContext, type ReactNode } from "react";
import { portalLinks, type PortalSurface } from "../portal-links";

const Surface = createContext<PortalSurface>("browser");

/** The Teams tab wraps its pages in this, so the shared portal pieces link inside /teams. */
export function PortalSurfaceProvider({ surface, children }: { surface: PortalSurface; children: ReactNode }) {
  return <Surface value={surface}>{children}</Surface>;
}

export function usePortalLinks() {
  return portalLinks(useContext(Surface));
}
