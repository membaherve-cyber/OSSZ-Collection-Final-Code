import Image from "next/image";
import Link from "next/link";
import type { Metadata } from "next";
import {
  ArrowDown,
  ArrowRight,
  Award,
  Calendar,
  Crown,
  Gift,
  Heart,
  Layers,
  Percent,
  ShoppingBag,
  Sparkles,
  Star,
} from "lucide-react";
import { canEnterBackOffice, getCurrentUser } from "@/lib/auth";
import { getLocale } from "@/lib/locale-server";
import { getSettings } from "@/lib/store";
import {
  getCustomerLoyaltySummary,
  listActiveCampaigns,
  listPromotionalProducts,
  listVisibleCoupons,
  parseLoyaltyConfig,
  type LoyaltyBenefitKey,
} from "@/lib/offers";
import { PromoProductsSection } from "@/components/offers/promo-products-section";
import { CouponsGrid } from "@/components/offers/coupons-grid";
import { ConciergeOffersCta } from "@/components/offers/concierge-cta";
import { PromoMediaStrip } from "@/components/promo-media-strip";
import { formatDate, formatDateTime, formatXAF } from "@/lib/utils";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  const fr = locale === "fr";
  const title = fr
    ? "OSSZ Collection | Offres Exclusives, Codes Promo & Fidélité"
    : "OSSZ Collection | Exclusive Offers, Coupons & Loyalty Rewards";
  const description = fr
    ? "Découvrez les promotions mode exclusives, les codes promo actifs et les avantages fidélité chez OSSZ Collection. Profitez de plus de valeur à chaque commande."
    : "Discover exclusive fashion promotions, special coupon codes and loyalty rewards at OSSZ Collection. Shop your favourite styles and enjoy more benefits.";

  return {
    title: { absolute: title },
    description,
    alternates: {
      canonical: "https://osszcollections.cm/offers-rewards",
    },
    openGraph: {
      title,
      description,
      url: "https://osszcollections.cm/offers-rewards",
      type: "website",
      locale: fr ? "fr_FR" : "en_GB",
      images: [
        {
          url: "/catalogue/editorial-hero.jpg",
          alt: "OSSZ Collection Offers & Rewards",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: ["/catalogue/editorial-hero.jpg"],
    },
  };
}

function benefitIcon(key: LoyaltyBenefitKey) {
  switch (key) {
    case "exclusive_discounts":
      return Percent;
    case "birthday_rewards":
      return Gift;
    case "shopping_privileges":
      return Crown;
    case "redemption_offers":
      return Award;
    case "early_access":
      return Star;
    case "personalized_offers":
      return Heart;
    default:
      return Sparkles;
  }
}

export default async function OffersRewardsPage() {
  const now = new Date();
  const [locale, user, settings] = await Promise.all([
    getLocale(),
    getCurrentUser(),
    getSettings(),
  ]);
  const fr = locale === "fr";
  const loyalty = parseLoyaltyConfig(settings);

  const [promoProducts, visibleCoupons, campaigns, memberLoyalty] = await Promise.all([
    listPromotionalProducts(locale, now),
    listVisibleCoupons({ user, locale, now }),
    listActiveCampaigns(locale, now),
    user ? getCustomerLoyaltySummary(user, loyalty) : Promise.resolve(null),
  ]);

  const personalCoupons = visibleCoupons.filter((c) => c.isPersonalReward);
  const isBackOffice = Boolean(user && canEnterBackOffice(user.role));

  // Structured data (WebPage + BreadcrumbList + active Offer list)
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": "https://osszcollections.cm/offers-rewards#webpage",
        url: "https://osszcollections.cm/offers-rewards",
        name: "OSSZ Collection | Exclusive Offers, Coupons & Loyalty Rewards",
        description:
          "Discover exclusive fashion promotions, special coupon codes and loyalty rewards at OSSZ Collection.",
        inLanguage: fr ? "fr" : "en",
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            name: fr ? "Accueil" : "Home",
            item: "https://osszcollections.cm",
          },
          {
            "@type": "ListItem",
            position: 2,
            name: fr ? "Offres & Fidélité" : "Offers & Rewards",
            item: "https://osszcollections.cm/offers-rewards",
          },
        ],
      },
      ...(promoProducts.length > 0
        ? [
            {
              "@type": "ItemList",
              name: "OSSZ Collection Exclusive Offers",
              numberOfItems: promoProducts.length,
              itemListElement: promoProducts.slice(0, 12).map((p, idx) => ({
                "@type": "ListItem",
                position: idx + 1,
                url: `https://osszcollections.cm/product/${p.slug}`,
                name: p.name,
                item: {
                  "@type": "Product",
                  name: p.name,
                  image: p.image.startsWith("/")
                    ? `https://osszcollections.cm${p.image}`
                    : p.image,
                  offers: {
                    "@type": "Offer",
                    price: p.promoPrice,
                    priceCurrency: "XAF",
                    ...(p.promoEndsAt ? { priceValidUntil: p.promoEndsAt.slice(0, 10) } : {}),
                    availability: p.inStock
                      ? "https://schema.org/InStock"
                      : "https://schema.org/OutOfStock",
                    url: `https://osszcollections.cm/product/${p.slug}`,
                  },
                },
              })),
            },
          ]
        : []),
    ],
  };

  const awardLabel =
    loyalty.awardOn === "paid"
      ? fr
        ? "payée"
        : "paid"
      : loyalty.awardOn === "placed"
        ? fr
          ? "validée"
          : "placed"
        : fr
          ? "livrée"
          : "delivered";

  const hasEarnRatio = loyalty.enabled && loyalty.pointsPerUnit > 0 && loyalty.spendUnitXaf > 0;
  const hasRedeemValue = loyalty.enabled && loyalty.pointValueXaf > 0;

  const infographicSteps = [
    {
      num: "01",
      tag: fr ? "ÉTAPE 1 : ACHETEZ" : "STEP 1: SHOP",
      title: fr ? "Shop" : "Shop",
      body: fr
        ? "Parcourez nos collections et commandez vos pièces préférées en ligne ou en boutique."
        : "Browse our collections and purchase your favourite products online or at the atelier.",
      meta: fr ? "Catalogue complet OSSZ" : "All eligible collections",
      Icon: ShoppingBag,
    },
    {
      num: "02",
      tag: fr ? "ÉTAPE 2 : CUMULEZ" : "STEP 2: EARN",
      title: fr ? "Earn" : "Earn",
      body: fr
        ? "Gagnez des points fidélité ou des avantages selon les règles officielles en vigueur chez OSSZ."
        : "Earn loyalty points or benefits according to the active OSSZ loyalty rules.",
      meta: hasEarnRatio
        ? fr
          ? `${loyalty.pointsPerUnit} pt / ${formatXAF(loyalty.spendUnitXaf)}`
          : `${loyalty.pointsPerUnit} pt per ${formatXAF(loyalty.spendUnitXaf)}`
        : fr
          ? "Défini dans le back-office"
          : "Per live Backoffice rules",
      Icon: Sparkles,
    },
    {
      num: "03",
      tag: fr ? "ÉTAPE 3 : ACCUMULEZ" : "STEP 3: ACCUMULATE",
      title: fr ? "Accumulate" : "Accumulate",
      body: fr
        ? "Vos achats éligibles alimentent automatiquement votre solde fidélité personnel."
        : "Your eligible purchases and activities contribute directly to your loyalty balance.",
      meta:
        loyalty.enabled && loyalty.tiers.length > 0
          ? fr
            ? `${loyalty.tiers.length} palier${loyalty.tiers.length > 1 ? "s" : ""} membre`
            : `${loyalty.tiers.length} member tier${loyalty.tiers.length > 1 ? "s" : ""}`
          : loyalty.enabled
            ? fr
              ? `Crédité : commande ${awardLabel}`
              : `Credited once ${awardLabel}`
            : fr
              ? "Suivi dans votre compte"
              : "Tracked in your account",
      Icon: Layers,
    },
    {
      num: "04",
      tag: fr ? "ÉTAPE 4 : ÉCHANGEZ" : "STEP 4: REDEEM",
      title: fr ? "Redeem" : "Redeem",
      body: fr
        ? "Utilisez vos récompenses accumulées selon les options d'échange disponibles."
        : "Use your accumulated rewards according to the available redemption options.",
      meta: hasRedeemValue
        ? `1 pt = ${formatXAF(loyalty.pointValueXaf)}`
        : loyalty.enabled && loyalty.minRedeemPoints > 0
          ? fr
            ? `Dès ${loyalty.minRedeemPoints} pts`
            : `From ${loyalty.minRedeemPoints} pts`
          : fr
            ? "Selon options actives"
            : "Per active reward options",
      Icon: Gift,
    },
  ];

  const heroPrimaryImg =
    promoProducts[0]?.image || "/catalogue/editorial-hero.jpg";
  const heroSecondaryImg =
    promoProducts[1]?.image || "/catalogue/ivory-occasion-gown-1.jpg";

  return (
    <div className="bg-paper text-ink overflow-x-clip">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />

      {/* ================================================================ */}
      {/* SECTION A: HERO BANNER                                           */}
      {/* ================================================================ */}
      <section
        aria-labelledby="offers-hero-heading"
        className="relative border-b border-line bg-[#141311] text-white"
      >
        <div className="wrap grid min-h-[560px] items-center gap-10 py-16 md:py-20 lg:grid-cols-[1.15fr_0.85fr] lg:gap-14 lg:py-24">
          <div className="relative z-10 max-w-2xl">
            <nav aria-label="Breadcrumb" className="mb-6 text-[0.7rem] uppercase tracking-[0.2em] text-white/65">
              <Link href="/" className="hover:text-white">
                {fr ? "Accueil" : "Home"}
              </Link>
              <span className="mx-2">/</span>
              <span className="text-white">{fr ? "Offres & Fidélité" : "Offers & Rewards"}</span>
            </nav>

            <p className="inline-flex items-center gap-2 border border-white/20 bg-white/5 px-3 py-1.5 text-[0.65rem] font-medium uppercase tracking-[0.24em] text-white/90">
              <Sparkles className="h-3 w-3 text-[#d4a373]" aria-hidden />
              {fr ? "OSSZ Collection · Privilèges" : "OSSZ Collection · Offers & Rewards"}
            </p>

            <h1
              id="offers-hero-heading"
              className="display mt-6 text-[clamp(2.25rem,5.2vw,4rem)] font-light leading-[1.06] tracking-[-0.025em] text-white"
            >
              {fr ? (
                <>
                  PLUS DE STYLE.
                  <br />
                  PLUS D&apos;ÉCONOMIES.
                  <br />
                  <span className="text-[#e3c3a3]">PLUS DE RÉCOMPENSES.</span>
                </>
              ) : (
                <>
                  MORE STYLE.
                  <br />
                  MORE SAVINGS.
                  <br />
                  <span className="text-[#e3c3a3]">MORE REWARDS.</span>
                </>
              )}
            </h1>

            <p className="mt-6 max-w-xl text-sm leading-relaxed text-white/80 sm:text-base">
              {fr
                ? "Découvrez nos offres exclusives, profitez de remises spéciales, débloquez des récompenses et obtenez plus de valeur à chaque achat chez OSSZ Collection."
                : "Discover exclusive offers, enjoy special discounts, unlock rewards and get more value every time you shop at OSSZ Collection."}
            </p>

            {/* Three prominent smooth-scroll CTA buttons */}
            <div className="mt-9 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              <a
                href="#promotions"
                className="btn min-h-[46px] bg-white px-6 text-ink hover:bg-accent hover:text-white"
              >
                <span>{fr ? "Voir les promotions" : "Shop Promotions"}</span>
                <ArrowDown className="h-3.5 w-3.5" aria-hidden />
              </a>
              <a
                href="#coupons"
                className="btn min-h-[46px] border border-white/45 bg-transparent px-6 text-white hover:border-white hover:bg-white hover:text-ink"
              >
                <span>{fr ? "Explorer les coupons" : "Explore Coupons"}</span>
              </a>
              <a
                href="#loyalty"
                className="btn min-h-[46px] border border-white/25 bg-white/8 px-6 text-white backdrop-blur-xs hover:border-[#e3c3a3] hover:bg-[#e3c3a3] hover:text-ink"
              >
                <span>{fr ? "Découvrir la fidélité" : "Discover Rewards"}</span>
              </a>
            </div>

            {/* Live Backoffice snapshot strip (100% factual database counts) */}
            <dl className="mt-10 grid max-w-lg grid-cols-3 gap-6 border-t border-white/15 pt-6">
              <div>
                <dt className="text-[0.62rem] uppercase tracking-[0.2em] text-white/60">
                  {fr ? "Pièces en promo" : "Active offers"}
                </dt>
                <dd className="display mt-1 text-2xl text-white">{promoProducts.length}</dd>
              </div>
              <div>
                <dt className="text-[0.62rem] uppercase tracking-[0.2em] text-white/60">
                  {fr ? "Codes actifs" : "Active coupons"}
                </dt>
                <dd className="display mt-1 text-2xl text-white">{visibleCoupons.length}</dd>
              </div>
              <div>
                <dt className="text-[0.62rem] uppercase tracking-[0.2em] text-white/60">
                  {fr ? "Fidélité" : "Loyalty"}
                </dt>
                <dd className="display mt-1 text-2xl text-[#e3c3a3]">
                  {loyalty.enabled
                    ? fr
                      ? "Actif"
                      : "Active"
                    : fr
                      ? "Aperçu"
                      : "4 Steps"}
                </dd>
              </div>
            </dl>
          </div>

          {/* Editorial dual-frame fashion photography */}
          <div className="relative mx-auto grid w-full max-w-md grid-cols-12 items-end gap-3 lg:max-w-none">
            <div className="relative col-span-8 aspect-[3/4] overflow-hidden border border-white/15 bg-[#1f1d1a]">
              <Image
                src={heroPrimaryImg}
                alt={
                  fr
                    ? "Silhouette éditoriale OSSZ Collection — Offres & Fidélité"
                    : "OSSZ Collection editorial tailoring — Exclusive Offers & Rewards"
                }
                fill
                priority
                sizes="(min-width: 1024px) 32vw, 65vw"
                quality={85}
                className="object-cover object-top"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-transparent" />
              <div className="absolute inset-x-4 bottom-4 flex items-center justify-between text-[0.62rem] uppercase tracking-[0.2em] text-white/85">
                <span>Douala Atelier</span>
                <span>XAF / FCFA</span>
              </div>
            </div>
            <div className="col-span-4 space-y-3">
              <div className="relative aspect-[3/4] overflow-hidden border border-white/15 bg-[#1f1d1a]">
                <Image
                  src={heroSecondaryImg}
                  alt={
                    fr
                      ? "Pièce couture OSSZ Collection"
                      : "OSSZ Collection contemporary luxury piece"
                  }
                  fill
                  sizes="(min-width: 1024px) 16vw, 32vw"
                  quality={75}
                  className="object-cover object-top"
                />
              </div>
              <div className="border border-white/15 bg-white/5 p-3.5 text-center backdrop-blur-xs">
                <p className="text-[0.58rem] uppercase tracking-[0.22em] text-white/65">
                  {fr ? "Livraison" : "Store pickup"}
                </p>
                <p className="mt-1 text-xs font-medium text-white">
                  {fr ? "Offerte en boutique" : "Complimentary"}
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ================================================================ */}
      {/* PERSONALIZED MEMBER SUMMARY (Authenticated visitors ONLY)        */}
      {/* ================================================================ */}
      {user && memberLoyalty ? (
        <section
          aria-label={fr ? "Votre résumé fidélité" : "Your personalized rewards summary"}
          className="border-b border-line bg-[#faf8f5]"
        >
          <div className="wrap py-8">
            <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <p className="text-[0.66rem] font-medium uppercase tracking-[0.22em] text-[#7c4920]">
                  {fr ? "Espace membre reconnu" : "Recognised member"}
                </p>
                <h2 className="display mt-1 text-2xl text-ink">
                  {fr
                    ? `Ravi de vous revoir, ${(user.fullName || user.email).split(" ")[0]}`
                    : `Welcome back, ${(user.fullName || user.email).split(" ")[0]}`}
                </h2>
                <p className="mt-1 text-xs text-[#5c564f]">
                  {memberLoyalty.currentTier
                    ? `${fr ? "Statut" : "Status"}: ${memberLoyalty.currentTier.name}`
                    : loyalty.enabled
                      ? `${loyalty.programName} ${fr ? "Membre" : "Member"}`
                      : fr
                        ? "Compte client OSSZ vérifié"
                        : "Verified OSSZ Collection account"}
                  {memberLoyalty.nextTier
                    ? ` · ${memberLoyalty.pointsToNextTier} ${fr ? "pts avant" : "pts to"} ${memberLoyalty.nextTier.name}`
                    : ""}
                </p>
              </div>

              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <div className="border border-line bg-paper px-4 py-3">
                  <dt className="text-[0.62rem] uppercase tracking-[0.16em] text-[#5c564f]">
                    {fr ? "Points disponibles" : "Available points"}
                  </dt>
                  <dd className="display mt-1 text-2xl text-ink">
                    {memberLoyalty.availablePoints.toLocaleString("en-US")}
                  </dd>
                </div>
                <div className="border border-line bg-paper px-4 py-3">
                  <dt className="text-[0.62rem] uppercase tracking-[0.16em] text-[#5c564f]">
                    {fr ? "Coupons éligibles" : "Eligible coupons"}
                  </dt>
                  <dd className="display mt-1 text-2xl text-ink">
                    {visibleCoupons.length}
                    {personalCoupons.length > 0 ? (
                      <span className="ml-1.5 text-xs font-sans text-[#7c4920]">
                        ({personalCoupons.length} {fr ? "privé" : "personal"})
                      </span>
                    ) : null}
                  </dd>
                </div>
                <div className="border border-line bg-paper px-4 py-3">
                  <dt className="text-[0.62rem] uppercase tracking-[0.16em] text-[#5c564f]">
                    {fr ? "Commandes" : "Orders"}
                  </dt>
                  <dd className="display mt-1 text-2xl text-ink">{memberLoyalty.orderCount}</dd>
                </div>
                <div className="border border-line bg-paper px-4 py-3">
                  <dt className="text-[0.62rem] uppercase tracking-[0.16em] text-[#5c564f]">
                    {fr ? "Récompenses" : "Reward value"}
                  </dt>
                  <dd className="display mt-1 text-xl text-ink">
                    {memberLoyalty.redeemableValueXaf !== null
                      ? formatXAF(memberLoyalty.redeemableValueXaf)
                      : "—"}
                  </dd>
                </div>
              </dl>

              <div className="flex flex-wrap gap-2.5 shrink-0">
                <Link href="/account/rewards" className="btn btn-primary btn-sm min-h-[42px]">
                  {fr ? "Voir mes récompenses" : "View My Rewards"}
                </Link>
              </div>
            </div>

            {memberLoyalty.recentActivity.length > 0 ? (
              <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line pt-4 text-xs text-ink-soft">
                <span className="font-medium uppercase tracking-[0.16em] text-[#5c564f]">
                  {fr ? "Activité récente :" : "Recent activity:"}
                </span>
                {memberLoyalty.recentActivity.slice(0, 3).map((tx) => (
                  <span key={tx.id} className="inline-flex items-center gap-1.5">
                    <span
                      className={`font-mono font-semibold ${
                        tx.points >= 0 ? "text-emerald-800" : "text-red-700"
                      }`}
                    >
                      {tx.points >= 0 ? `+${tx.points}` : tx.points} pts
                    </span>
                    <span className="text-[#5c564f]">
                      {tx.description} ({formatDateTime(tx.createdAt)})
                    </span>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* ================================================================ */}
      {/* SECTION B: PRODUCTS ON PROMOTION                                 */}
      {/* ================================================================ */}
      <section
        id="promotions"
        aria-labelledby="promotions-heading"
        className="scroll-mt-24 bg-paper py-20 md:py-24"
      >
        <div className="wrap">
          <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div className="max-w-2xl">
              <p className="text-[0.68rem] font-medium uppercase tracking-[0.24em] text-[#5c564f]">
                {fr ? "Sélection à durée limitée" : "Selected promotional pieces"}
              </p>
              <h2
                id="promotions-heading"
                className="display mt-2 text-3xl text-ink md:text-5xl"
              >
                {fr ? "OFFRES EXCLUSIVES" : "EXCLUSIVE OFFERS"}
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-ink-soft sm:text-base">
                {fr
                  ? "Découvrez une sélection de pièces à des prix exceptionnels. Ces offres sont disponibles pour une durée limitée."
                  : "Discover selected pieces at exceptional prices. These offers are available for a limited time."}
              </p>
            </div>
            <Link
              href="/shop"
              className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-[0.16em] text-ink link-underline self-start md:self-auto"
            >
              <span>{fr ? "Toute la boutique" : "Explore full shop"}</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>

          <PromoProductsSection
            initialProducts={promoProducts}
            serverNowMs={now.getTime()}
            locale={locale}
            hasActiveCoupons={visibleCoupons.length > 0}
            isBackOffice={isBackOffice}
          />
        </div>
      </section>

      {/* ================================================================ */}
      {/* SECTION C: COUPONS AND SPECIAL DISCOUNTS                         */}
      {/* ================================================================ */}
      <section
        id="coupons"
        aria-labelledby="coupons-heading"
        className="scroll-mt-24 border-y border-line bg-canvas py-20 md:py-24"
      >
        <div className="wrap">
          <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div className="max-w-2xl">
              <p className="text-[0.68rem] font-medium uppercase tracking-[0.24em] text-[#5c564f]">
                {fr ? "Codes promo vérifiés" : "Coupons & special discounts"}
              </p>
              <h2
                id="coupons-heading"
                className="display mt-2 text-3xl text-ink md:text-5xl"
              >
                {fr ? "DÉBLOQUEZ PLUS D'ÉCONOMIES" : "UNLOCK EXTRA SAVINGS"}
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-ink-soft sm:text-base">
                {fr
                  ? "Profitez encore davantage de vos achats grâce aux codes promo officiels OSSZ Collection. Copiez un code et appliquez-le dans votre panier."
                  : "Get even more value from your purchases with exclusive OSSZ Collection coupon codes. All rules and expiry dates are enforced automatically at checkout."}
              </p>
            </div>
            <Link
              href="/cart"
              className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-[0.16em] text-ink link-underline self-start md:self-auto"
            >
              <span>{fr ? "Appliquer dans mon panier" : "Apply in my cart"}</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>

          {/* 11. Dedicated Promotions Page promotional media */}
          <PromoMediaStrip placement="promotions_page" className="mt-8" />

          <CouponsGrid coupons={visibleCoupons} locale={locale} />
        </div>
      </section>

      {/* ================================================================ */}
      {/* SECTION D: LOYALTY PROGRAM INFOGRAPHIC                           */}
      {/* ================================================================ */}
      <section
        id="loyalty"
        aria-labelledby="loyalty-heading"
        className="scroll-mt-24 bg-paper py-20 md:py-24"
      >
        <div className="wrap">
          <div className="mx-auto max-w-3xl text-center">
            <p className="text-[0.68rem] font-medium uppercase tracking-[0.24em] text-[#5c564f]">
              {loyalty.programName}
            </p>
            <h2
              id="loyalty-heading"
              className="display mt-2 text-3xl text-ink md:text-5xl"
            >
              {fr
                ? "CHAQUE ACHAT VOUS RAPPROCHE DE PLUS DE RÉCOMPENSES"
                : "EVERY PURCHASE BRINGS YOU CLOSER TO MORE REWARDS"}
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-ink-soft sm:text-base">
              {fr
                ? "Acheter chez OSSZ Collection s'accompagne d'avantages. Rejoignez notre programme de fidélité et profitez de récompenses au fil de vos commandes."
                : "Shopping at OSSZ Collection comes with benefits. Join our loyalty program and enjoy rewards as you continue shopping."}
            </p>
          </div>

          {/* 4-Step Illustrated Architectural Infographic */}
          <div className="relative mt-14">
            {/* Desktop connecting hairline across medallions */}
            <div
              aria-hidden
              className="pointer-events-none absolute left-[12.5%] right-[12.5%] top-9 hidden h-px bg-line md:block"
            />
            <ol className="grid gap-8 md:grid-cols-4 md:gap-6">
              {infographicSteps.map((step, index) => {
                const Icon = step.Icon;
                return (
                  <li
                    key={step.num}
                    className="relative flex flex-row gap-5 md:flex-col md:items-center md:text-center"
                  >
                    {/* Mobile vertical connecting line */}
                    {index < infographicSteps.length - 1 ? (
                      <span
                        aria-hidden
                        className="absolute bottom-[-2rem] left-[2.15rem] top-[4.5rem] w-px bg-line md:hidden"
                      />
                    ) : null}

                    {/* Step medallion */}
                    <div className="relative z-10 flex h-[4.5rem] w-[4.5rem] shrink-0 items-center justify-center rounded-full border border-ink/20 bg-paper shadow-[0_10px_28px_-20px_rgba(27,25,23,0.35)]">
                      <Icon className="h-6 w-6 text-ink" strokeWidth={1.5} aria-hidden />
                      <span className="absolute -right-1 -top-1 flex h-6 w-6 items-center justify-center rounded-full bg-ink font-mono text-[0.62rem] font-semibold text-white">
                        {step.num}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1 border-b border-line/70 pb-6 md:border-b-0 md:pb-0">
                      <p className="text-[0.64rem] font-medium uppercase tracking-[0.22em] text-[#7c4920]">
                        {step.tag}
                      </p>
                      <h3 className="display mt-1.5 text-2xl text-ink">{step.title}</h3>
                      <p className="mt-2.5 text-sm leading-relaxed text-ink-soft">{step.body}</p>
                      <p className="mt-3 inline-block rounded-full border border-line bg-canvas px-3 py-1 text-[0.66rem] font-medium tracking-wide text-[#5c564f]">
                        {step.meta}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>

          {/* Live Backoffice Loyalty Rules Card (Zero Invented Numbers) */}
          {loyalty.enabled ? (
            <div className="mt-12 border border-line bg-canvas p-6 sm:p-8">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-4">
                <h3 className="text-xs font-medium uppercase tracking-[0.2em] text-ink">
                  {fr
                    ? `Règles officielles · ${loyalty.programName}`
                    : `Official program rules · ${loyalty.programName}`}
                </h3>
                <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[0.65rem] font-medium text-emerald-800">
                  {fr ? "Actif" : "Active"}
                </span>
              </div>

              <dl className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <dt className="text-[0.66rem] uppercase tracking-[0.16em] text-[#5c564f]">
                    {fr ? "Barème de gain" : "Earning ratio"}
                  </dt>
                  <dd className="mt-1.5 text-sm font-medium text-ink">
                    {hasEarnRatio
                      ? fr
                        ? `${loyalty.pointsPerUnit} point(s) par ${formatXAF(loyalty.spendUnitXaf)}`
                        : `${loyalty.pointsPerUnit} point(s) per ${formatXAF(loyalty.spendUnitXaf)}`
                      : fr
                        ? "Non configuré"
                        : "Configured by studio"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[0.66rem] uppercase tracking-[0.16em] text-[#5c564f]">
                    {fr ? "Valeur d'échange" : "Redemption value"}
                  </dt>
                  <dd className="mt-1.5 text-sm font-medium text-ink">
                    {hasRedeemValue
                      ? `1 point = ${formatXAF(loyalty.pointValueXaf)}`
                      : fr
                        ? "Selon récompenses actives"
                        : "Per available reward"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[0.66rem] uppercase tracking-[0.16em] text-[#5c564f]">
                    {fr ? "Seuil d'échange" : "Minimum threshold"}
                  </dt>
                  <dd className="mt-1.5 text-sm font-medium text-ink">
                    {loyalty.minRedeemPoints > 0
                      ? `${loyalty.minRedeemPoints} points`
                      : fr
                        ? "Aucun minimum"
                        : "No minimum threshold"}
                  </dd>
                </div>
                <div>
                  <dt className="text-[0.66rem] uppercase tracking-[0.16em] text-[#5c564f]">
                    {fr ? "Attribution des points" : "Points credited"}
                  </dt>
                  <dd className="mt-1.5 text-sm font-medium text-ink">
                    {fr ? `À la commande ${awardLabel}` : `When order is ${awardLabel}`}
                  </dd>
                </div>
              </dl>

              {loyalty.eligibilityNote || loyalty.redemptionNote ? (
                <div className="mt-6 grid gap-4 border-t border-line pt-5 text-xs leading-relaxed text-ink-soft sm:grid-cols-2">
                  {loyalty.eligibilityNote ? (
                    <div>
                      <p className="font-medium uppercase tracking-[0.14em] text-[#5c564f]">
                        {fr ? "Éligibilité" : "Eligibility conditions"}
                      </p>
                      <p className="mt-1">{loyalty.eligibilityNote}</p>
                    </div>
                  ) : null}
                  {loyalty.redemptionNote ? (
                    <div>
                      <p className="font-medium uppercase tracking-[0.14em] text-[#5c564f]">
                        {fr ? "Conditions d'échange" : "Redemption instructions"}
                      </p>
                      <p className="mt-1">{loyalty.redemptionNote}</p>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {loyalty.tiers.length > 0 ? (
                <div className="mt-6 border-t border-line pt-5">
                  <p className="text-[0.66rem] font-medium uppercase tracking-[0.18em] text-[#5c564f]">
                    {fr ? "Paliers fidélité" : "Member tiers"}
                  </p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-3">
                    {loyalty.tiers.map((tier) => (
                      <div key={tier.name} className="border border-line bg-paper p-4">
                        <p className="font-medium text-ink">{tier.name}</p>
                        <p className="mt-0.5 font-mono text-xs text-[#7c4920]">
                          {tier.minPoints.toLocaleString("en-US")}+ pts
                        </p>
                        {tier.note ? (
                          <p className="mt-1.5 text-xs text-ink-soft">{tier.note}</p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="mt-12 border border-line bg-canvas px-6 py-5 text-center text-xs leading-relaxed text-[#5c564f]">
              {fr
                ? "Les barèmes officiels de points, seuils d'échange et valeurs en FCFA s'affichent automatiquement ici dès leur activation dans le back-office OSSZ. Créez votre compte gratuitement pour conserver l'historique de vos commandes."
                : "Official point earning ratios, reward thresholds, and redemption values populate here directly once activated in the OSSZ Backoffice. Create your account now so your order history is automatically linked."}
              {isBackOffice ? (
                <>
                  {" "}
                  <Link href="/admin/coupons#loyalty-config" className="font-medium text-accent underline underline-offset-4">
                    {fr ? "Configurer dans le back-office →" : "Configure in Backoffice →"}
                  </Link>
                </>
              ) : null}
            </div>
          )}

          {/* 10. Loyalty and Rewards Section promotional media */}
          <PromoMediaStrip placement="loyalty_rewards" compact className="mt-10" />

          {/* Loyalty CTAs */}
          <div className="mt-10 flex flex-col items-center justify-center gap-3 sm:flex-row">
            {user ? (
              <Link href="/account/rewards" className="btn btn-primary min-h-[46px] px-7">
                <span>{fr ? "Voir mes récompenses" : "View My Rewards"}</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
            ) : (
              <>
                <Link
                  href="/register?next=/account/rewards"
                  className="btn btn-primary min-h-[46px] px-7"
                >
                  <span>
                    {fr ? "Rejoindre le programme de fidélité" : "Join the Loyalty Program"}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
                <Link
                  href="/login?next=/account/rewards"
                  className="btn btn-secondary min-h-[46px] px-7"
                >
                  {fr ? "Déjà membre ? Voir mes récompenses" : "View My Rewards"}
                </Link>
              </>
            )}
          </div>
        </div>
      </section>

      {/* ================================================================ */}
      {/* SECTION E: LOYALTY BENEFITS (ONLY activated Backoffice benefits) */}
      {/* ================================================================ */}
      <section
        id="benefits"
        aria-labelledby="benefits-heading"
        className="scroll-mt-24 border-t border-line bg-canvas py-20 md:py-24"
      >
        <div className="wrap">
          <div className="max-w-2xl">
            <p className="text-[0.68rem] font-medium uppercase tracking-[0.24em] text-[#5c564f]">
              {fr ? "Avantages membres" : "Member privileges"}
            </p>
            <h2
              id="benefits-heading"
              className="display mt-2 text-3xl text-ink md:text-5xl"
            >
              {fr ? "VOTRE FIDÉLITÉ MÉRITE DES RÉCOMPENSES" : "YOUR LOYALTY DESERVES REWARDS"}
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-ink-soft sm:text-base">
              {loyalty.activeBenefits.length > 0
                ? fr
                  ? "Découvrez les avantages actuellement activés pour les membres OSSZ Collection."
                  : "Explore the member privileges currently activated by the OSSZ Collection house."
                : fr
                  ? "Seuls les avantages officiellement activés par notre atelier sont publiés ci-dessous."
                  : "We only publish benefits that OSSZ Collection has officially activated in our loyalty program."}
            </p>
          </div>

          {loyalty.activeBenefits.length > 0 ? (
            <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {loyalty.activeBenefits.map((benefit) => {
                const Icon = benefitIcon(benefit.key);
                return (
                  <article
                    key={benefit.key}
                    className="flex flex-col border border-line bg-paper p-6 transition-colors duration-200 hover:border-ink/40"
                  >
                    <div className="flex h-11 w-11 items-center justify-center rounded-full border border-line bg-canvas text-accent">
                      <Icon className="h-5 w-5" strokeWidth={1.6} aria-hidden />
                    </div>
                    <h3 className="display mt-5 text-2xl text-ink">{benefit.title}</h3>
                    {benefit.description ? (
                      <p className="mt-2.5 text-sm leading-relaxed text-ink-soft">
                        {benefit.description}
                      </p>
                    ) : null}
                    <span className="mt-auto pt-5 text-[0.65rem] font-medium uppercase tracking-[0.18em] text-emerald-800">
                      {fr ? "Avantage actif" : "Active benefit"}
                    </span>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="mt-10 flex flex-col items-start justify-between gap-4 border border-line bg-paper p-6 sm:flex-row sm:items-center sm:p-8">
              <div className="max-w-xl">
                <h3 className="display text-xl text-ink">
                  {fr
                    ? "Les avantages membres seront affichés ici dès leur activation"
                    : "Official member benefits will appear here once activated"}
                </h3>
                <p className="mt-1.5 text-sm text-ink-soft">
                  {fr
                    ? "En attendant, profitez de nos codes promo actifs et créez un compte pour suivre vos commandes, votre liste d'envies et vos rendez-vous."
                    : "In the meantime, enjoy our active coupon codes above and use your OSSZ account for order tracking, saved addresses, wishlists, and private fittings."}
                </p>
              </div>
              {isBackOffice ? (
                <Link
                  href="/admin/coupons#loyalty-config"
                  className="btn btn-secondary btn-sm shrink-0 min-h-[42px]"
                >
                  {fr ? "Activer les avantages" : "Activate benefits"}
                </Link>
              ) : (
                <Link
                  href={user ? "/account/rewards" : "/register?next=/account/rewards"}
                  className="btn btn-secondary btn-sm shrink-0 min-h-[42px]"
                >
                  {user
                    ? fr
                      ? "Mon espace fidélité"
                      : "My rewards"
                    : fr
                      ? "Créer un compte"
                      : "Join free"}
                </Link>
              )}
            </div>
          )}
        </div>
      </section>

      {/* ================================================================ */}
      {/* SECTION F: CURRENT CAMPAIGNS AND ANNOUNCEMENTS                   */}
      {/* ================================================================ */}
      <section
        id="campaigns"
        aria-labelledby="campaigns-heading"
        className="scroll-mt-24 border-t border-line bg-paper py-20 md:py-24"
      >
        <div className="wrap">
          <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div className="max-w-2xl">
              <p className="text-[0.68rem] font-medium uppercase tracking-[0.24em] text-[#5c564f]">
                {fr ? "Campagnes & annonces" : "Current campaigns & announcements"}
              </p>
              <h2
                id="campaigns-heading"
                className="display mt-2 text-3xl text-ink md:text-5xl"
              >
                {fr ? "L'ACTUALITÉ CHEZ OSSZ" : "WHAT'S HAPPENING AT OSSZ"}
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-ink-soft sm:text-base">
                {fr
                  ? "Collections de saison, campagnes en cours, annonces spéciales et actualités de notre atelier à Douala."
                  : "Seasonal capsules, live campaigns, special shopping events, and house announcements managed directly from our Douala studio."}
              </p>
            </div>
            <div className="flex flex-wrap gap-4 self-start md:self-auto">
              <Link
                href="/collections"
                className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-[0.16em] text-ink link-underline"
              >
                <span>{fr ? "Toutes les collections" : "All collections"}</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
              {isBackOffice ? (
                <Link
                  href="/admin/homepage"
                  className="text-xs font-medium uppercase tracking-[0.16em] text-accent link-underline"
                >
                  {fr ? "Gérer les annonces" : "Manage announcements"}
                </Link>
              ) : null}
            </div>
          </div>

          {campaigns.length > 0 ? (
            <div className="mt-10 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
              {campaigns.map((item, idx) => (
                <article
                  key={item.id}
                  className={`group flex flex-col overflow-hidden border border-line bg-paper transition-colors hover:border-ink/40 ${
                    idx === 0 && campaigns.length >= 3 && item.source === "announcement"
                      ? "md:col-span-2 lg:col-span-2"
                      : ""
                  }`}
                >
                  <Link
                    href={item.ctaHref}
                    className={`relative block overflow-hidden bg-accent-soft ${
                      idx === 0 && campaigns.length >= 3 && item.source === "announcement"
                        ? "aspect-[16/9]"
                        : "aspect-[4/3]"
                    }`}
                  >
                    {item.imageUrl ? (
                      <Image
                        src={item.imageUrl}
                        alt={item.title}
                        fill
                        loading="lazy"
                        sizes="(min-width: 1024px) 33vw, (min-width: 768px) 50vw, 100vw"
                        quality={75}
                        className="object-cover object-top transition-transform duration-700 ease-out group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center bg-[#1b1917] text-xs uppercase tracking-[0.24em] text-white/60">
                        OSSZ Collection
                      </div>
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent" />
                    <span className="absolute left-3 top-3 border border-white/25 bg-ink/80 px-2.5 py-1 text-[0.6rem] font-medium uppercase tracking-[0.18em] text-white backdrop-blur-xs">
                      {item.eyebrow}
                    </span>
                  </Link>

                  <div className="flex flex-1 flex-col p-6">
                    <h3 className="display text-2xl leading-snug text-ink">{item.title}</h3>
                    {item.description ? (
                      <p className="mt-2.5 text-sm leading-relaxed text-ink-soft">
                        {item.description}
                      </p>
                    ) : null}

                    {item.startsAt || item.expiresAt ? (
                      <p className="mt-4 inline-flex items-center gap-1.5 text-xs text-[#5c564f]">
                        <Calendar className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
                        <span>
                          {item.startsAt && item.expiresAt
                            ? `${formatDate(item.startsAt)} — ${formatDate(item.expiresAt)}`
                            : item.expiresAt
                              ? `${fr ? "Jusqu'au" : "Ends"} ${formatDate(item.expiresAt)}`
                              : `${fr ? "Depuis le" : "Started"} ${formatDate(item.startsAt)}`}
                        </span>
                      </p>
                    ) : null}

                    <div className="mt-auto pt-5">
                      <Link
                        href={item.ctaHref}
                        className="btn btn-secondary btn-sm min-h-[42px]"
                      >
                        <span>{item.ctaLabel}</span>
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                      </Link>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="mt-10 border border-line bg-canvas p-10 text-center text-sm text-ink-soft">
              {fr
                ? "Aucune campagne publiée pour le moment."
                : "No scheduled campaigns are published right now."}
            </div>
          )}
        </div>
      </section>

      {/* ================================================================ */}
      {/* SECTION G: AI CONCIERGE INTEGRATION                              */}
      {/* ================================================================ */}
      <section
        id="concierge"
        aria-labelledby="concierge-heading"
        className="scroll-mt-24 bg-[#1b1917] py-20 text-white md:py-24"
      >
        <div className="wrap max-w-4xl text-center">
          <p className="text-[0.68rem] font-medium uppercase tracking-[0.26em] text-[#e3c3a3]">
            {fr ? "Assistance personnalisée en direct" : "Live grounded assistance"}
          </p>
          <h2
            id="concierge-heading"
            className="display mt-3 text-3xl text-white md:text-5xl"
          >
            {fr
              ? "BESOIN D'AIDE POUR TROUVER LA MEILLEURE OFFRE ?"
              : "NEED HELP FINDING THE BEST OFFER?"}
          </h2>
          <p className="mx-auto mt-4 max-w-2xl text-sm leading-relaxed text-white/80 sm:text-base">
            {fr
              ? "Notre Concierge IA OSSZ vous aide à découvrir nos pièces, comprendre les promotions en cours, identifier les codes promo éligibles et tirer le meilleur parti de vos avantages fidélité — uniquement à partir de nos données réelles."
              : "Our OSSZ AI Concierge can help you discover products, understand promotions, find applicable coupons and learn how to maximize your loyalty rewards — grounded strictly in live OSSZ Backoffice data."}
          </p>

          <ConciergeOffersCta locale={locale} />
        </div>
      </section>
    </div>
  );
}
