import {
  AppWindow,
  ClipboardList,
  FolderLock,
  KeyRound,
  Laptop,
  Network,
  Printer,
  Smartphone,
  UserMinus,
  UserPlus,
  type LucideIcon,
} from "lucide-react";

/** The icons a catalog item can pick (Admin → Catalog). */
export const CATALOG_ICONS: Record<string, LucideIcon> = {
  "user-plus": UserPlus,
  "user-minus": UserMinus,
  "key-round": KeyRound,
  "app-window": AppWindow,
  laptop: Laptop,
  "folder-lock": FolderLock,
  network: Network,
  printer: Printer,
  smartphone: Smartphone,
  "clipboard-list": ClipboardList,
};

export function CatalogIcon({ name, className }: { name: string | null; className?: string }) {
  const Icon = (name && CATALOG_ICONS[name]) || ClipboardList;
  return <Icon className={className} aria-hidden />;
}
