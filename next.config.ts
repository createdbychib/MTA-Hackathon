import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const nextConfig: NextConfig = {
  poweredByHeader: false,
};

export default nextConfig;

// Lets `next dev` access Cloudflare bindings locally (no effect on production builds).
initOpenNextCloudflareForDev();
