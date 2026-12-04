import Image from "next/image";
import Link from "next/link";
import type { Metadata } from "next";
import { listProducts } from "@/lib/store";
import { OptionSwitch } from "@/components/option-switch";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Rendering — Option A / Option B",
  robots: { index: false, follow: false },
};

/**
 * Side-by-side rendering of the two storefront treatments, so the choice can be
 * made by looking at the real thing rather than by description. Both options
 * read the same live catalogue rows, so neither is a mock-up.
 */
export default async function OptionsPage() {
  const items = await listProducts({ limit: 4 });
  const lead = items[0];
  const second = items[1] ?? items[0];

  const leadImage = lead?.image ?? "/catalogue/editorial-hero.jpg";
  const secondImage = second?.image ?? "/catalogue/editorial-b.jpg";

  return (
    <div className="wrap py-12">
      <header className="max-w-2xl">
        <p className="eyebrow">Rendering comparison</p>
        <h1 className="display mt-3 text-4xl md:text-5xl">Option A and Option B</h1>
        <p className="mt-4 text-sm leading-relaxed text-ink-soft">
          Two treatments of the same storefront, rendered live against the same catalogue
          photography and product data. Switch between them above; nothing here is a mock-up —
          every figure, name and price below is read from the database on each request.
        </p>
      </header>

      <div className="mt-10">
        <OptionSwitch
          a={
            /* ─────────────────────────── OPTION A ─────────────────────────── */
            <section>
              <div className="flex items-baseline justify-between gap-4 border-b border-line pb-3">
                <p className="eyebrow">Option A</p>
                <p className="text-xs text-muted">Editorial — full-bleed, image dominant</p>
              </div>

              <div className="relative mt-5 overflow-hidden bg-ink">
                <Image
                  src={leadImage}
                  alt={lead?.imageAlt ?? "OSSZ Collections editorial"}
                  fill
                  priority
                  sizes="(max-width: 768px) 100vw, 66vw"
                  className="object-cover object-center opacity-80"
                />
                <div
                  aria-hidden
                  className="absolute inset-0 bg-gradient-to-t from-ink via-ink/45 to-ink/5"
                />
                <div className="relative flex min-h-[26rem] flex-col justify-end p-7 md:min-h-[32rem] md:p-10">
                  <p className="eyebrow text-white/70">The {lead?.collectionName ?? "Signature"} edit</p>
                  <h2 className="display mt-3 max-w-xl text-3xl leading-[1.1] text-white md:text-5xl">
                    {lead?.name ?? "The indigo agbada, cut for the season"}
                  </h2>
                  <p className="mt-4 max-w-md text-sm leading-relaxed text-white/75">
                    One photograph, one statement, one action. The name and the price carry the
                    page; everything else gets out of the way.
                  </p>
                  <div className="mt-7 flex flex-wrap items-center gap-4">
                    <Link href="/shop" className="btn btn-primary bg-white text-ink hover:bg-accent hover:text-white">
                      Shop the edit
                    </Link>
                    {lead ? (
                      <p className="text-sm text-white/70">
                        {lead.name} · <span className="font-mono">{lead.basePrice.toLocaleString("en-US")} FCFA</span>
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                {[
                  ["Photography", "Full bleed, edge to edge"],
                  ["Typography", "Oversized light display, overlaid"],
                  ["Best for", "Campaigns and first impressions"],
                ].map(([k, v]) => (
                  <div key={k} className="border border-line bg-paper p-4">
                    <p className="eyebrow">{k}</p>
                    <p className="mt-2 text-sm text-ink-soft">{v}</p>
                  </div>
                ))}
              </div>
            </section>
          }
          b={
            /* ─────────────────────────── OPTION B ─────────────────────────── */
            <section>
              <div className="flex items-baseline justify-between gap-4 border-b border-line pb-3">
                <p className="eyebrow">Option B</p>
                <p className="text-xs text-muted">Atelier — split, type and image in balance</p>
              </div>

              <div className="mt-5 grid gap-8 border border-line bg-paper p-7 md:grid-cols-2 md:p-10">
                <div className="flex flex-col justify-center">
                  <p className="eyebrow">Made in Douala</p>
                  <h2 className="display mt-3 text-3xl leading-[1.12] md:text-4xl">
                    {second?.name ?? "The atelier essentials"}
                  </h2>
                  <p className="mt-4 text-sm leading-relaxed text-ink-soft">
                    The same house, told quietly. A column of type beside the garment — the
                    measure, the cloth and the fitting appointment all within one screen, without
                    the image having to shout.
                  </p>

                  <div className="mt-7 flex flex-wrap gap-3">
                    <Link href="/shop" className="btn btn-primary">
                      Browse the collection
                    </Link>
                    <Link href="/appointments" className="btn btn-secondary">
                      Book a fitting
                    </Link>
                  </div>

                  <dl className="mt-9 grid grid-cols-3 gap-5 border-t border-line pt-6">
                    {[
                      ["Pieces", String(items.length || 0)],
                      ["Colours", String(second?.colours.length || 0)],
                      ["Sizes", String(second?.sizes.length || 0)],
                    ].map(([k, v]) => (
                      <div key={k}>
                        <dt className="eyebrow">{k}</dt>
                        <dd className="display mt-1.5 text-2xl">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </div>

                <figure className="m-0">
                  <div className="relative aspect-[3/4] w-full overflow-hidden border border-line">
                    <Image
                      src={secondImage}
                      alt={second?.imageAlt ?? "OSSZ Collections atelier"}
                      fill
                      sizes="(max-width: 768px) 100vw, 40vw"
                      className="object-cover object-center"
                    />
                  </div>
                  <figcaption className="mt-3 flex items-baseline justify-between gap-4 text-xs text-muted">
                    <span>{second?.collectionName ?? "Atelier essentials"}</span>
                    {second ? (
                      <span className="font-mono text-ink-soft">
                        {second.basePrice.toLocaleString("en-US")} FCFA
                      </span>
                    ) : null}
                  </figcaption>
                </figure>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                {[
                  ["Photography", "Framed, with caption"],
                  ["Typography", "Display type in its own column"],
                  ["Best for", "Considered buying and fittings"],
                ].map(([k, v]) => (
                  <div key={k} className="border border-line bg-paper p-4">
                    <p className="eyebrow">{k}</p>
                    <p className="mt-2 text-sm text-ink-soft">{v}</p>
                  </div>
                ))}
              </div>
            </section>
          }
        />
      </div>

      <p className="mt-12 border-t border-line pt-6 text-xs leading-relaxed text-muted">
        Both treatments share the same design tokens — ink, canvas, paper, the clay accent and the
        Poppins display voice — so whichever is chosen, the rest of the site already agrees with it.
      </p>
    </div>
  );
}
