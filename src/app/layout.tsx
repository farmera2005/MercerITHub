import type { Metadata } from "next";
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

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body className="min-h-dvh antialiased">{children}</body>
    </html>
  );
}
