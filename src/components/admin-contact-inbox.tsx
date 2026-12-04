"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

type Message = {
  id: number;
  name: string;
  contact: string;
  message: string;
  handled: boolean;
  createdAt: Date;
};

interface Props {
  messages: Message[];
  lastReplyMessageId?: string;
  lastReplyOk?: string;
  lastReplyError?: string;
}

export function AdminContactInbox({
  messages: initialMessages,
  lastReplyMessageId,
  lastReplyOk,
  lastReplyError,
}: Props) {
  const [handledIds, setHandledIds] = useState<Set<number>>(() => new Set());
  const items = initialMessages.map((m) => (handledIds.has(m.id) ? { ...m, handled: true } : m));
  const [selectedId, setSelectedId] = useState<number | null>(initialMessages[0]?.id ?? null);
  const [replyText, setReplyText] = useState("");
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ id: number; ok: boolean; text: string } | null>(
    lastReplyMessageId && (lastReplyOk || lastReplyError)
      ? {
          id: Number(lastReplyMessageId),
          ok: Boolean(lastReplyOk),
          text: lastReplyOk
            ? "Reply sent successfully."
            : "Failed to send. Please try again.",
        }
      : null,
  );
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (selectedId && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [selectedId]);

  const selected = items.find((m) => m.id === selectedId);

  async function sendReply() {
    if (!selectedId || !replyText.trim() || sending) return;
    setSending(true);
    setFeedback(null);
    try {
      const formData = new FormData();
      formData.append("messageId", String(selectedId));
      formData.append("reply", replyText.trim());

      const res = await fetch("/api/contact-reply", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        body: formData,
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;

      if (!res.ok || !data?.ok) {
        setFeedback({
          id: selectedId,
          ok: false,
          text: data?.error || "Failed to send. Please try again.",
        });
        return;
      }

      setHandledIds((prev) => {
        const next = new Set(prev);
        next.add(selectedId);
        return next;
      });
      setReplyText("");
      setFeedback({ id: selectedId, ok: true, text: "Reply sent and queued for delivery." });
    } catch {
      setFeedback({
        id: selectedId,
        ok: false,
        text: "Could not reach the server. Please try again.",
      });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
      {/* Message list */}
      <div className="card overflow-hidden">
        <div className="h-96 overflow-y-auto space-y-2 p-3">
          {items.length === 0 ? (
            <p className="text-sm text-muted text-center pt-12">
              No contact messages yet. Submissions from the public contact form appear here.
            </p>
          ) : (
            items.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setSelectedId(m.id);
                  setReplyText("");
                }}
                className={`w-full text-left border rounded-lg p-4 transition-colors text-sm ${
                  selectedId === m.id
                    ? "border-ink bg-paper"
                    : "border-transparent hover:bg-accent-soft/30"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-ink">{m.name}</span>
                      <span className="text-xs text-muted">
                        {new Date(m.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-xs text-ink-soft mt-0.5 break-all">{m.contact}</p>
                  </div>
                  {!m.handled ? (
                    <span className="text-xs text-accent font-medium flex-shrink-0">
                      New
                    </span>
                  ) : (
                    <span className="text-xs text-muted flex-shrink-0">Replied</span>
                  )}
                </div>
                <p className="mt-2 text-xs text-ink-soft leading-relaxed line-clamp-2">
                  {m.message}
                </p>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Reply panel */}
      <div className="card p-5 flex flex-col">
        {selected ? (
          <>
            <div className="mb-5">
              <h3 className="font-medium text-ink">{selected.name}</h3>
              <p className="text-sm text-ink-soft">{selected.contact}</p>
            </div>

            <div className="rounded-lg border border-line bg-paper p-4 mb-5 text-sm flex-1">
              <p className="text-ink-soft leading-relaxed whitespace-pre-wrap">{selected.message}</p>
            </div>

            <h4 className="text-sm font-medium text-ink mb-2">Your reply</h4>
            <textarea
              ref={textareaRef}
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              rows={6}
              className="field resize-none"
              placeholder="Type your reply here…"
            />

            {feedback && feedback.id === selectedId ? (
              <p className={`mt-3 text-xs ${feedback.ok ? "text-accent" : "text-red-600"}`}>
                {feedback.text}
              </p>
            ) : null}

            <button
              type="button"
              onClick={() => void sendReply()}
              className="btn btn-primary mt-3"
              disabled={sending || !replyText.trim()}
            >
              {sending ? "Sending…" : "Send reply"}
            </button>

            <p className="mt-3 text-xs text-muted">
              The reply will be sent via email (if available) and WhatsApp (if phone number).
            </p>
          </>
        ) : (
          <div className="py-10 text-center text-sm text-muted flex-1 flex flex-col items-center justify-center gap-3">
            <p>Select a message to read and reply to it.</p>
            <Link
              href="/contact"
              className="btn btn-ghost btn-sm"
              target="_blank"
              rel="noreferrer"
            >
              Open contact page
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
