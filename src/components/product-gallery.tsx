"use client";

import Image from "next/image";
import { useState } from "react";
import { SocialVideoEmbed } from "@/components/social-video-embed";

type Shot = { id: number; url: string; altText: string };

/**
 * Slide gallery for a single article. Supports ordered product photographs plus
 * an optional uploaded ImageKit video or social video link without distorting
 * storefront aspect ratios.
 */
export function ProductGallery({
  images,
  name,
  videoUrl,
}: {
  images: Shot[];
  name: string;
  videoUrl?: string | null;
}) {
  const [active, setActive] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const cleanVideo = (videoUrl ?? "").trim();
  const totalSlides = images.length + (cleanVideo ? 1 : 0);
  if (totalSlides === 0) return null;

  const clampedIndex = Math.min(active, totalSlides - 1);
  const showingVideo = Boolean(cleanVideo) && clampedIndex === images.length;
  const current = !showingVideo ? images[clampedIndex] : null;

  return (
    <div>
      {showingVideo ? (
        <div className="photo-frame relative overflow-hidden">
          <SocialVideoEmbed url={cleanVideo} title={`${name} video`} />
        </div>
      ) : current ? (
        <div
          className={`photo-frame relative aspect-[3/4] ${zoomed ? "cursor-zoom-out" : "cursor-zoom-in"}`}
          onClick={() => setZoomed((z) => !z)}
          role="button"
          tabIndex={0}
          aria-label="Zoom image"
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setZoomed((z) => !z);
            }
          }}
        >
          <Image
            key={current.id}
            src={current.url}
            alt={current.altText || name}
            fill
            priority
            fetchPriority="high"
            sizes="(min-width: 1024px) 55vw, 100vw"
            quality={68}
            className={`object-cover object-top fade transition-transform duration-500 ${zoomed ? "scale-[1.9]" : "scale-100"}`}
          />

          {totalSlides > 1 ? (
            <>
              <button
                type="button"
                aria-label="Previous view"
                onClick={(e) => {
                  e.stopPropagation();
                  setActive((i) => (i - 1 + totalSlides) % totalSlides);
                  setZoomed(false);
                }}
                className="absolute left-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-paper/90 text-ink shadow transition hover:bg-paper"
              >
                ‹
              </button>
              <button
                type="button"
                aria-label="Next view"
                onClick={(e) => {
                  e.stopPropagation();
                  setActive((i) => (i + 1) % totalSlides);
                  setZoomed(false);
                }}
                className="absolute right-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-paper/90 text-ink shadow transition hover:bg-paper"
              >
                ›
              </button>
              <div className="absolute inset-x-0 bottom-3 flex justify-center gap-1.5">
                {Array.from({ length: totalSlides }).map((_, i) => (
                  <button
                    key={i}
                    type="button"
                    aria-label={`View ${i + 1} of ${totalSlides}`}
                    aria-current={i === clampedIndex}
                    onClick={(e) => {
                      e.stopPropagation();
                      setActive(i);
                    }}
                    className={`h-1.5 rounded-full transition-all ${
                      i === clampedIndex ? "w-6 bg-ink" : "w-1.5 bg-ink/30 hover:bg-ink/60"
                    }`}
                  />
                ))}
              </div>
            </>
          ) : null}
        </div>
      ) : null}

      {totalSlides > 1 ? (
        <div className="mt-3 grid grid-cols-4 gap-2">
          {images.map((img, i) => (
            <button
              key={img.id}
              type="button"
              onClick={() => {
                setActive(i);
                setZoomed(false);
              }}
              aria-label={`View ${i + 1}`}
              className={`relative aspect-[3/4] overflow-hidden rounded-lg border-2 transition ${
                i === clampedIndex ? "border-ink" : "border-transparent opacity-70 hover:opacity-100"
              }`}
            >
              <Image src={img.url} alt="" fill sizes="120px" quality={45} className="object-cover" />
            </button>
          ))}
          {cleanVideo ? (
            <button
              type="button"
              onClick={() => {
                setActive(images.length);
                setZoomed(false);
              }}
              aria-label="Play product video"
              className={`relative flex aspect-[3/4] flex-col items-center justify-center gap-1 overflow-hidden rounded-lg border-2 bg-ink text-white transition ${
                showingVideo ? "border-accent" : "border-transparent opacity-80 hover:opacity-100"
              }`}
            >
              <svg width="16" height="16" viewBox="0 0 12 12" fill="currentColor" aria-hidden>
                <path d="M2 1.5l8.5 4.5L2 10.5z" />
              </svg>
              <span className="text-[0.6rem] uppercase tracking-[0.16em]">Video</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
