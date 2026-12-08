import { guardPage } from "@/lib/guard";
import { collectHostingHealth } from "@/lib/hosting-health";
import { lastMaintenanceRun } from "@/lib/maintenance";

export const dynamic = "force-dynamic";
export const metadata = { title: "Hosting health" };

function fmtBytes(n: number | null): string {
  if (n == null) return "—";
  if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(2)} GB`;
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  if (n >= 1 << 10) return `${(n / (1 << 10)).toFixed(1)} KB`;
  return `${n} B`;
}
function fmtUptime(sec: number): string {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
function StatusDot({ ok }: { ok: boolean }) {
  return <span className={`inline-block h-2.5 w-2.5 rounded-full ${ok ? "bg-emerald-600" : "bg-red-600"}`} />;
}

export default async function HostingHealthPage() {
  await guardPage("admin");
  const [health, lastRun] = await Promise.all([collectHostingHealth(), lastMaintenanceRun()]);

  return (
    <div>
      <p className="eyebrow">Namecheap Stellar Plus</p>
      <h1 className="display mt-2 text-3xl">Hosting health</h1>
      <p className="mt-2 text-sm text-ink-soft">Real, on-demand measurements from this server — nothing is estimated or fabricated.</p>

      <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="card p-5"><p className="eyebrow">Disk free</p><p className="display mt-2 text-2xl">{health.disk.available ? fmtBytes(health.disk.freeBytes) : "not measurable"}</p><p className="text-xs text-muted mt-1">{health.disk.available ? `${health.disk.usedPercent}% of ${fmtBytes(health.disk.totalBytes)} used` : "statfs unavailable"}</p></div>
        <div className="card p-5"><p className="eyebrow">Database size</p><p className="display mt-2 text-2xl">{fmtBytes(health.database.databaseBytes)}</p><p className="text-xs text-muted mt-1">{health.database.tables.length} tables measured</p></div>
        <div className="card p-5"><p className="eyebrow">Uploads on disk</p><p className="display mt-2 text-2xl">{fmtBytes(health.uploads.bytes)}</p><p className="text-xs text-muted mt-1">{health.uploads.files} files{health.uploads.truncated ? " (capped count)" : ""}</p></div>
        <div className="card p-5"><p className="eyebrow">Process</p><p className="display mt-2 text-2xl">{fmtUptime(health.processUptimeSec)}</p><p className="text-xs text-muted mt-1">Node {health.node} · RSS {fmtBytes(health.memoryRssBytes)}</p></div>
      </div>

      <section className="card mt-6 p-6">
        <h2 className="display text-xl">Last scheduled cleanup</h2>
        {lastRun ? (
          <div className="mt-3 grid gap-3 text-sm sm:grid-cols-4">
            <div><p className="eyebrow">Ran at</p><p className="mt-1">{new Date(lastRun.ranAt).toLocaleString("en-GB")}</p></div>
            <div><p className="eyebrow">OTPs removed</p><p className="mt-1">{lastRun.otpsDeleted}</p></div>
            <div><p className="eyebrow">Empty carts</p><p className="mt-1">{lastRun.emptyCartsDeleted} removed</p></div>
            <div><p className="eyebrow">Guest carts</p><p className="mt-1">{lastRun.abandonedGuestCartsDeleted} removed</p></div>
            <div><p className="eyebrow">Temp files</p><p className="mt-1">{lastRun.tmpFilesDeleted} removed</p></div>
            <div><p className="eyebrow">Duration</p><p className="mt-1">{lastRun.durationMs} ms</p></div>
            {lastRun.errors.length > 0 ? <div className="sm:col-span-4 text-red-700">Errors: {lastRun.errors.join(" · ")}</div> : null}
          </div>
        ) : (
          <p className="mt-3 text-sm text-muted">No maintenance run recorded yet. Schedule the cron (see below), or it will record on first run.</p>
        )}
        <p className="mt-4 text-xs text-muted">Trigger manually: <code className="rounded bg-accent-soft/50 px-1">curl -X POST -H &quot;Authorization: Bearer CRON_SECRET&quot; https://osszcollection.com/api/cron/maintenance</code></p>
      </section>

      <section className="card mt-6 overflow-x-auto p-6">
        <h2 className="display text-xl">Database tables (largest first)</h2>
        <table className="mt-4 w-full min-w-[520px] text-sm">
          <thead><tr className="border-b border-line text-left text-xs uppercase text-muted"><th className="py-2">Table</th><th>Rows (est.)</th><th>Size</th></tr></thead>
          <tbody>
            {health.database.tables.map((t) => (
              <tr key={t.table} className="border-b border-line/60">
                <td className="py-2 font-mono text-xs">{t.table}</td>
                <td>{t.rows.toLocaleString()}</td>
                <td>{fmtBytes(t.bytes)}</td>
              </tr>
            ))}
            {health.database.tables.length === 0 ? <tr><td className="py-3 text-muted" colSpan={3}>Could not measure database tables.</td></tr> : null}
          </tbody>
        </table>
      </section>

      <section className="card mt-6 p-6">
        <h2 className="display text-xl">Integration status (names only)</h2>
        <ul className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
          {[
            ["ImageKit media delivery", health.env.imagekitConfigured],
            ["Business email (SMTP)", health.env.mailConfigured],
            ["WhatsApp Business OTP", health.env.whatsappConfigured],
            ["Google OAuth sign-in", health.env.googleOAuthConfigured],
            ["OSSZ AI Engine concierge", health.env.conciergeEngineConfigured],
            ["Maintenance cron secret", health.env.cronConfigured],
          ].map(([label, ok]) => (
            <li key={String(label)} className="flex items-center gap-2"><StatusDot ok={Boolean(ok)} /> {label}</li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-muted">Only presence/absence is reported — no values, keys or secrets are ever shown.</p>
      </section>
    </div>
  );
}
