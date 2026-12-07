export const PROVIDER_CODES = Object.freeze({
  GROQ: "groq",
  GEMINI: "gemini",
});

export const CIRCUIT_STATES = Object.freeze({
  CLOSED: "CLOSED",
  OPEN: "OPEN",
  HALF_OPEN: "HALF_OPEN",
});

export const KEY_STATUSES = Object.freeze({
  ACTIVE: "active",
  COOLDOWN: "cooldown",
  QUOTA_EXHAUSTED: "quota_exhausted",
  INVALID: "invalid",
  DISABLED: "disabled",
});

export const ERROR_CLASSES = Object.freeze({
  AUTH_INVALID: "auth_invalid",             // HTTP 401
  PERMISSION_DENIED: "permission_denied",   // HTTP 403
  RATE_LIMITED: "rate_limited",             // HTTP 429 burst/RPM/TPM
  QUOTA_EXHAUSTED: "quota_exhausted",       // HTTP 429 daily/monthly/credit quota
  PROVIDER_INTERNAL: "provider_internal",   // HTTP 500
  PROVIDER_UNAVAILABLE: "provider_unavailable", // HTTP 502/503/504
  TIMEOUT: "timeout",                       // Abort / socket timeout
  NETWORK_ERROR: "network_error",           // DNS / ECONNREFUSED / reset
  INVALID_MODEL: "invalid_model",           // 404 or model-not-found / decommissioned
  MALFORMED_REQUEST: "malformed_request",   // HTTP 400 / 422 payload error (NO key rotation!)
  INVALID_RESPONSE: "invalid_response",     // Unparseable or empty provider response
  UNKNOWN: "unknown",
});

export const CONVERSATION_STATUSES = Object.freeze({
  ACTIVE: "active",
  RESTARTED: "restarted",
  ESCALATED: "escalated",
  CLOSED: "closed",
  EXPIRED: "expired",
  DELETED: "deleted",
});

export const KNOWLEDGE_CATEGORIES = Object.freeze([
  { slug: "faq", label: "Frequently Asked Questions" },
  { slug: "business_info", label: "Business Information" },
  { slug: "product_info", label: "Product Information" },
  { slug: "service", label: "Service Descriptions" },
  { slug: "policy", label: "Policies" },
  { slug: "delivery", label: "Delivery Information" },
  { slug: "payment", label: "Payment Instructions" },
  { slug: "support", label: "Customer Support" },
  { slug: "structured_entry", label: "Structured Entries" },
  { slug: "document", label: "Uploaded Documents" },
]);

export const VALID_KB_CATEGORIES = new Set(KNOWLEDGE_CATEGORIES.map((c) => c.slug));

export const ADMIN_ROLES = Object.freeze({
  SUPER_ADMIN: "super_admin",
  AI_OPERATOR: "ai_operator",
  KNOWLEDGE_EDITOR: "knowledge_editor",
  VIEWER: "viewer",
});

export const ROLE_RANK = Object.freeze({
  viewer: 1,
  knowledge_editor: 2,
  ai_operator: 3,
  super_admin: 4,
});

export const API_SCOPES = Object.freeze([
  "chat:write",
  "conversations:read",
  "conversations:write",
  "feedback:write",
  "escalate:write",
  "knowledge:read",
  "knowledge:write",
]);

export const SUPPORTED_LANGUAGES = new Set(["en", "fr"]);

/**
 * Default initial provider hierarchy & model priorities per Part 1 specification.
 * Stored in the database so administrators can change/reorder without code edits.
 */
export const DEFAULT_GROQ_MODELS = Object.freeze([
  {
    modelIdentifier: "openai/gpt-oss-120b",
    displayName: "OpenAI GPT-OSS 120B (Groq)",
    priority: 1,
    maxContextTokens: 131072,
    maxOutputTokens: 2048,
    defaultTemperature: 0.35,
    useForSummarization: false,
  },
  {
    modelIdentifier: "openai/gpt-oss-20b",
    displayName: "OpenAI GPT-OSS 20B (Groq)",
    priority: 2,
    maxContextTokens: 131072,
    maxOutputTokens: 2048,
    defaultTemperature: 0.35,
    useForSummarization: true,
  },
  {
    modelIdentifier: "qwen/qwen3.8-27b",
    displayName: "Qwen 3.8 27B (Groq)",
    priority: 3,
    maxContextTokens: 65536,
    maxOutputTokens: 2048,
    defaultTemperature: 0.35,
    useForSummarization: false,
  },
]);

export const DEFAULT_GEMINI_MODELS = Object.freeze([
  {
    modelIdentifier: "gemini-2.5-flash",
    displayName: "Google Gemini 2.5 Flash",
    priority: 1,
    maxContextTokens: 1048576,
    maxOutputTokens: 2048,
    defaultTemperature: 0.35,
    useForSummarization: true,
  },
]);
