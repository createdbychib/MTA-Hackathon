import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// Default config. Add an incremental cache (R2/KV) later only if ISR is needed.
export default defineCloudflareConfig({});
