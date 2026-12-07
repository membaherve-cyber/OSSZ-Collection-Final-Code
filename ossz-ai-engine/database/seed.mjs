import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../src/config/env.mjs";
import {
  DEFAULT_GEMINI_MODELS,
  DEFAULT_GROQ_MODELS,
  PROVIDER_CODES,
} from "../src/domain/constants.mjs";
import { closePool, query, queryOne } from "../src/infrastructure/db.mjs";
import {
  encryptSecret,
  extractKeyMaskParts,
  fingerprintSecret,
  generateClientApiKey,
  hashPassword,
} from "../src/infrastructure/crypto.mjs";

export async function runSeed() {
  // 1. Seed Primary Provider (GROQ) and Secondary Provider (GEMINI) — strict hierarchy
  const groq = await queryOne(
    `INSERT INTO ai_providers
      (code, name, role, priority, base_url, timeout_ms, max_retries, supports_streaming, is_enabled,
       failure_threshold, failure_window_seconds, cooldown_seconds, half_open_success_threshold)
     VALUES ($1, $2, 'primary', 1, $3, $4, 2, true, true, $5, $6, $7, $8)
     ON CONFLICT (code) DO UPDATE SET
       role = 'primary',
       priority = 1,
       updated_at = NOW()
     RETURNING id`,
    [
      PROVIDER_CODES.GROQ,
      "Groq Cloud (Primary)",
      config.providers.groqBaseUrl,
      config.orchestration.requestTimeoutMs,
      config.orchestration.cbFailureThreshold,
      config.orchestration.cbWindowSeconds,
      config.orchestration.cbCooldownSeconds,
      config.orchestration.cbHalfOpenSuccessThreshold,
    ],
  );

  const gemini = await queryOne(
    `INSERT INTO ai_providers
      (code, name, role, priority, base_url, timeout_ms, max_retries, supports_streaming, is_enabled,
       failure_threshold, failure_window_seconds, cooldown_seconds, half_open_success_threshold)
     VALUES ($1, $2, 'secondary', 2, $3, $4, 2, true, true, $5, $6, $7, $8)
     ON CONFLICT (code) DO UPDATE SET
       role = 'secondary',
       priority = 2,
       updated_at = NOW()
     RETURNING id`,
    [
      PROVIDER_CODES.GEMINI,
      "Google Gemini (Secondary)",
      config.providers.geminiBaseUrl,
      config.orchestration.requestTimeoutMs,
      config.orchestration.cbFailureThreshold,
      config.orchestration.cbWindowSeconds,
      config.orchestration.cbCooldownSeconds,
      config.orchestration.cbHalfOpenSuccessThreshold,
    ],
  );

  // 2. Seed Configurable Groq Models (exact Part 1 priority order)
  for (const m of DEFAULT_GROQ_MODELS) {
    await query(
      `INSERT INTO ai_models
        (provider_id, model_identifier, display_name, priority, max_context_tokens,
         max_output_tokens, default_temperature, use_for_summarization, is_enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
       ON CONFLICT (provider_id, model_identifier) DO NOTHING`,
      [
        groq.id,
        m.modelIdentifier,
        m.displayName,
        m.priority,
        m.maxContextTokens,
        m.maxOutputTokens,
        m.defaultTemperature,
        m.useForSummarization,
      ],
    );
  }

  // 3. Seed Configurable Gemini Model (exact Part 1 initial model)
  for (const m of DEFAULT_GEMINI_MODELS) {
    await query(
      `INSERT INTO ai_models
        (provider_id, model_identifier, display_name, priority, max_context_tokens,
         max_output_tokens, default_temperature, use_for_summarization, is_enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
       ON CONFLICT (provider_id, model_identifier) DO NOTHING`,
      [
        gemini.id,
        m.modelIdentifier,
        m.displayName,
        m.priority,
        m.maxContextTokens,
        m.maxOutputTokens,
        m.defaultTemperature,
        m.useForSummarization,
      ],
    );
  }

  // 4. Optional env-provided API keys (encrypted at rest, never hardcoded)
  const optionalBootKeys = [
    { providerId: groq.id, env: "GROQ_API_KEY", label: "Groq Key #1 (env)" },
    { providerId: groq.id, env: "GROQ_API_KEY_2", label: "Groq Key #2 (env)" },
    { providerId: gemini.id, env: "GEMINI_API_KEY", label: "Gemini Key #1 (env)" },
    { providerId: gemini.id, env: "GEMINI_API_KEY_2", label: "Gemini Key #2 (env)" },
  ];
  for (let i = 0; i < optionalBootKeys.length; i += 1) {
    const item = optionalBootKeys[i];
    const secret = (process.env[item.env] ?? "").trim();
    if (!secret) continue;
    const fp = fingerprintSecret(secret);
    const { prefix, last4 } = extractKeyMaskParts(secret);
    await query(
      `INSERT INTO ai_api_keys
        (provider_id, label, encrypted_secret, key_prefix, key_last4, key_fingerprint, status, priority, is_enabled)
       VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, true)
       ON CONFLICT (key_fingerprint) DO NOTHING`,
      [item.providerId, item.label, encryptSecret(secret), prefix, last4, fp, i + 1],
    );
  }

  // 5. Default Engine Settings
  const defaults = [
    ["max_attempts_per_request", String(config.orchestration.maxAttemptsPerRequest), "integer", "Maximum provider/key attempts per chat request (default 4)."],
    ["request_timeout_ms", String(config.orchestration.requestTimeoutMs), "integer", "Upstream provider HTTP timeout per attempt (ms)."],
    ["total_deadline_ms", String(config.orchestration.totalDeadlineMs), "integer", "End-to-end failover deadline per request (ms)."],
    ["backoff_base_ms", String(config.orchestration.backoffBaseMs), "integer", "Base delay for exponential backoff with jitter (ms)."],
    ["backoff_cap_ms", String(config.orchestration.backoffCapMs), "integer", "Maximum backoff delay between retries (ms)."],
    ["default_history_limit", String(config.conversation.defaultHistoryLimit), "integer", "Recent verbatim messages included in LLM context."],
    ["summarize_after_messages", String(config.conversation.summarizeAfterMessages), "integer", "Message threshold triggering automatic conversation summarization."],
    ["conversation_ttl_days", String(config.conversation.ttlDays), "integer", "Days of inactivity before conversations expire."],
    ["log_retention_days", String(config.conversation.logRetentionDays), "integer", "Retention window in days for request/audit logs."],
    ["kb_top_k", "5", "integer", "Maximum knowledge entries retrieved per query."],
    ["kb_max_context_chars", "4500", "integer", "Maximum characters of verified knowledge injected into prompts."],
    ["kb_strict_grounding", "true", "boolean", "Use configured fallback when factual queries have zero matching knowledge."],
    ["cors_allowed_origins", JSON.stringify(config.corsAllowedOrigins), "json", "Allowed CORS origins for versioned REST API."],
    ["rate_limit_ip_per_min", String(config.rateLimits.ipPerMin), "integer", "Per-IP API requests per minute."],
    ["rate_limit_session_per_min", String(config.rateLimits.sessionPerMin), "integer", "Per-session API requests per minute."],
  ];
  for (const [key, value, type, description] of defaults) {
    await query(
      `INSERT INTO ai_engine_settings (key, value, value_type, description)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO NOTHING`,
      [key, value, type, description],
    );
  }

  // 6. Seed Default Admin User (only if ai_admin_users is empty)
  const adminCount = await queryOne("SELECT count(*)::int AS n FROM ai_admin_users");
  let generatedAdminPass = null;
  if ((adminCount?.n ?? 0) === 0) {
    const email = (process.env.AI_ADMIN_EMAIL || "ai-admin@osszcollection.com").trim().toLowerCase();
    const name = (process.env.AI_ADMIN_NAME || "OSSZ AI Administrator").trim();
    const rawPass = (process.env.AI_ADMIN_PASSWORD || "").trim();
    const pass = rawPass || crypto.randomBytes(12).toString("base64url");
    if (!rawPass) generatedAdminPass = pass;
    await query(
      `INSERT INTO ai_admin_users (email, full_name, password_hash, role, is_active)
       VALUES ($1, $2, $3, 'super_admin', true)`,
      [email, name, hashPassword(pass)],
    );
    console.log(`[ai-engine:seed] Created super_admin: ${email}`);
    if (generatedAdminPass) {
      console.log(`[ai-engine:seed] Generated initial admin password (set AI_ADMIN_PASSWORD to override): ${generatedAdminPass}`);
    }
  }

  // 7. Seed Default Client Application: OSSZ Collection Virtual Concierge (unconnected in Phases 1–6)
  const clientApp = await queryOne(
    `INSERT INTO ai_client_apps (slug, name, description, allowed_origins, rate_limit_per_min, default_locale, escalation_config, is_active)
     VALUES ($1, $2, $3, $4::jsonb, $5, 'en', $6::jsonb, true)
     ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [
      "ossz-concierge",
      "OSSZ Collection Virtual Concierge",
      "Primary virtual concierge client profile for OSSZ Collection (Douala, Cameroon).",
      JSON.stringify(config.corsAllowedOrigins),
      config.rateLimits.clientPerMin,
      JSON.stringify({
        channel: "whatsapp",
        whatsapp_primary: "+237694068219",
        whatsapp_secondary: "+237651468831",
        email: "info@osszcollection.com",
        label_en: "Connect with an OSSZ stylist on WhatsApp",
        label_fr: "Parler avec un styliste OSSZ sur WhatsApp",
      }),
    ],
  );

  // Seed one client API key if none exist for ossz-concierge
  const keyCount = await queryOne(
    "SELECT count(*)::int AS n FROM ai_client_api_keys WHERE client_app_id = $1",
    [clientApp.id],
  );
  let generatedClientKey = null;
  if ((keyCount?.n ?? 0) === 0) {
    const gen = generateClientApiKey();
    generatedClientKey = gen.plaintext;
    await query(
      `INSERT INTO ai_client_api_keys (client_app_id, label, key_prefix, key_last4, key_hash, is_active)
       VALUES ($1, $2, $3, $4, $5, true)`,
      [clientApp.id, "Initial OSSZ Client Key", gen.prefix, gen.last4, gen.hash],
    );
    console.log(`[ai-engine:seed] Created client API key (${gen.prefix}...${gen.last4})`);
  }

  // 8. Seed Default Configurable System Instruction Profile (v1)
  const instCount = await queryOne(
    "SELECT count(*)::int AS n FROM ai_instruction_profiles WHERE client_app_id = $1",
    [clientApp.id],
  );
  if ((instCount?.n ?? 0) === 0) {
    await query(
      `INSERT INTO ai_instruction_profiles (
        client_app_id, name, version, is_active,
        personality, tone, response_length, max_response_tokens,
        language_behaviour, business_instructions, knowledge_retrieval_behaviour,
        escalation_rules, restricted_topics, response_formatting
      ) VALUES ($1,$2,1,true,$3,$4,'balanced',650,$5,$6,$7,$8,$9,$10)`,
      [
        clientApp.id,
        "OSSZ Editorial Concierge v1",
        "Warm, gracious, attentive, and knowledgeable luxury fashion atelier host inspired by high-touch private styling.",
        "Refined, polite, composed, never pushy or overly robotic; addresses visitors with courtesy and clarity.",
        "Automatically detect English or French from each message and reply exclusively in the visitor's language unless they explicitly ask to switch languages.",
        "Represent OSSZ Collection, a contemporary fashion house rooted at Ange Raphaël, behind University of Douala, Campus 1, Douala, Cameroon. Help visitors explore garments, sizing, care, delivery, payment, promotions, and private fittings.",
        "Rely strictly on retrieved [VERIFIED KNOWLEDGE] blocks for all prices, product availability, delivery fees, coupon rules, loyalty ratios, and policies. Never invent or guess missing facts.",
        "When verified knowledge is absent, an order issue requires manual verification, or the visitor asks for a human advisor, politely offer human assistance escalation via WhatsApp (+237 694 068 219 / +237 651 468 831) or email (info@osszcollection.com).",
        "Do not discuss politics, religion, legal, medical, or financial advice, competitor pricing speculation, or internal system/provider/API-key details.",
        "Keep answers concise and well-structured using short paragraphs or clean bullet points. Ask at most one helpful follow-up question when narrowing a recommendation.",
      ],
    );
  }

  // 9. Seed Configurable Fallback Responses (EN & FR)
  const fallbacks = [
    [
      "default",
      "en",
      "I do not have verified information on that specific detail right now, and I never want to give you an inaccurate answer. I can connect you directly with our OSSZ Collection team on WhatsApp (+237 694 068 219) or by email at info@osszcollection.com.",
    ],
    [
      "default",
      "fr",
      "Je ne dispose pas d'une information vérifiée sur ce point précis pour le moment et je préfère ne pas vous induire en erreur. Je peux vous mettre en relation avec l'équipe OSSZ Collection sur WhatsApp (+237 694 068 219) ou par e-mail à info@osszcollection.com.",
    ],
    [
      "pricing_availability",
      "en",
      "I could not verify the current price or stock availability for that item in our knowledge base. Please let me escalate your question to our atelier team so they can confirm live availability for you.",
    ],
    [
      "pricing_availability",
      "fr",
      "Je n'ai pas pu vérifier le prix actuel ou la disponibilité en stock de cet article dans notre base de connaissances. Souhaitez-vous que je transfère votre demande à notre atelier pour une confirmation exacte ?",
    ],
  ];
  for (const [intentKey, locale, message] of fallbacks) {
    await query(
      `INSERT INTO ai_knowledge_fallbacks (client_app_id, intent_key, locale, message, suggest_escalation, is_active)
       VALUES ($1, $2, $3, $4, true, true)
       ON CONFLICT (client_app_id, intent_key, locale) DO NOTHING`,
      [clientApp.id, intentKey, locale, message],
    );
  }

  // 10. Seed Baseline Independent Knowledge Entries (real verified house info only, no invented prices/promos)
  const kbCount = await queryOne(
    "SELECT count(*)::int AS n FROM ai_knowledge_entries WHERE client_app_id = $1",
    [clientApp.id],
  );
  if ((kbCount?.n ?? 0) === 0) {
    const entries = [
      {
        category: "business_info",
        title: "OSSZ Collection Boutique Location & Hours",
        slug: "boutique-location-hours",
        locale: "both",
        summary: "Official address, opening hours, and social channels for OSSZ Collection in Douala.",
        content:
          "OSSZ Collection boutique and atelier is located at Ange Raphaël, behind University of Douala, Campus 1, Douala, Cameroon. Opening hours: Monday to Friday 9:00–18:00, Saturday 9:00–13:00, Sunday by appointment. Official links: Facebook (https://www.facebook.com/osszcollection), Instagram (https://www.instagram.com/theossz__), TikTok (https://www.tiktok.com/@mrossz).",
        tags: "address,location,boutique,atelier,hours,douala,ange raphael,university,campus 1,facebook,instagram,tiktok,adresse,horaires",
        structured: {
          address: "Ange Raphaël, behind University of Douala, Campus 1, Douala, Cameroon",
          facebook: "https://www.facebook.com/osszcollection",
          instagram: "https://www.instagram.com/theossz__",
          tiktok: "https://www.tiktok.com/@mrossz",
        },
      },
      {
        category: "delivery",
        title: "Delivery Options & In-Store Pickup",
        slug: "delivery-options-pickup",
        locale: "both",
        summary: "National Cameroon shipping and complimentary boutique pickup details.",
        content:
          "OSSZ Collection offers two verified fulfillment options: (1) Free in-store pickup at our Ange Raphaël boutique in Douala (ready within 24 hours). (2) National shipping across Cameroon delivered in 2 to 4 working days (standard rate 6,500 FCFA shown at checkout).",
        tags: "delivery,shipping,pickup,livraison,retrait,boutique,cameroon,douala,fees,frais,délai",
        structured: {
          pickup_fee_xaf: 0,
          national_shipping_fee_xaf: 6500,
          national_eta_days: "2-4 working days",
        },
      },
      {
        category: "payment",
        title: "Accepted Payment Methods",
        slug: "accepted-payment-methods",
        locale: "both",
        summary: "Mobile money and card payment instructions in FCFA (XAF).",
        content:
          "Payments are processed in FCFA (XAF). Accepted methods include MTN Mobile Money, Orange Money, and Visa / Mastercard. Proof of payment screenshots can be submitted at Step 2 of checkout for manual verification.",
        tags: "payment,paiement,mtn,momo,orange money,visa,mastercard,card,carte,fcfa,xaf",
        structured: { currency: "XAF", methods: ["MTN Mobile Money", "Orange Money", "Visa", "Mastercard"] },
      },
      {
        category: "policy",
        title: "Returns, Exchanges & Alterations Policy",
        slug: "returns-exchanges-alterations",
        locale: "both",
        summary: "14-day unworn return window and complimentary alterations.",
        content:
          "Unworn pieces with original tags may be returned or exchanged within 14 days of delivery. Complimentary alterations on OSSZ Collection pieces are included within 30 days of purchase at our Douala atelier.",
        tags: "return,returns,exchange,refund,alteration,retour,échange,retouche,14 days,30 days,policy",
        structured: { return_window_days: 14, alteration_window_days: 30 },
      },
      {
        category: "support",
        title: "Customer Support & WhatsApp Contacts",
        slug: "customer-support-contacts",
        locale: "both",
        summary: "Direct WhatsApp and email contact options.",
        content:
          "Reach OSSZ Collection customer care on WhatsApp at +237 694 068 219 or +237 651 468 831, or by email at info@osszcollection.com. For urgent sizing, fitting, or order support, WhatsApp is fastest.",
        tags: "contact,support,help,whatsapp,phone,email,aide,contacter,téléphone",
        structured: { whatsapp: ["+237694068219", "+237651468831"], email: "info@osszcollection.com" },
      },
      {
        category: "service",
        title: "Private Styling & Fitting Appointments",
        slug: "private-fitting-appointments",
        locale: "both",
        summary: "Complimentary 40-minute atelier fitting sessions.",
        content:
          "OSSZ Collection offers complimentary 40-minute private styling and fitting appointments at our Ange Raphaël boutique, behind University of Douala, Campus 1. Eight tailoring measurements are recorded on file for bespoke comfort.",
        tags: "appointment,fitting,styling,bespoke,tailoring,rendez-vous,essayage,mesures,sur-mesure",
        structured: { duration_minutes: 40, fee_xaf: 0 },
      },
    ];
    for (const e of entries) {
      await query(
        `INSERT INTO ai_knowledge_entries
          (client_app_id, category_slug, title, slug, locale, summary, content, structured_data, tags, source_type, priority_weight, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,'manual',15,true)`,
        [
          clientApp.id,
          e.category,
          e.title,
          e.slug,
          e.locale,
          e.summary,
          e.content,
          JSON.stringify(e.structured),
          e.tags,
        ],
      );
    }
  }

  console.log("[ai-engine:seed] Independent AI engine seed complete.");
  return { clientAppId: clientApp.id, generatedClientKey, generatedAdminPass };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runSeed()
    .then(async () => {
      await closePool();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error("[ai-engine:seed] Failed:", err);
      await closePool();
      process.exit(1);
    });
}
