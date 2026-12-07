import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  // Cache Components / partial prerendering are off on purpose: every page depends on the
  // signed-in user, and the strict nonce-based CSP (src/proxy.ts) needs dynamic rendering.
  // See docs/DECISIONS.md #17.
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  serverExternalPackages: [
    "@prisma/adapter-pg",
    "bullmq",
    "ioredis",
    // The Teams SDK (express, axios, msal, jsonwebtoken): loaded from node_modules, not bundled.
    "@microsoft/teams.apps",
    "@microsoft/teams.api",
    "@microsoft/teams.common",
    "@microsoft/teams.cards",
  ],
  experimental: {
    serverActions: {
      bodySizeLimit: "2mb",
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
