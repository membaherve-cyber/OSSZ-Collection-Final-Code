/**
 * WhatsApp Business Cloud API integration (Meta Graph API).
 *
 * Sends OTP verification codes through an approved AUTHENTICATION template.
 * Configuration is entirely environment-driven so credentials never live in code:
 *
 *   WHATSAPP_ACCESS_TOKEN        — permanent system-user token (server-side only)
 *   WHATSAPP_PHONE_NUMBER_ID     — the sender's phone number id
 *   WHATSAPP_OTP_TEMPLATE        — approved authentication template name (default: "ossz_otp")
 *   WHATSAPP_OTP_LANGUAGE        — template language code (default: "en")
 *   WHATSAPP_API_VERSION         — Graph API version (default: "v21.0")
 *
 * The template must exist in your Meta Business Suite with two body variables:
 *   {{1}} = the OTP code, {{2}} = expiry in minutes (e.g. "5").
 */
export type WhatsAppResult =
  | { ok: true; messageId: string | null }
  | { ok: false; reason: "unconfigured" | "upstream_error" | "invalid_target"; detail?: string };

export function isWhatsAppConfigured(): boolean {
  return Boolean(
    (process.env.WHATSAPP_ACCESS_TOKEN || "").trim() &&
      (process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim(),
  );
}

export async function sendWhatsAppOtp(opts: {
  targetDigits: string;
  code: string;
  ttlMinutes?: number;
}): Promise<WhatsAppResult> {
  const token = (process.env.WHATSAPP_ACCESS_TOKEN || "").trim();
  const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
  if (!token || !phoneNumberId) {
    return { ok: false, reason: "unconfigured" };
  }

  const digits = String(opts.targetDigits || "").replace(/[^\d]/g, "");
  if (!/^\d{8,15}$/.test(digits)) {
    return { ok: false, reason: "invalid_target" };
  }

  const template = (process.env.WHATSAPP_OTP_TEMPLATE || "ossz_otp").trim();
  const language = (process.env.WHATSAPP_OTP_LANGUAGE || "en").trim();
  const version = (process.env.WHATSAPP_API_VERSION || "v21.0").trim();
  const ttl = String(opts.ttlMinutes ?? 5);

  const url = `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(phoneNumberId)}/messages`;

  const payload = {
    messaging_product: "whatsapp",
    to: digits,
    type: "template",
    template: {
      name: template,
      language: { code: language },
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", parameter_name: "1", text: opts.code },
            { type: "text", parameter_name: "2", text: ttl },
          ],
        },
      ],
    },
  };

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });

    const bodyText = await res.text().catch(() => "");
    if (!res.ok) {
      // Never leak tokens; return Meta's own error text only.
      let detail = bodyText.slice(0, 400);
      try {
        const parsed = JSON.parse(bodyText) as { error?: { message?: string } };
        detail = parsed?.error?.message ?? detail;
      } catch {
        // keep raw text
      }
      return { ok: false, reason: "upstream_error", detail };
    }

    let messageId: string | null = null;
    try {
      const parsed = JSON.parse(bodyText) as { messages?: Array<{ id?: string }> };
      messageId = parsed?.messages?.[0]?.id ?? null;
    } catch {
      // non-JSON success responses are rare; treat as accepted
    }
    return { ok: true, messageId };
  } catch (err) {
    return {
      ok: false,
      reason: "upstream_error",
      detail: err instanceof Error ? err.message : "network error",
    };
  }
}

/**
 * Test the WhatsApp channel end-to-end with a single test number.
 * Used by the admin “Test WhatsApp” action to verify Meta delivery.
 */
export async function testWhatsAppConfiguration(opts: { toDigits: string }): Promise<WhatsAppResult> {
  return sendWhatsAppOtp({ targetDigits: opts.toDigits, code: "123456", ttlMinutes: 5 });
}
