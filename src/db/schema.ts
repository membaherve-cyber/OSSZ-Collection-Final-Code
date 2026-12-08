import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export type DiscountTier = {
  minQty: number;
  minSubtotal: number;
  mode: "percentage" | "fixed";
  value: number;
};

export type AppliedPromotionSnapshot = {
  couponId: number;
  code: string;
  name: string;
  type: string;
  discountMode: string;
  isAutomatic: boolean;
  isStackable: boolean;
  eligibleSubtotal: number;
  discountAmount: number;
  shippingDiscount: number;
  label: string;
};

/* ------------------------------------------------------------------ */
/* People & access                                                     */
/* ------------------------------------------------------------------ */

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  /** Short sign-in name for staff accounts (customers sign in with email). */
  username: text("username").unique(),
  phone: text("phone"),
  fullName: text("full_name").notNull().default(""),
  /** Nullable for Google-only accounts (no password set). */
  passwordHash: text("password_hash"),
  // customer | uploader | staff | admin
  role: text("role").notNull().default("customer"),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  phoneVerifiedAt: timestamp("phone_verified_at", { withTimezone: true }),
  googleId: text("google_id").unique(),
  // email | whatsapp | google | manual | guest_checkout
  registrationMethod: text("registration_method").notNull().default("email"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One-time passcodes for registration and contact-method changes.
 * Codes are stored ONLY as HMAC-SHA256 hashes — never in plaintext.
 */
export const verificationOtps = pgTable(
  "verification_otps",
  {
    id: serial("id").primaryKey(),
    purpose: text("purpose").notNull().default("register"), // register | email_change | phone_change
    channel: text("channel").notNull(), // email | whatsapp
    target: text("target").notNull(), // normalised email or phone (digits + country code)
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("otps_target_idx").on(table.channel, table.target, table.purpose),
    index("otps_expires_idx").on(table.expiresAt),
  ],
);

export const addresses = pgTable("addresses", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  label: text("label").notNull().default("Home"),
  fullName: text("full_name").notNull(),
  phone: text("phone").notNull(),
  city: text("city").notNull().default("Douala"),
  area: text("area").notNull().default(""),
  street: text("street").notNull().default(""),
  notes: text("notes").notNull().default(""),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("addresses_user_idx").on(table.userId),
]);

/* ------------------------------------------------------------------ */
/* Catalogue                                                           */
/* ------------------------------------------------------------------ */

