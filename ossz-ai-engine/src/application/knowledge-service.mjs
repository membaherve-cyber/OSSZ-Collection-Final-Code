import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config/env.mjs";
import { VALID_KB_CATEGORIES } from "../domain/constants.mjs";
import { NotFoundError, ValidationError } from "../domain/errors.mjs";
import { query, queryOne } from "../infrastructure/db.mjs";
import { getEngineSetting } from "./settings-service.mjs";

const ALLOWED_DOC_EXTS = new Set([".txt", ".md", ".csv", ".json"]);
const MAX_DOC_BYTES = 5 * 1024 * 1024; // 5 MB

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "your", "have", "are", "was", "were",
  "what", "where", "when", "how", "can", "could", "would", "about", "please", "tell", "show",
  "does", "into", "they", "them", "you", "our", "out",
  "les", "des", "une", "pour", "avec", "dans", "sur", "est", "sont", "vous", "votre", "vos",
  "notre", "nos", "que", "qui", "quoi", "quel", "quelle", "quels", "quelles", "comment",
  "puis", "peux", "pouvez", "avoir", "etre", "être", "faire", "mais", "pas", "plus", "très",
]);

const BILINGUAL_SYNONYMS = {
  livraison: ["delivery", "shipping"],
  expedition: ["shipping", "delivery"],
  retrait: ["pickup"],
  paiement: ["payment"],
  payer: ["payment"],
  retour: ["return", "returns"],
  retours: ["return", "returns"],
  echange: ["exchange"],
  retouche: ["alteration", "alterations"],
  adresse: ["address", "location"],
  ou: ["where", "location", "address"],
  horaires: ["hours"],
  rendez: ["appointment", "fitting"],
  essayage: ["fitting", "appointment"],
  contacter: ["contact", "support", "whatsapp"],
  delivery: ["livraison", "shipping"],
  shipping: ["delivery", "livraison"],
  pickup: ["retrait"],
  payment: ["paiement"],
  return: ["retour", "policy"],
  address: ["adresse", "location"],
  hours: ["horaires"],
  appointment: ["rendez-vous", "essayage", "fitting"],
};

const FACTUAL_QUERY_RE =
  /\b(price|prices|cost|how much|in stock|available|availability|stock|fee|fees|coupon|promo ?code|discount code|loyalty points|refund policy|warranty|combien|prix|co[uû]t|en stock|disponible|frais|code promo|remboursement|garantie)\b/i;

