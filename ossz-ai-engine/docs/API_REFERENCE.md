# OSSZ Independent AI Engine — REST API v1 Reference

- **Base URL (Local):** `http://127.0.0.1:4100`
- **API Prefix:** `/api/v1`
- **Authentication:** `Authorization: Bearer ossz_ai_<token>` or `X-AI-Engine-Key: ossz_ai_<token>` (except `GET /api/v1/health`).
- **Standard Response Headers:** `X-Request-Id`, `X-API-Version: 1.0`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `Cache-Control: no-store`.

---

## Endpoints Summary

| Method | Path | Scope Required | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/health` | Public (no auth) | Sanitized liveness & high-level provider readiness |
| `POST` | `/api/v1/chat` | `chat:write` | Send chat message (JSON or SSE streaming) |
| `POST` | `/api/v1/conversations` | `chat:write` | Create a new conversation session |
| `GET` | `/api/v1/conversations` | `conversations:read` | List previous conversations for returning visitor |
| `GET` | `/api/v1/conversations/{id}` | `conversations:read` | Fetch conversation metadata, summary & paginated messages |
| `POST` | `/api/v1/conversations/{id}/restart` | `chat:write` | Mark current thread restarted and open linked fresh thread |
| `DELETE` | `/api/v1/conversations/{id}/messages` | `chat:write` | Clear messages, summary & working memory |
| `DELETE` | `/api/v1/conversations/{id}` | `chat:write` | Soft-delete conversation per retention policy |
| `POST` | `/api/v1/feedback` | `feedback:write` | Submit message/conversation rating & comment |
| `POST` | `/api/v1/escalate` | `escalate:write` | Escalate thread to human support with handoff summary |
| `GET` | `/api/v1/knowledge` | `knowledge:read` | List or retrieve active verified knowledge entries |

---

## 1. `POST /api/v1/chat`

### Request Body
```json
{
  "message": "What are your delivery fees in Cameroon?",
  "conversation_id": "optional-uuid",
  "session_id": "optional-anonymous-session-token",
  "customer_id": "optional-authenticated-customer-id",
  "language": "en",
  "model": "optional-preferred-model-id",
  "stream": false,
  "metadata": { "channel": "web" }
}
```

### Normalized Success Response (`200 OK`)
```json
{
  "success": true,
  "request_id": "req_a1b2c3d4e5f6g7h8i9j0",
  "conversation_id": "3dac83d1-8f2a-4c9b-9b2a-1234567890ab",
  "message_id": 42,
  "provider": "groq",
  "model": "openai/gpt-oss-120b",
  "message": "We offer free in-store pickup at our Ange Raphaël boutique in Douala and national shipping across Cameroon for 6,500 FCFA (2–4 working days).",
  "language": "en",
  "usage": {
    "input_tokens": 48,
    "output_tokens": 21
  },
  "failover_used": false,
  "latency_ms": 412,
  "sources": [
    { "id": 2, "category": "delivery", "title": "Delivery Options & In-Store Pickup", "score": 2.41 }
  ]
}
```

### Streaming Mode (`"stream": true` or `Accept: text/event-stream`)
Emits Server-Sent Events:
- `event: delta` → `data: {"delta":"...", "provider":"groq", "model":"openai/gpt-oss-120b"}`
- `event: done` → `data: <full normalized response JSON>`
- `event: error` → `data: <controlled error JSON>`

---

## 2. Standard Error Envelope

Never leaks API keys, stack traces, or internal SQL errors:
```json
{
  "success": false,
  "request_id": "req_...",
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "message": "Too many messages sent. Please pause briefly.",
    "retryable": true,
    "retry_after_seconds": 42
  }
}
```

| HTTP | Code | Meaning |
|---|---|---|
| `400` | `MALFORMED_AI_REQUEST` | Upstream rejected malformed payload (no key rotation) |
| `401` | `UNAUTHORIZED` | Missing, invalid, revoked, or expired API key |
| `403` | `FORBIDDEN` | Missing scope or conversation owned by another visitor |
| `404` | `NOT_FOUND` / `ROUTE_NOT_FOUND` | Unknown conversation or route |
| `409` | `CONFLICT` | Unique constraint conflict |
| `413` | `PAYLOAD_TOO_LARGE` | Request body exceeds size cap |
| `422` | `VALIDATION_ERROR` | Invalid UUID, blank message, or length > 4000 chars |
| `429` | `RATE_LIMIT_EXCEEDED` | IP, client app, or session rate limit triggered |
| `503` | `AI_PROVIDERS_UNAVAILABLE` | Both Groq and Gemini failed or circuits open |

---

## 3. Usage Examples

### cURL
```bash
curl -X POST http://127.0.0.1:4100/api/v1/chat \
  -H "Authorization: Bearer ossz_ai_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"message":"Bonjour, où se trouve votre boutique ?","session_id":"visitor-123"}'
```

### JavaScript / Next.js Server-Side
```js
const res = await fetch(`${process.env.AI_ENGINE_URL}/api/v1/chat`, {
  method: "POST",
  headers: {
    "Authorization": `Bearer ${process.env.AI_ENGINE_API_KEY}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ message, conversation_id, session_id }),
});
const data = await res.json();
```

### PHP / Laravel
```php
$response = Http::withToken(config('services.ai_engine.key'))
    ->timeout(25)
    ->post(config('services.ai_engine.url') . '/api/v1/chat', [
        'message' => $message,
        'conversation_id' => $conversationId,
        'session_id' => $sessionId,
    ])->json();
```