export const categories = pgTable("categories", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  nameFr: text("name_fr").notNull().default(""),
  slug: text("slug").notNull().unique(),
  parentId: integer("parent_id"),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const collections = pgTable("collections", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  description: text("description").notNull().default(""),
  coverImage: text("cover_image").notNull().default(""),
  videoUrl: text("video_url").notNull().default(""),
  season: text("season").notNull().default(""),
  nameFr: text("name_fr").notNull().default(""),
  descriptionFr: text("description_fr").notNull().default(""),
  seasonFr: text("season_fr").notNull().default(""),
  isFeatured: boolean("is_featured").notNull().default(false),
  isPublished: boolean("is_published").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const products = pgTable("products", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  description: text("description").notNull().default(""),
  details: text("details").notNull().default(""),
  careInstructions: text("care_instructions").notNull().default(""),
  nameFr: text("name_fr").notNull().default(""),
  descriptionFr: text("description_fr").notNull().default(""),
  detailsFr: text("details_fr").notNull().default(""),
  careInstructionsFr: text("care_instructions_fr").notNull().default(""),
  categoryId: integer("category_id").references(() => categories.id, { onDelete: "set null" }),
  collectionId: integer("collection_id").references(() => collections.id, { onDelete: "set null" }),
  basePrice: integer("base_price").notNull().default(0), // XAF, no decimals
  promoPrice: integer("promo_price"), // nullable promotional price in XAF (active when > 0 and < basePrice within window)
  promoBadge: text("promo_badge").notNull().default(""), // HOT DEAL | LIMITED OFFER | BEST PRICE | FLASH SALE | NEW PROMOTION
  promoStartsAt: timestamp("promo_starts_at", { withTimezone: true }),
  promoEndsAt: timestamp("promo_ends_at", { withTimezone: true }),
  isPublished: boolean("is_published").notNull().default(true),
  isFeatured: boolean("is_featured").notNull().default(false),
  popularity: integer("popularity").notNull().default(0),
  videoUrl: text("video_url").notNull().default(""),
  seoTitle: text("seo_title").notNull().default(""),
  seoDescription: text("seo_description").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("products_category_idx").on(table.categoryId),
  index("products_collection_idx").on(table.collectionId),
  index("products_published_idx").on(table.isPublished),
  index("products_created_idx").on(table.createdAt),
]);

export const productVariants = pgTable("product_variants", {
  id: serial("id").primaryKey(),
  productId: integer("product_id")
    .notNull()
    .references(() => products.id, { onDelete: "cascade" }),
  size: text("size").notNull().default("One size"),
  colour: text("colour").notNull().default("Natural"),
  sku: text("sku").notNull().default(""),
  priceOverride: integer("price_override"),
  stockQty: integer("stock_qty").notNull().default(0),
  lowStockThreshold: integer("low_stock_threshold").notNull().default(3),
}, (table) => [
  index("variants_product_idx").on(table.productId),
]);

export const productImages = pgTable("product_images", {
  id: serial("id").primaryKey(),
  productId: integer("product_id")
    .notNull()
    .references(() => products.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  altText: text("alt_text").notNull().default(""),
  sortOrder: integer("sort_order").notNull().default(0),
}, (table) => [
  index("product_images_product_idx").on(table.productId, table.sortOrder),
]);

export const media = pgTable("media", {
  id: serial("id").primaryKey(),
  url: text("url").notNull(),
  altText: text("alt_text").notNull().default(""),
  tags: text("tags").notNull().default(""),
  uploadedBy: integer("uploaded_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Tracks ImageKit delivery URL -> fileId mappings so replaced or removed media
 * can be deleted safely on ImageKit ONLY after DB persistence succeeds and zero
 * other records still reference the URL.
 */
export const imagekitAssets = pgTable("imagekit_assets", {
  id: serial("id").primaryKey(),
  url: text("url").notNull().unique(),
  fileId: text("file_id").notNull(),
  folder: text("folder").notNull().default(""),
  mediaType: text("media_type").notNull().default("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ------------------------------------------------------------------ */
/* Cart & orders                                                       */
/* ------------------------------------------------------------------ */

export const carts = pgTable("carts", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  sessionId: text("session_id"),
  couponCode: text("coupon_code"),
  couponCodes: jsonb("coupon_codes").$type<string[]>().notNull().default([]),
  /** Stores clear customer-facing message when automatic cart revalidation removes an ineligible coupon. */
  couponNotice: text("coupon_notice").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("carts_user_idx").on(table.userId),
  index("carts_session_idx").on(table.sessionId),
]);

export const cartItems = pgTable("cart_items", {
  id: serial("id").primaryKey(),
  cartId: integer("cart_id")
    .notNull()
    .references(() => carts.id, { onDelete: "cascade" }),
  variantId: integer("variant_id")
    .notNull()
    .references(() => productVariants.id, { onDelete: "cascade" }),
  quantity: integer("quantity").notNull().default(1),
}, (table) => [
  index("cart_items_cart_idx").on(table.cartId),
  index("cart_items_variant_idx").on(table.variantId),
]);

export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  orderNumber: text("order_number").notNull().unique(),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  guestEmail: text("guest_email").notNull().default(""),
  guestPhone: text("guest_phone").notNull().default(""),
  customerName: text("customer_name").notNull().default(""),
  // placed | processing | ready | out_for_delivery | delivered | returned | cancelled
  status: text("status").notNull().default("placed"),
  subtotal: integer("subtotal").notNull().default(0),
  discount: integer("discount").notNull().default(0),
  discountedSubtotal: integer("discounted_subtotal").notNull().default(0),
  shippingDiscount: integer("shipping_discount").notNull().default(0),
  deliveryFee: integer("delivery_fee").notNull().default(0),
  total: integer("total").notNull().default(0),
  couponId: integer("coupon_id").references(() => coupons.id, { onDelete: "set null" }),
  couponCode: text("coupon_code").notNull().default(""),
  couponType: text("coupon_type").notNull().default(""),
  // none | reserved | redeemed | released
  redemptionStatus: text("redemption_status").notNull().default("none"),
  appliedPromotions: jsonb("applied_promotions").$type<AppliedPromotionSnapshot[]>().notNull().default([]),
  // mobile_money_orange | mobile_money_mtn | card | cash_on_delivery
  paymentMethod: text("payment_method").notNull().default("mobile_money_mtn"),
  paymentStatus: text("payment_status").notNull().default("pending"),
  // douala_local | national | pickup
  deliveryMethod: text("delivery_method").notNull().default("douala_local"),
  deliveryZone: text("delivery_zone").notNull().default(""),
  shippingSnapshot: jsonb("shipping_snapshot"),
  paymentProofUrl: text("payment_proof_url"),
  notes: text("notes").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("orders_user_idx").on(table.userId),
  index("orders_status_idx").on(table.status),
  index("orders_created_idx").on(table.createdAt),
]);

export const orderItems = pgTable("order_items", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  variantId: integer("variant_id").references(() => productVariants.id, { onDelete: "set null" }),
  productName: text("product_name").notNull(),
  productSlug: text("product_slug").notNull().default(""),
  variantLabel: text("variant_label").notNull().default(""),
  imageUrl: text("image_url").notNull().default(""),
  quantity: integer("quantity").notNull().default(1),
  unitPrice: integer("unit_price").notNull().default(0),
}, (table) => [
  index("order_items_order_idx").on(table.orderId),
]);

/* ------------------------------------------------------------------ */
/* Appointments, wishlist, coupons                                     */
/* ------------------------------------------------------------------ */

export const appointments = pgTable("appointments", {
  id: serial("id").primaryKey(),
  reference: text("reference").notNull().unique(),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  guestName: text("guest_name").notNull().default(""),
  guestContact: text("guest_contact").notNull().default(""),
  service: text("service").notNull().default("Styling session"),
  slotStart: timestamp("slot_start", { withTimezone: true }).notNull(),
  slotEnd: timestamp("slot_end", { withTimezone: true }).notNull(),
  // requested | confirmed | completed | cancelled
  status: text("status").notNull().default("requested"),
  notes: text("notes").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("appointments_slot_idx").on(table.slotStart),
  index("appointments_user_idx").on(table.userId),
]);

export const wishlists = pgTable(
  "wishlists",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("wishlist_user_product_idx").on(table.userId, table.productId)],
);

export const coupons = pgTable("coupons", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().default(""),
  code: text("code").notNull().unique(),
  title: text("title").notNull().default(""),
  description: text("description").notNull().default(""),
  // percentage | fixed | first_order | free_delivery | automatic
  type: text("type").notNull().default("percentage"),
  // percentage | fixed | free_shipping | tiered
  discountMode: text("discount_mode").notNull().default("percentage"),
  value: integer("value").notNull().default(0),
  // Exact decimal value (e.g. 12.50% or 5000.00 XAF) for round-half-up arithmetic
  discountValue: numeric("discount_value", { precision: 12, scale: 2 }),
  currency: text("currency").notNull().default("XAF"),
  isAutomatic: boolean("is_automatic").notNull().default(false),
  // draft | active | disabled (scheduled & expired computed dynamically from timestamps)
  status: text("status").notNull().default("active"),
  startsAt: timestamp("starts_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  minSubtotal: integer("min_subtotal").notNull().default(0),
  minQuantity: integer("min_quantity").notNull().default(0),
  maxDiscount: integer("max_discount"),
  usageLimit: integer("usage_limit").notNull().default(0),
  perCustomerLimit: integer("per_customer_limit").notNull().default(0),
  timesUsed: integer("times_used").notNull().default(0),
  isStackable: boolean("is_stackable").notNull().default(false),
  priority: integer("priority").notNull().default(0),
  // all | products | categories | collections | variants
  appliesTo: text("applies_to").notNull().default("all"),
  eligibleProductIds: jsonb("eligible_product_ids").$type<number[]>().notNull().default([]),
  eligibleCategoryIds: jsonb("eligible_category_ids").$type<number[]>().notNull().default([]),
  eligibleCollectionIds: jsonb("eligible_collection_ids").$type<number[]>().notNull().default([]),
  eligibleVariantIds: jsonb("eligible_variant_ids").$type<number[]>().notNull().default([]),
  excludedProductIds: jsonb("excluded_product_ids").$type<number[]>().notNull().default([]),
  excludedCategoryIds: jsonb("excluded_category_ids").$type<number[]>().notNull().default([]),
  excludedCollectionIds: jsonb("excluded_collection_ids").$type<number[]>().notNull().default([]),
  // Empty [] means all delivery methods; otherwise subset of douala_local | national | pickup
  eligibleDeliveryMethods: jsonb("eligible_delivery_methods").$type<string[]>().notNull().default([]),
  // all | first_order | registered | returning | specific
  customerEligibility: text("customer_eligibility").notNull().default("all"),
  eligibleCustomerIds: jsonb("eligible_customer_ids").$type<number[]>().notNull().default([]),
  // Buy-more-save-more tier definitions for automatic promotions
  tiers: jsonb("tiers").$type<DiscountTier[]>().notNull().default([]),
  // Optional campaign grouping & ImageKit promotional media placement
  campaignName: text("campaign_name").notNull().default(""),
  bannerImageUrl: text("banner_image_url").notNull().default(""),
  // Subset of: homepage | offers_page | cart | checkout
  bannerPlacements: jsonb("banner_placements").$type<string[]>().notNull().default([]),
  // Storefront /offers-rewards compatibility & visibility controls
  categorySlug: text("category_slug").notNull().default(""),
  isPublic: boolean("is_public").notNull().default(true),
  customerEmail: text("customer_email").notNull().default(""),
  firstOrderOnly: boolean("first_order_only").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("coupons_status_idx").on(table.status, table.isActive),
  index("coupons_automatic_idx").on(table.isAutomatic, table.isActive),
]);

/** Immutable per-order coupon redemption lifecycle log (reserved -> redeemed | released). */
export const couponRedemptions = pgTable("coupon_redemptions", {
  id: serial("id").primaryKey(),
  couponId: integer("coupon_id")
    .notNull()
    .references(() => coupons.id, { onDelete: "cascade" }),
  orderId: integer("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  orderNumber: text("order_number").notNull().default(""),
  couponCode: text("coupon_code").notNull().default(""),
  couponName: text("coupon_name").notNull().default(""),
  couponType: text("coupon_type").notNull().default(""),
  campaignName: text("campaign_name").notNull().default(""),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  customerEmail: text("customer_email").notNull().default(""),
  customerPhone: text("customer_phone").notNull().default(""),
  discountAmount: integer("discount_amount").notNull().default(0),
  shippingDiscount: integer("shipping_discount").notNull().default(0),
  orderSubtotal: integer("order_subtotal").notNull().default(0),
  orderTotal: integer("order_total").notNull().default(0),
  isAutomatic: boolean("is_automatic").notNull().default(false),
  // reserved | redeemed | released
  status: text("status").notNull().default("reserved"),
  reservedAt: timestamp("reserved_at", { withTimezone: true }).notNull().defaultNow(),
  redeemedAt: timestamp("redeemed_at", { withTimezone: true }),
  releasedAt: timestamp("released_at", { withTimezone: true }),
  releaseReason: text("release_reason").notNull().default(""),
  identityConflict: boolean("identity_conflict").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("coupon_redemptions_coupon_order_idx").on(table.couponId, table.orderId),
  index("coupon_redemptions_coupon_idx").on(table.couponId),
  index("coupon_redemptions_status_idx").on(table.couponId, table.status),
  index("coupon_redemptions_user_idx").on(table.userId),
  index("coupon_redemptions_email_idx").on(table.customerEmail),
  index("coupon_redemptions_phone_idx").on(table.customerPhone),
]);

/** Tracks cart/checkout coupon validation attempts (applied | failed | conflict) for analytics. */
export const couponAttempts = pgTable("coupon_attempts", {
  id: serial("id").primaryKey(),
  couponId: integer("coupon_id").references(() => coupons.id, { onDelete: "set null" }),
  attemptedCode: text("attempted_code").notNull().default(""),
  // applied | failed | conflict
  outcome: text("outcome").notNull().default("failed"),
  reasonCode: text("reason_code").notNull().default(""),
  reasonMessage: text("reason_message").notNull().default(""),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  sessionId: text("session_id").notNull().default(""),
  customerEmail: text("customer_email").notNull().default(""),
  customerPhone: text("customer_phone").notNull().default(""),
  cartSubtotal: integer("cart_subtotal").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("coupon_attempts_coupon_idx").on(table.couponId, table.createdAt),
  index("coupon_attempts_outcome_idx").on(table.outcome, table.createdAt),
]);

/**
 * Promotional infographics, banners, and videos attached to coupons/campaigns.
 * Managed directly inside the existing Discounts & Coupons Backoffice module.
 */
export const couponPromotionalMedia = pgTable("coupon_promotional_media", {
  id: serial("id").primaryKey(),
  couponId: integer("coupon_id")
    .notNull()
    .references(() => coupons.id, { onDelete: "cascade" }),
  campaignName: text("campaign_name").notNull().default(""),
  // image | video
  mediaType: text("media_type").notNull().default("image"),
  mediaUrl: text("media_url").notNull(),
  posterUrl: text("poster_url").notNull().default(""),
  imagekitFileId: text("imagekit_file_id").notNull().default(""),
  contentHash: text("content_hash").notNull().default(""),
  mimeType: text("mime_type").notNull().default(""),
  fileSize: integer("file_size").notNull().default(0),
  width: integer("width"),
  height: integer("height"),
  altText: text("alt_text").notNull().default(""),
  heading: text("heading").notNull().default(""),
  description: text("description").notNull().default(""),
  // Subset of the 13 PROMOTIONAL DISPLAY LOCATION keys
  displayLocations: jsonb("display_locations").$type<string[]>().notNull().default(["do_not_display"]),
  showDesktop: boolean("show_desktop").notNull().default(true),
  showMobile: boolean("show_mobile").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  priority: integer("priority").notNull().default(0),
  startsAt: timestamp("starts_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  isActive: boolean("is_active").notNull().default(true),
  destinationUrl: text("destination_url").notNull().default(""),
  ctaLabel: text("cta_label").notNull().default(""),
  // link | apply_coupon
  ctaAction: text("cta_action").notNull().default("link"),
  mutedAutoplay: boolean("muted_autoplay").notNull().default(false),
  showControls: boolean("show_controls").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("coupon_promo_media_coupon_idx").on(table.couponId, table.sortOrder),
  index("coupon_promo_media_active_idx").on(table.isActive, table.priority),
]);

/** Customer loyalty points ledger — linked strictly to existing users & orders. */
export const loyaltyTransactions = pgTable(
  "loyalty_transactions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    orderId: integer("order_id").references(() => orders.id, { onDelete: "set null" }),
    points: integer("points").notNull(),
    // earn | redeem | bonus | adjustment
    type: text("type").notNull().default("earn"),
    description: text("description").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("loyalty_tx_user_idx").on(table.userId, table.createdAt),
    uniqueIndex("loyalty_tx_order_type_idx").on(table.orderId, table.type),
  ],
);

/* ------------------------------------------------------------------ */
/* Content                                                             */
/* ------------------------------------------------------------------ */

export const journalPosts = pgTable("journal_posts", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  slug: text("slug").notNull().unique(),
  excerpt: text("excerpt").notNull().default(""),
  body: text("body").notNull().default(""),
  coverImage: text("cover_image").notNull().default(""),
  videoUrl: text("video_url").notNull().default(""),
  titleFr: text("title_fr").notNull().default(""),
  excerptFr: text("excerpt_fr").notNull().default(""),
  bodyFr: text("body_fr").notNull().default(""),
  authorName: text("author_name").notNull().default("OSSZ Studio"),
  // draft | published
  status: text("status").notNull().default("draft"),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("journal_status_idx").on(table.status, table.publishedAt),
]);

export const homeBlocks = pgTable("home_blocks", {
  id: serial("id").primaryKey(),
  // hero | banner | quote | editorial
  type: text("type").notNull().default("hero"),
  eyebrow: text("eyebrow").notNull().default(""),
  heading: text("heading").notNull().default(""),
  body: text("body").notNull().default(""),
  imageUrl: text("image_url").notNull().default(""),
  videoUrl: text("video_url").notNull().default(""),
  slides: jsonb("slides").$type<string[]>().notNull().default([]),
  ctaLabel: text("cta_label").notNull().default(""),
  eyebrowFr: text("eyebrow_fr").notNull().default(""),
  headingFr: text("heading_fr").notNull().default(""),
  bodyFr: text("body_fr").notNull().default(""),
  ctaLabelFr: text("cta_label_fr").notNull().default(""),
  ctaHref: text("cta_href").notNull().default("/shop"),
  startsAt: timestamp("starts_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  sortOrder: integer("sort_order").notNull().default(0),
  isPublished: boolean("is_published").notNull().default(true),
});

export const lookbookItems = pgTable("lookbook_items", {
  id: serial("id").primaryKey(),
  title: text("title").notNull().default(""),
  caption: text("caption").notNull().default(""),
  captionFr: text("caption_fr").notNull().default(""),
  imageUrl: text("image_url").notNull(),
  /** image | video — videos also store a poster frame for fast first paint. */
  mediaType: text("media_type").notNull().default("image"),
  videoUrl: text("video_url"),
  posterUrl: text("poster_url"),
  durationSeconds: integer("duration_seconds"),
  productSlug: text("product_slug").notNull().default(""),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const faqs = pgTable("faqs", {
  id: serial("id").primaryKey(),
  category: text("category").notNull().default("General"),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  categoryFr: text("category_fr").notNull().default(""),
  questionFr: text("question_fr").notNull().default(""),
  answerFr: text("answer_fr").notNull().default(""),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const deliveryZones = pgTable("delivery_zones", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  method: text("method").notNull().default("douala_local"),
  fee: integer("fee").notNull().default(0),
  etaLabel: text("eta_label").notNull().default("1–2 days"),
  nameFr: text("name_fr").notNull().default(""),
  etaLabelFr: text("eta_label_fr").notNull().default(""),
  isActive: boolean("is_active").notNull().default(true),
});

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull().default(""),
});

export const aiConversations = pgTable("ai_conversations", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  sessionId: text("session_id").notNull().default(""),
  transcript: jsonb("transcript"),
  escalatedToWhatsapp: boolean("escalated_to_whatsapp").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("ai_session_idx").on(table.sessionId),
]);

export const auditLog = pgTable("audit_log", {
  id: serial("id").primaryKey(),
  actorId: integer("actor_id").references(() => users.id, { onDelete: "set null" }),
  actorEmail: text("actor_email").notNull().default(""),
  action: text("action").notNull(),
  detail: text("detail").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const newsletterSignups = pgTable("newsletter_signups", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const contactMessages = pgTable("contact_messages", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  contact: text("contact").notNull(),
  message: text("message").notNull(),
  handled: boolean("handled").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Questions the concierge could not confidently answer, so staff can
 *  review and add approved answers. */
export const aiGaps = pgTable("ai_gaps", {
  id: serial("id").primaryKey(),
  sessionId: text("session_id").notNull().default(""),
  question: text("question").notNull(),
  locale: text("locale").notNull().default("en"),
  detectedIntent: text("detected_intent").notNull().default(""),
  searchPerformed: text("search_performed").notNull().default(""),
  searchResult: text("search_result").notNull().default(""),
  reason: text("reason").notNull().default(""),
  resolvedAnswer: text("resolved_answer").notNull().default(""),
  resolvedBy: integer("resolved_by").references(() => users.id, { onDelete: "set null" }),
  status: text("status").notNull().default("open"), // open | resolved
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("ai_gaps_session_idx").on(table.sessionId)]);

/**
 * Outbound customer notifications (§12.2) — every order status change is
 * recorded here so staff can see what was sent, and re-send if needed.
 */
export const notifications = pgTable("notifications", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id").references(() => orders.id, { onDelete: "cascade" }),
  appointmentId: integer("appointment_id").references(() => appointments.id, { onDelete: "cascade" }),
  contactMessageId: integer("contact_message_id").references(() => contactMessages.id, { onDelete: "set null" }),
  // order_confirmation | delivery_update | appointment | contact_reply | general
  messageType: text("message_type").notNull().default("general"),
  // email | whatsapp | sms
  channel: text("channel").notNull().default("email"),
  recipient: text("recipient").notNull().default(""),
  subject: text("subject").notNull().default(""),
  body: text("body").notNull().default(""),
  // queued | sent | failed
  status: text("status").notNull().default("queued"),
  isArchived: boolean("is_archived").notNull().default(false),
  error: text("error").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Password reset tokens (§4.2 profile & security). */
export const passwordResets = pgTable("password_resets", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
