import type { Metadata } from "next";
import { headers } from "next/headers";
import { noteTunnelVisit } from "@/features/admin/tunnel-visits";
import "./globals.css";

// Every page depends on the signed-in user (and the CSP nonce): never prerender.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: {
    default: process.env.APP_NAME ?? "Mercer Landmark IT Hub",
    template: `%s · ${process.env.APP_NAME ?? "Mercer Landmark IT Hub"}`,
  },
  description: "IT documentation and service desk",
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Admin → Remote access shows the last visit through the Cloudflare Tunnel (decision 44).
  void noteTunnelVisit(await headers());
  return (
    <html lang="en">
      <body className="min-h-dvh antialiased">{children}</body>
    </html>
  );
}
