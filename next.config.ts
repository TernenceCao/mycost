import type { NextConfig } from "next";

const tailscaleHost = process.env.LEDGER_TAILSCALE_ORIGIN?.trim()
  .match(/^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net)(?::[0-9]+)?$/)?.[1];

const config: NextConfig = {
  allowedDevOrigins: tailscaleHost ? [tailscaleHost] : undefined,
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  poweredByHeader: false,
  devIndicators: false,
  outputFileTracingIncludes: { "/api/{books,ledger,statistics,shared-holdings}": ["./db/*.sql"] },
};
export default config;
