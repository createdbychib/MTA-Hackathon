import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  devIndicators: false, // the "N" badge sat on top of the Home tab
};

export default nextConfig;

// Lets `next dev` access Cloudflare bindings locally (no effect on production builds).
initOpenNextCloudflareForDev();
