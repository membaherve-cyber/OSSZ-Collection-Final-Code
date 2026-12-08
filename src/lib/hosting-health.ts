import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db } from "@/db";

export type DirStats = {
  path: string;
  files: number;
  bytes: number;
  truncated: boolean;
};

export type TableStat = {
  table: string;
  rows: number;
  bytes: number;
};

export type HostingHealth = {
  capturedAt: string;
  node: string;
  platform: string;
  processUptimeSec: number;
  memoryRssBytes: number;
  memoryHeapUsedBytes: number;
  disk: {
    available: boolean;
    path: string;
    totalBytes: number | null;
    freeBytes: number | null;
    usedBytes: number | null;
    usedPercent: number | null;
  };
  uploads: DirStats;
  catalogue: DirStats;
  database: {
    available: boolean;
    databaseBytes: number | null;
    tables: TableStat[];
  };
  env: {
    imagekitConfigured: boolean;
    mailConfigured: boolean;
    whatsappConfigured: boolean;
    googleOAuthConfigured: boolean;
    conciergeEngineConfigured: boolean;
    cronConfigured: boolean;
  };
};

async function dirStats(root: string, cap = 20_000): Promise<DirStats> {
  let files = 0;
  let bytes = 0;
  let truncated = false;
  const stack = [root];
  while (stack.length) {
    if (files >= cap) {
      truncated = true;
      break;
    }
    const dir = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files >= cap) {
        truncated = true;
        break;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      try {
        const stat = fs.statSync(full);
        files += 1;
        bytes += stat.size;
      } catch {
        // skip unreadable entries
      }
    }
  }
  return { path: root, files, bytes, truncated };
}

async function databaseStats(): Promise<HostingHealth["database"]> {
  try {
    const sizeRows = (await db.execute(sql`SELECT pg_database_size(current_database())::bigint AS bytes`)) as unknown as {
      rows: Array<{ bytes: string }>;
    };
    const databaseBytes = Number(sizeRows.rows[0]?.bytes ?? 0);

    const tableRows = (await db.execute(sql`
      SELECT c.relname AS table_name,
             c.reltuples::bigint AS rows,
             pg_total_relation_size(c.oid)::bigint AS bytes
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY pg_total_relation_size(c.oid) DESC
      LIMIT 15
    `)) as unknown as { rows: Array<{ table_name: string; rows: string; bytes: string }> };

    const tables: TableStat[] = (tableRows.rows ?? []).map((r) => ({
      table: r.table_name,
      rows: Math.max(0, Math.round(Number(r.rows ?? 0))),
      bytes: Number(r.bytes ?? 0),
    }));

    return { available: true, databaseBytes, tables };
  } catch {
    return { available: false, databaseBytes: null, tables: [] };
  }
}

export async function collectHostingHealth(): Promise<HostingHealth> {
  const cwd = process.cwd();
  const uploadsDir = path.join(cwd, "public", "uploads");
  const catalogueDir = path.join(cwd, "public", "catalogue");

  let disk: HostingHealth["disk"] = {
    available: false,
    path: cwd,
    totalBytes: null,
    freeBytes: null,
    usedBytes: null,
    usedPercent: null,
  };
  try {
    const statfs = (fs as typeof fs & { statfsSync?: (p: string) => { blocks: number; bfree: number; bsize: number } }).statfsSync?.(cwd);
    if (statfs) {
      const total = statfs.blocks * statfs.bsize;
      const free = statfs.bfree * statfs.bsize;
      disk = {
        available: true,
        path: cwd,
        totalBytes: total,
        freeBytes: free,
        usedBytes: total - free,
        usedPercent: total > 0 ? Math.round(((total - free) / total) * 1000) / 10 : null,
      };
    }
  } catch {
    // statfs not available on this platform/filesystem
  }

  const [uploads, catalogue, database] = await Promise.all([
    dirStats(uploadsDir).catch(() => ({ path: uploadsDir, files: 0, bytes: 0, truncated: false })),
    dirStats(catalogueDir).catch(() => ({ path: catalogueDir, files: 0, bytes: 0, truncated: false })),
    databaseStats(),
  ]);

  return {
    capturedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    processUptimeSec: Math.round(process.uptime()),
    memoryRssBytes: process.memoryUsage().rss,
    memoryHeapUsedBytes: process.memoryUsage().heapUsed,
    disk,
    uploads,
    catalogue,
    database,
    env: {
      imagekitConfigured: Boolean((process.env.IMAGEKIT_PRIVATE_KEY ?? "").trim()),
      mailConfigured: Boolean((process.env.MAIL_HOST ?? "").trim()),
      whatsappConfigured: Boolean((process.env.WHATSAPP_ACCESS_TOKEN ?? "").trim()),
      googleOAuthConfigured: Boolean((process.env.GOOGLE_CLIENT_ID ?? "").trim()),
      conciergeEngineConfigured: Boolean((process.env.CONCIERGE_ENGINE_URL ?? "").trim()),
      cronConfigured: Boolean((process.env.CRON_SECRET ?? "").trim()),
    },
  };
}
