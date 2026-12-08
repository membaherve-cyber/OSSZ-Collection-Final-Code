import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { wishlists } from "@/db/schema";
import { getProductBySlug, listProducts, getSettings } from "@/lib/store";
import { getLocale } from "@/lib/locale-server";
import { getCurrentUser } from "@/lib/auth";
import { AddToCart } from "@/components/add-to-cart";
import { ProductGallery } from "@/components/product-gallery";
import { ProductGrid } from "@/components/product-grid";
import { computeProductPromoPricing } from "@/lib/offers";
import { PromoMediaStrip } from "@/components/promo-media-strip";
import { formatDate, formatXAF, waLink } from "@/lib/utils";
import { t, pick } from "@/lib/i18n-pages";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const data = await getProductBySlug(slug);
  if (!data) return { title: "Piece not found" };
  return {
    title: data.product.seoTitle || data.product.name,
    description: data.product.seoDescription || data.product.description,
    openGraph: {
      title: data.product.name,
      description: data.product.description,
      images: data.images[0] ? [data.images[0].url] : [],
    },
    alternates: { canonical: `https://osszcollections.cm/product/${slug}` },
  };
}

export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const data = await getProductBySlug(slug);
  if (!data || !data.product.isPublished) notFound();

  const [related, user, settings, locale] = await Promise.all([
    listProducts({ collection: data.collectionSlug ?? undefined, limit: 5 }),
    getCurrentUser(),
    getSettings(),
    getLocale(),
  ]);

  const saved = user
    ? (
        await db
          .select()
          .from(wishlists)
          .where(and(eq(wishlists.userId, user.id), eq(wishlists.productId, data.product.id)))
          .limit(1)
      ).length > 0
    : false;

  const pname = pick(locale, data.product.name, data.product.nameFr);
  const pdesc = pick(locale, data.product.description, data.product.descriptionFr);
  const inStock = data.variants.some((v) => v.stockQty > 0);
  const promo = computeProductPromoPricing(data.product);
  const displayPrice = promo.isActive ? promo.effectivePrice : data.product.basePrice;
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: pname,
    description: pdesc,
    image: data.images.map((i) => i.url),
    brand: { "@type": "Brand", name: "OSSZ Collections" },
    offers: {
      "@type": "Offer",
      price: displayPrice,
      priceCurrency: "XAF",
      ...(promo.isActive && promo.endsAt ? { priceValidUntil: promo.endsAt.slice(0, 10) } : {}),
      availability: inStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
    },
  };

  return (
    <div className="wrap pb-10 pt-4 md:pb-14">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />
      <nav className="text-xs text-muted">
        <Link href="/shop" className="link-underline">
          Shop
        </Link>
        {data.categoryName ? (
          <>
            {" / "}
            <Link href={`/shop?category=${data.categorySlug}`} className="link-underline">
              {pick(locale, data.categoryName, data.categoryNameFr)}
            </Link>
          </>
        ) : null}
        {" / "}
        <span className="text-ink-soft">{data.product.name}</span>
      </nav>

      <div className="mt-6 grid gap-10 lg:grid-cols-[1.1fr_1fr]">
        <ProductGallery
          images={data.images.map((i) => ({ id: i.id, url: i.url, altText: i.altText }))}
          name={pname}
          videoUrl={data.product.videoUrl}
        />

        <div className="lg:sticky lg:top-32 lg:self-start">
          {data.collectionName ? (
            <Link href={`/collections/${data.collectionSlug}`} className="eyebrow link-underline">
              {pick(locale, data.collectionName, data.collectionNameFr)}
            </Link>
          ) : null}
          <h1 className="display mt-2 text-3xl md:text-4xl">{pname}</h1>
          {promo.isActive ? (
            <div className="mt-3 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="border border-ink bg-ink px-2 py-0.5 text-[0.62rem] font-medium uppercase tracking-[0.14em] text-white">
                  {promo.discountPercent}% OFF
                </span>
                {promo.badge ? (
                  <span className="border border-accent/40 bg-[#fbf5ef] px-2 py-0.5 text-[0.62rem] font-medium uppercase tracking-[0.14em] text-[#7c4920]">
                    {promo.badge}
                  </span>
                ) : null}
              </div>
              <div className="flex flex-wrap items-baseline gap-3">
                <p className="text-xl font-medium text-ink">{formatXAF(promo.effectivePrice)}</p>
                <p className="text-sm text-muted line-through">{formatXAF(promo.originalPrice)}</p>
              </div>
              <p className="text-xs text-[#7c4920]">
                {locale === "fr"
                  ? `Économisez ${formatXAF(promo.savings)}${promo.endsAt ? ` · jusqu'au ${formatDate(promo.endsAt)}` : ""}`
                  : `You save ${formatXAF(promo.savings)}${promo.endsAt ? ` · ends ${formatDate(promo.endsAt)}` : ""}`}
              </p>
            </div>
          ) : (
            <p className="mt-3 text-lg">{formatXAF(data.product.basePrice)}</p>
          )}
          <p className="mt-4 text-sm leading-relaxed text-ink-soft">{pdesc}</p>

          <AddToCart
            productId={data.product.id}
            basePrice={displayPrice}
            variants={data.variants.map((v) => {
              const regular = v.priceOverride ?? data.product.basePrice;
              return {
                id: v.id,
                size: v.size,
                colour: v.colour,
                stockQty: v.stockQty,
                price: promo.isActive ? Math.min(regular, promo.effectivePrice) : regular,
              };
            })}
            initiallySaved={saved}
            signedIn={Boolean(user)}
            locale={locale}
            codEnabled={settings.cod_enabled === "true"}
            name={pname}
            slug={data.product.slug}
            image={data.images[0]?.url ?? ""}
            description={pdesc}
          />

          <div className="mt-8 space-y-3 text-sm">
            <Detail title={t(locale, "pdp.details")}>{pick(locale, data.product.details, data.product.detailsFr)}</Detail>
            <Detail title={t(locale, "pdp.care")}>{pick(locale, data.product.careInstructions, data.product.careInstructionsFr)}</Detail>
            <Detail title={t(locale, "pdp.sizeGuide")}>
              {t(locale, "pdp.sizeGuideBody")}{" "}
              <Link href="/size-guide" className="text-accent link-underline">
                {t(locale, "pdp.sizeGuide")} →
              </Link>
            </Detail>
            <Detail title={t(locale, "pdp.deliveryReturns")}>{t(locale, "pdp.deliveryReturnsBody")}</Detail>
          </div>

          <p className="mt-5 text-xs text-ink-soft">
            <Link href="/offers-rewards" className="text-accent link-underline">
              {locale === "fr"
                ? "Voir les offres exclusives, codes promo et avantages fidélité →"
                : "Explore active offers, coupon codes & loyalty rewards →"}
            </Link>
          </p>

          <div className="mt-4 rounded-sm border border-line bg-accent-soft/40 p-4">
            <p className="text-sm text-ink-soft">
              {t(locale, "pdp.askBody")}
            </p>
            <a
              className="btn btn-ghost mt-1 px-0 text-accent"
              href={waLink(
                settings.whatsapp_number,
                `Hello OSSZ Collections, I would like to ask about the ${pname}.`,
              )}
              target="_blank"
              rel="noreferrer"
            >
              {t(locale, "pdp.askWa")}
            </a>
          </div>
        </div>
      </div>

      {/* 6. Individual Product Pages promotional media */}
      <PromoMediaStrip
        placement="product_pages"
        productId={data.product.id}
        categoryId={data.product.categoryId}
        collectionId={data.product.collectionId}
        compact
        className="mt-12"
      />

      <section className="mt-20">
        <h2 className="display text-2xl">{t(locale, "pdp.alsoLike")}</h2>
        <div className="mt-8">
          <ProductGrid products={related.filter((p) => p.slug !== slug).slice(0, 4)} />
        </div>
      </section>
    </div>
  );
}

function Detail({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="group border-b border-line pb-3">
      <summary className="flex cursor-pointer list-none items-center justify-between py-2 text-[0.78rem] tracking-[0.12em] uppercase">
        {title}
        <span className="text-muted transition-transform group-open:rotate-45">+</span>
      </summary>
      <p className="pb-2 text-sm leading-relaxed text-ink-soft">{children}</p>
    </details>
  );
}
