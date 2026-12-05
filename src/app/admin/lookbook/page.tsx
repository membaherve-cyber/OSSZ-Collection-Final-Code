import Image from "next/image";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { lookbookItems } from "@/db/schema";
import { deleteLookAction } from "@/lib/admin-actions";
import { LookbookForm } from "@/components/admin/lookbook-form";
import { SocialVideoEmbed } from "@/components/social-video-embed";
import { parseVideoLink } from "@/lib/social-video";
import { guardPage } from "@/lib/guard";

export const dynamic = "force-dynamic";

export default async function AdminLookbook() {
  await guardPage("catalogue");
  const looks = await db.select().from(lookbookItems).orderBy(asc(lookbookItems.sortOrder));

  return (
    <div>
      <h1 className="display text-3xl">Lookbook</h1>
      <p className="mt-2 text-sm text-ink-soft">
        Upload editorial images and short videos directly to ImageKit, or link social videos from
        YouTube (including Shorts), Facebook (videos &amp; Reels), Instagram (Posts &amp; Reels), and TikTok.
      </p>

      <LookbookForm defaultSortOrder={looks.length} submitLabel="Add to lookbook" />

      <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {looks.map((look) => {
          const isVideo = look.mediaType === "video";
          const videoSource = look.videoUrl || look.imageUrl;
          const parsedVideo = isVideo ? parseVideoLink(videoSource) : null;
          return (
            <div key={look.id} className="card flex flex-col overflow-hidden">
              {isVideo ? (
                <div className="relative bg-black">
                  <SocialVideoEmbed
                    url={videoSource}
                    poster={look.posterUrl}
                    title={look.title || "Lookbook video"}
                    compact
                  />
                  <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-black/70 px-2.5 py-0.5 text-[10px] uppercase tracking-wider text-white">
                    {parsedVideo?.platformLabel ?? "Video"}
                  </span>
                </div>
              ) : (
                <div className="relative aspect-[3/4] bg-accent-soft">
                  <Image
                    src={look.imageUrl}
                    alt={look.title || "Lookbook image"}
                    fill
                    sizes="(min-width: 1024px) 30vw, 50vw"
                    quality={65}
                    className="object-cover object-top"
                  />
                </div>
              )}

              <div className="flex flex-1 flex-col justify-between p-4 text-xs">
                <div>
                  <p className="font-medium text-ink">{look.title || "(Untitled look)"}</p>
                  {look.caption ? <p className="mt-1 text-ink-soft">{look.caption}</p> : null}
                  <p className="mt-1 text-muted">
                    Order #{look.sortOrder}
                    {look.productSlug ? ` · /product/${look.productSlug}` : ""}
                  </p>
                </div>

                <div className="mt-3 space-y-2 border-t border-line pt-3">
                  <details>
                    <summary className="cursor-pointer text-accent link-underline">
                      Edit / Replace media
                    </summary>
                    <div className="mt-2">
                      <LookbookForm
                        initial={{
                          id: look.id,
                          title: look.title,
                          caption: look.caption,
                          productSlug: look.productSlug,
                          sortOrder: look.sortOrder,
                          mediaType: look.mediaType,
                          imageUrl: look.imageUrl,
                          videoUrl: look.videoUrl,
                          posterUrl: look.posterUrl,
                        }}
                        submitLabel="Save changes"
                      />
                    </div>
                  </details>

                  <form action={deleteLookAction}>
                    <input type="hidden" name="id" value={look.id} />
                    <button className="text-red-600 link-underline">Remove</button>
                  </form>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