function normalizeText(raw) {
  return String(raw ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function extractTokens(raw) {
  const tokens = normalizeText(raw)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  const expanded = new Set(tokens.slice(0, 12));
  for (const t of tokens.slice(0, 8)) {
    const syns = BILINGUAL_SYNONYMS[t];
    if (syns) for (const s of syns) expanded.add(s);
  }
  return Array.from(expanded).slice(0, 18);
}

function slugify(str) {
  return normalizeText(str)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 140);
}

/**
 * Provider-independent retrieval combining PostgreSQL FULLTEXT `ts_rank`,
 * token/tag/title matching, locale weighting, and active schedule filtering.
 */
export async function retrieveKnowledge({
  clientAppId,
  queryText,
  locale = "en",
  category = null,
  topK = null,
  maxChars = null,
}) {
  const limit = Math.max(
    1,
    Math.min(15, Number(topK ?? (await getEngineSetting("kb_top_k", 5))) || 5),
  );
  const charBudget = Math.max(
    400,
    Math.min(16_000, Number(maxChars ?? (await getEngineSetting("kb_max_context_chars", 4500))) || 4500),
  );

  const tokens = extractTokens(queryText);
  if (tokens.length === 0) {
    return { entries: [], topScore: 0, isFactualQuery: FACTUAL_QUERY_RE.test(queryText || "") };
  }

  const tsOrQuery = tokens.map((t) => `${t}:*`).join(" | ");
  const params = [clientAppId, tsOrQuery, locale];
  let catClause = "";
  if (category && VALID_KB_CATEGORIES.has(category)) {
    params.push(category);
    catClause = `AND category_slug = $${params.length}`;
  }

  const { rows } = await query(
    `SELECT
       id, category_slug, title, slug, locale, summary, content, structured_data,
       tags, source_type, source_ref, priority_weight, updated_at,
       ts_rank_cd(search_vector, to_tsquery('simple', $2)) AS fts_rank
     FROM ai_knowledge_entries
     WHERE client_app_id = $1
       AND is_active = TRUE
       AND (locale = 'both' OR locale = $3)
       AND (effective_from IS NULL OR effective_from <= NOW())
       AND (effective_until IS NULL OR effective_until >= NOW())
       ${catClause}
     ORDER BY fts_rank DESC, priority_weight DESC, id ASC
     LIMIT 30`,
    params,
  );

  // Hybrid scoring combining FTS rank + normalized token overlap on title/tags/content
  const scored = rows
    .map((row) => {
      const hayTitle = normalizeText(`${row.title} ${row.tags}`);
      const hayBody = normalizeText(`${row.summary} ${row.content}`);
      let hits = 0;
      let titleHits = 0;
      for (const tok of tokens) {
        if (hayTitle.includes(tok)) {
          titleHits += 1;
          hits += 1;
        } else if (hayBody.includes(tok)) {
          hits += 1;
        }
      }
      const fts = Number(row.fts_rank ?? 0);
      const localeBoost = row.locale === locale ? 0.15 : 0;
      const weightBoost = Math.min(0.4, (row.priority_weight || 10) / 100);
      const score = fts * 3 + titleHits * 0.8 + hits * 0.35 + localeBoost + (hits > 0 || fts > 0 ? weightBoost : 0);
      return { row, score, hits, fts };
    })
    .filter((item) => item.hits > 0 || item.fts > 0)
    .sort((a, b) => b.score - a.score);

  const selected = [];
  let usedChars = 0;
  for (const item of scored) {
    if (selected.length >= limit) break;
    const len = (item.row.title?.length || 0) + (item.row.content?.length || 0);
    if (selected.length > 0 && usedChars + len > charBudget) continue;
    usedChars += len;
    selected.push({
      id: item.row.id,
      category_slug: item.row.category_slug,
      title: item.row.title,
      slug: item.row.slug,
      locale: item.row.locale,
      summary: item.row.summary,
      content: item.row.content,
      structured_data: item.row.structured_data ?? {},
      tags: item.row.tags,
      source_type: item.row.source_type,
      score: Math.round(item.score * 1000) / 1000,
    });
  }

  return {
    entries: selected,
    topScore: selected[0]?.score ?? 0,
    isFactualQuery: FACTUAL_QUERY_RE.test(String(queryText ?? "")),
  };
}

export async function getFallbackMessage(clientAppId, locale = "en", intentKey = "default") {
  const row = await queryOne(
    `SELECT message, suggest_escalation
     FROM ai_knowledge_fallbacks
     WHERE client_app_id = $1 AND is_active = TRUE AND locale = $2
       AND intent_key IN ($3, 'default')
     ORDER BY CASE WHEN intent_key = $3 THEN 0 ELSE 1 END ASC
     LIMIT 1`,
    [clientAppId, locale === "fr" ? "fr" : "en", intentKey],
  );
  if (row) return row;
  return {
    message:
      locale === "fr"
        ? "Je ne dispose pas d'une information vérifiée sur ce point pour le moment. Souhaitez-vous contacter notre équipe ?"
        : "I do not have verified information on that point right now. Would you like me to connect you with our team?",
    suggest_escalation: true,
  };
}

/* ------------------------------------------------------------------ */
/* Public & Admin Knowledge CRUD                                       */
/* ------------------------------------------------------------------ */

export async function listKnowledgeEntries({
  clientAppId,
  category = null,
  locale = null,
  q = null,
  includeInactive = false,
  limit = 50,
  offset = 0,
}) {
  const safeLimit = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 50)));
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
  const conds = ["client_app_id = $1"];
  const params = [clientAppId];

  if (!includeInactive) {
    conds.push("is_active = TRUE");
    conds.push("(effective_from IS NULL OR effective_from <= NOW())");
    conds.push("(effective_until IS NULL OR effective_until >= NOW())");
  }
  if (category && VALID_KB_CATEGORIES.has(category)) {
    params.push(category);
    conds.push(`category_slug = $${params.length}`);
  }
  if (locale && ["en", "fr", "both"].includes(locale)) {
    params.push(locale);
    conds.push(`(locale = $${params.length} OR locale = 'both')`);
  }
  if (q && String(q).trim()) {
    const term = `%${String(q).trim().slice(0, 120)}%`;
    params.push(term);
    const idx = params.length;
    conds.push(`(title ILIKE $${idx} OR summary ILIKE $${idx} OR content ILIKE $${idx} OR tags ILIKE $${idx})`);
  }

  const where = conds.join(" AND ");
  const [countRes, listRes] = await Promise.all([
    queryOne(`SELECT count(*)::int AS total FROM ai_knowledge_entries WHERE ${where}`, params),
    query(
      `SELECT id, client_app_id, document_id, category_slug, title, slug, locale, summary,
              content, structured_data, tags, source_type, source_ref, priority_weight,
              is_active, effective_from, effective_until, created_at, updated_at
       FROM ai_knowledge_entries
       WHERE ${where}
       ORDER BY priority_weight DESC, updated_at DESC, id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, safeLimit, safeOffset],
    ),
  ]);

  return {
    total: Number(countRes?.total ?? 0),
    limit: safeLimit,
    offset: safeOffset,
    items: listRes.rows,
  };
}

export async function createKnowledgeEntry({
  clientAppId,
  categorySlug,
  title,
  locale = "both",
  summary = "",
  content,
  structuredData = {},
  tags = "",
  sourceType = "manual",
  sourceRef = "",
  priorityWeight = 10,
  isActive = true,
  effectiveFrom = null,
  effectiveUntil = null,
  documentId = null,
}) {
  const cat = String(categorySlug ?? "faq").trim();
  if (!VALID_KB_CATEGORIES.has(cat)) {
    throw new ValidationError(`Invalid knowledge category "${cat}".`);
  }
  const cleanTitle = String(title ?? "").trim().slice(0, 220);
  const cleanContent = String(content ?? "").trim();
  if (!cleanTitle) throw new ValidationError("Title is required.");
  if (!cleanContent) throw new ValidationError("Content is required.");

  const safeLocale = ["en", "fr", "both"].includes(locale) ? locale : "both";
  let parsedStructured = {};
  if (structuredData && typeof structuredData === "object") {
    parsedStructured = structuredData;
  } else if (typeof structuredData === "string" && structuredData.trim()) {
    try {
      parsedStructured = JSON.parse(structuredData);
    } catch {
      throw new ValidationError("structured_data must be valid JSON.");
    }
  }

  return queryOne(
    `INSERT INTO ai_knowledge_entries
      (client_app_id, document_id, category_slug, title, slug, locale, summary, content,
       structured_data, tags, source_type, source_ref, priority_weight, is_active,
       effective_from, effective_until)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16)
     RETURNING *`,
    [
      clientAppId,
      documentId,
      cat,
      cleanTitle,
      slugify(cleanTitle),
      safeLocale,
      String(summary ?? "").trim().slice(0, 600),
      cleanContent.slice(0, 30_000),
      JSON.stringify(parsedStructured),
      String(tags ?? "").trim().slice(0, 500),
      ["manual", "document", "api_sync"].includes(sourceType) ? sourceType : "manual",
      String(sourceRef ?? "").trim().slice(0, 200),
      Math.max(0, Math.min(100, Math.trunc(Number(priorityWeight) || 10))),
      Boolean(isActive),
      effectiveFrom ? new Date(effectiveFrom) : null,
      effectiveUntil ? new Date(effectiveUntil) : null,
    ],
  );
}

export async function updateKnowledgeEntry(id, patch = {}) {
  const cleanId = Math.trunc(Number(id));
  const existing = await queryOne("SELECT * FROM ai_knowledge_entries WHERE id = $1", [cleanId]);
  if (!existing) throw new NotFoundError("Knowledge entry not found.");

  const cat = patch.category_slug ? String(patch.category_slug).trim() : existing.category_slug;
  if (!VALID_KB_CATEGORIES.has(cat)) throw new ValidationError(`Invalid category "${cat}".`);
  const title = patch.title !== undefined ? String(patch.title).trim().slice(0, 220) : existing.title;
  const content = patch.content !== undefined ? String(patch.content).trim() : existing.content;
  if (!title || !content) throw new ValidationError("Title and content are required.");

  let structured = existing.structured_data ?? {};
  if (patch.structured_data !== undefined) {
    if (typeof patch.structured_data === "string") {
      try {
        structured = patch.structured_data.trim() ? JSON.parse(patch.structured_data) : {};
      } catch {
        throw new ValidationError("structured_data must be valid JSON.");
      }
    } else if (patch.structured_data && typeof patch.structured_data === "object") {
      structured = patch.structured_data;
    }
  }

  return queryOne(
    `UPDATE ai_knowledge_entries
     SET
       category_slug = $2,
       title = $3,
       slug = $4,
       locale = $5,
       summary = $6,
       content = $7,
       structured_data = $8::jsonb,
       tags = $9,
       priority_weight = $10,
       is_active = $11,
       effective_from = $12,
       effective_until = $13,
       updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      cleanId,
      cat,
      title,
      slugify(title),
      patch.locale && ["en", "fr", "both"].includes(patch.locale) ? patch.locale : existing.locale,
      patch.summary !== undefined ? String(patch.summary).trim().slice(0, 600) : existing.summary,
      content.slice(0, 30_000),
      JSON.stringify(structured),
      patch.tags !== undefined ? String(patch.tags).trim().slice(0, 500) : existing.tags,
      patch.priority_weight !== undefined
        ? Math.max(0, Math.min(100, Math.trunc(Number(patch.priority_weight) || 10)))
        : existing.priority_weight,
      patch.is_active !== undefined ? Boolean(patch.is_active) : existing.is_active,
      patch.effective_from !== undefined
        ? patch.effective_from
          ? new Date(patch.effective_from)
          : null
        : existing.effective_from,
      patch.effective_until !== undefined
        ? patch.effective_until
          ? new Date(patch.effective_until)
          : null
        : existing.effective_until,
    ],
  );
}

