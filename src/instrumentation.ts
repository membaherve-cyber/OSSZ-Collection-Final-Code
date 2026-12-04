/**
 * Startup hook. The actual work lives in a Node-only module that is imported
 * lazily, so the Edge bundle never has to resolve Node built-ins.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.OSSZ_SKIP_BOOTSTRAP === "1") return;
  const { bootstrap } = await import("@/lib/bootstrap");

  // Run bootstrap and wait briefly (up to 5s) so local schema setup / column
  // sync completes before the very first page request, without stalling server
  // startup if a remote database is slow or unreachable.
  const work = bootstrap().catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 5000);
    }),
  ]);
  if (timer) clearTimeout(timer);
}
