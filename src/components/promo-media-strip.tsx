import { getCurrentUser } from "@/lib/auth";
import { listPromoMediaForLocation } from "@/lib/promo-media";
import {
  LEGACY_LOCATION_MAP,
  type PromoDisplayLocation,
} from "@/lib/promo-media-types";
import { PromoMediaGalleryClient } from "@/components/promo-media-client";

export type PromoStripPlacement =
  | PromoDisplayLocation
  | "homepage"
  | "offers_page"
  | "cart"
  | "checkout";

/**
 * Server component rendering Backoffice-configured promotional infographics,
 * banners, and videos assigned to the specified `PROMOTIONAL DISPLAY LOCATION`.
 * Returns `null` when zero active, scheduled, eligible assets target that slot.
 */
export async function PromoMediaStrip({
  placement,
  compact = false,
  variant,
  eager = false,
  limit = 3,
  productId = null,
  categoryId = null,
  collectionId = null,
  className = "",
}: {
  placement: PromoStripPlacement;
  compact?: boolean;
  variant?: "hero" | "editorial" | "compact" | "footer";
  eager?: boolean;
  limit?: number;
  productId?: number | null;
  categoryId?: number | null;
  collectionId?: number | null;
  className?: string;
}) {
  const normalizedLocation: PromoDisplayLocation =
    LEGACY_LOCATION_MAP[placement] ?? (placement as PromoDisplayLocation);

  const user = await getCurrentUser();
  const items = await listPromoMediaForLocation(normalizedLocation, {
    user,
    productId,
    categoryId,
    collectionId,
    limit,
  });

  if (items.length === 0) return null;

  const resolvedVariant =
    variant ??
    (normalizedLocation === "homepage_hero"
      ? "hero"
      : normalizedLocation === "footer"
        ? "footer"
        : compact
          ? "compact"
          : "editorial");

  return (
    <PromoMediaGalleryClient
      items={items}
      placement={normalizedLocation}
      compact={compact}
      variant={resolvedVariant}
      eager={eager || normalizedLocation === "homepage_hero"}
      className={className}
    />
  );
}