export async function deleteKnowledgeEntry(id) {
  const row = await queryOne("DELETE FROM ai_knowledge_entries WHERE id = $1 RETURNING id, title", [
    Math.trunc(Number(id)),
  ]);
  if (!row) throw new NotFoundError("Knowledge entry not found.");
  return row;
}

/** Splits a knowledge document into clean overlapping paragraph chunks (~1,200 chars). */
function chunkText(rawText, maxChunkChars = 1200, overlapChars = 150) {
  const clean = String(rawText ?? "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  if (clean.length <= maxChunkChars) return [clean];

  const paragraphs = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let current = "";
  for (const para of paragraphs) {
    if ((current + "\n\n" + para).length <= maxChunkChars) {
      current = current ? `${current}\n\n${para}` : para;
    } else {
      if (current) chunks.push(current);
      if (para.length <= maxChunkChars) {
        const tail = current ? current.slice(-overlapChars) : "";
        current = tail ? `${tail}\n${para}` : para;
      } else {
        for (let i = 0; i < para.length; i += maxChunkChars - overlapChars) {
          chunks.push(para.slice(i, i + maxChunkChars));
        }
        current = "";
      }
    }
  }
  if (current) chunks.push(current);
  return chunks.slice(0, 60);
}

/**
 * Ingests an uploaded knowledge document (.txt, .md, .csv, .json), stores it
 * outside the public webroot, chunks it, and indexes all chunks into `ai_knowledge_entries`.
 */
export async function ingestKnowledgeDocument({
  clientAppId,
  originalName,
  mimeType = "text/plain",
  buffer,
  categorySlug = "document",
  locale = "both",
  tags = "",
  uploadedBy = null,
}) {
  const safeName = path.basename(String(originalName || "document.txt")).slice(0, 200);
  const ext = path.extname(safeName).toLowerCase();
  if (!ALLOWED_DOC_EXTS.has(ext)) {
    throw new ValidationError("Unsupported document type. Allowed: .txt, .md, .csv, .json");
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ValidationError("Uploaded document is empty.");
  }
  if (buffer.length > MAX_DOC_BYTES) {
    throw new ValidationError("Document exceeds 5 MB limit.");
  }
  // Reject binary / executable bytes containing NUL
  if (buffer.includes(0)) {
    throw new ValidationError("Binary/executable files are not permitted as text documents.");
  }

  const hash = crypto.createHash("sha256").update(buffer).digest("hex");
  const uploadDir = path.join(config.storageDir, "uploads");
  await fs.mkdir(uploadDir, { recursive: true });
  const storedFile = `${Date.now()}-${hash.slice(0, 12)}${ext}`;
  const storedPath = path.join(uploadDir, storedFile);
  await fs.writeFile(storedPath, buffer);

  const cat = VALID_KB_CATEGORIES.has(categorySlug) ? categorySlug : "document";
  const safeLocale = ["en", "fr", "both"].includes(locale) ? locale : "both";

  const doc = await queryOne(
    `INSERT INTO ai_knowledge_documents
      (client_app_id, category_slug, original_name, stored_path, mime_type, file_size, sha256_hash, locale, parse_status, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9)
     RETURNING *`,
    [clientAppId, cat, safeName, storedPath, mimeType.slice(0, 120), buffer.length, hash, safeLocale, uploadedBy],
  );

  try {
    let textContent = buffer.toString("utf8");
    if (ext === ".json") {
      const parsed = JSON.parse(textContent);
      textContent = JSON.stringify(parsed, null, 2);
    }
    const chunks = chunkText(textContent);
    const baseTitle = safeName.replace(/\.[^.]+$/, "");
    for (let i = 0; i < chunks.length; i += 1) {
      await createKnowledgeEntry({
        clientAppId,
        documentId: doc.id,
        categorySlug: cat,
        title: chunks.length > 1 ? `${baseTitle} (Part ${i + 1}/${chunks.length})` : baseTitle,
        locale: safeLocale,
        summary: `Indexed chunk from uploaded document ${safeName}.`,
        content: chunks[i],
        tags: [tags, baseTitle, ext.slice(1)].filter(Boolean).join(", "),
        sourceType: "document",
        sourceRef: safeName,
        priorityWeight: 12,
        isActive: true,
      });
    }
    const updated = await queryOne(
      `UPDATE ai_knowledge_documents
       SET parse_status = 'indexed', chunk_count = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [doc.id, chunks.length],
    );
    return updated;
  } catch (err) {
    await query(
      `UPDATE ai_knowledge_documents
       SET parse_status = 'failed', error_message = $2, updated_at = NOW()
       WHERE id = $1`,
      [doc.id, String(err.message || err).slice(0, 400)],
    );
    throw new ValidationError(`Could not parse uploaded document: ${err.message}`);
  }
}

export async function listKnowledgeDocuments(clientAppId) {
  const { rows } = await query(
    `SELECT id, client_app_id, category_slug, original_name, mime_type, file_size,
            sha256_hash, locale, parse_status, chunk_count, error_message, created_at
     FROM ai_knowledge_documents
     WHERE client_app_id = $1
     ORDER BY created_at DESC`,
    [clientAppId],
  );
  return rows;
}

export async function deleteKnowledgeDocument(id) {
  const doc = await queryOne(
    "DELETE FROM ai_knowledge_documents WHERE id = $1 RETURNING id, original_name, stored_path",
    [Math.trunc(Number(id))],
  );
  if (!doc) throw new NotFoundError("Document not found.");
  if (doc.stored_path) {
    await fs.unlink(doc.stored_path).catch(() => {});
  }
  return { id: doc.id, original_name: doc.original_name };
}

export async function listFallbacks(clientAppId) {
  const { rows } = await query(
    "SELECT * FROM ai_knowledge_fallbacks WHERE client_app_id = $1 ORDER BY intent_key, locale",
    [clientAppId],
  );
  return rows;
}

export async function saveFallback({ clientAppId, intentKey = "default", locale = "en", message, suggestEscalation = true, isActive = true }) {
  const cleanMsg = String(message ?? "").trim();
  if (!cleanMsg) throw new ValidationError("Fallback message cannot be empty.");
  return queryOne(
    `INSERT INTO ai_knowledge_fallbacks (client_app_id, intent_key, locale, message, suggest_escalation, is_active, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,NOW())
     ON CONFLICT (client_app_id, intent_key, locale) DO UPDATE SET
       message = EXCLUDED.message,
       suggest_escalation = EXCLUDED.suggest_escalation,
       is_active = EXCLUDED.is_active,
       updated_at = NOW()
     RETURNING *`,
    [
      clientAppId,
      String(intentKey || "default").trim().slice(0, 60),
      locale === "fr" ? "fr" : "en",
      cleanMsg.slice(0, 1500),
      Boolean(suggestEscalation),
      Boolean(isActive),
    ],
  );
}
