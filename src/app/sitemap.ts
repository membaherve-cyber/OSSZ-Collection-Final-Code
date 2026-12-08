import type { MetadataRoute } from "next";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { collections, journalPosts, products } from "@/db/schema";

export const dynamic = "force-dynamic";

/**
 * Sitemap with REAL lastModified values sourced from the database:
 * the newest published product/collection/post timestamp for catalogue paths,
 * and per-row timestamps where available.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = "https://osszcollections.cm";
  const [productRows, collectionRows, posts] = await Promise.all([
    db
      .select({ slug: products.slug, createdAt: products.createdAt })
      .from(products)
      .where(eq(products.isPublished, true)),
    db
      .select({ slug: collections.slug, createdAt: collections.createdAt })
      .from(collections)
      .where(eq(collections.isPublished, true)),
    db
      .select({ slug: journalPosts.slug, publishedAt: journalPosts.publishedAt })
      .from(journalPosts)
      .where(eq(journalPosts.status, "published")),
  ]);

  const latestOf = (dates: Array<Date | null | undefined>): Date | undefined => {
    let latest: Date | undefined;
    for (const d of dates) {
      if (!d) continue;
      if (!latest || d > latest) latest = d;
    }
    return latest;
  };
  const catalogueUpdated = latestOf([
    ...productRows.map((r) => r.createdAt),
    ...collectionRows.map((r) => r.createdAt),
    ...posts.map((r) => r.publishedAt),
  ]);

  const staticPaths = ["", "/shop", "/collections", "/offers-rewards", "/lookbook", "/about", "/journal", "/appointments", "/faq", "/contact", "/search"];

  return [
    ...staticPaths.map((path) => ({ url: `${base}${path}`, lastModified: catalogueUpdated ?? new Date() })),
    ...productRows.map((p) => ({ url: `${base}/product/${p.slug}`, lastModified: p.createdAt ?? catalogueUpdated ?? new Date() })),
    ...collectionRows.map((c) => ({ url: `${base}/collections/${c.slug}`, lastModified: c.createdAt ?? catalogueUpdated ?? new Date() })),
    ...posts.map((p) => ({ url: `${base}/journal/${p.slug}`, lastModified: p.publishedAt ?? catalogueUpdated ?? new Date() })),
  ];
}
