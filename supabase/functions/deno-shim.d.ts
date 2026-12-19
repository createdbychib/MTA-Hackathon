// Minimal Deno globals so `tsc` can type-check the Edge Function in Node tooling.
// The real runtime is Supabase Edge (Deno).
declare namespace Deno {
  function serve(handler: (req: Request) => Response | Promise<Response>): unknown;
  const env: { get(name: string): string | undefined };
}
