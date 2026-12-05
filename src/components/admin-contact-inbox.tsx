"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Clock, Mail, Reply, Send, XCircle } from "lucide-react";

export type OutgoingReplyRecord = {
  id: number;
  channel: string;
  recipient: string;
  subject: string;
  body: string;
  status: string;
  error: string;
  createdAt: string;
};

type Message = {
  id: number;
  name: string;
  contact: string;
  message: string;
  handled: boolean;
  createdAt: string | Date;
};

interface Props {
  messages: Message[];
  initialRepliesByMessageId?: Record<number, OutgoingReplyRecord[]>;
  lastReplyMessageId?: string;
  lastReplyOk?: string;
  lastReplyError?: string;
}

function defaultSubjectFor(msg: Message): string {
  const firstLine = msg.message.split("\n")[0]?.trim() ?? "";
  if (firstLine.length > 0 && firstLine.length <= 60) {
    return `Re: ${firstLine} — OSSZ Collections`;
  }
  return `Re: Your message to OSSZ Collections`;
}

export function AdminContactInbox({
  messages: initialMessages,
  initialRepliesByMessageId = {},
  lastReplyMessageId,
  lastReplyOk,
  lastReplyError,
}: Props) {
  const [handledIds, setHandledIds] = useState<Set<number>>(() => new Set());
  const [repliesMap, setRepliesMap] = useState<Record<number, OutgoingReplyRecord[]>>(
    initialRepliesByMessageId,
  );
  const items = initialMessages.map((m) => (handledIds.has(m.id) ? { ...m, handled: true } : m));
  const [selectedId, setSelectedId] = useState<number | null>(initialMessages[0]?.id ?? null);
  const selected = items.find((m) => m.id === selectedId) ?? null;

  const [recipient, setRecipient] = useState(selected?.contact ?? "");
  const [subject, setSubject] = useState(selected ? defaultSubjectFor(selected) : "");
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

  function selectMessage(msg: Message) {
    setSelectedId(msg.id);
    setRecipient(msg.contact);
    setSubject(defaultSubjectFor(msg));
    setReplyText("");
    setFeedback(null);
  }

  async function sendReply() {
    if (!selected || !replyText.trim() || sending) return;
    setSending(true);
    setFeedback(null);
    try {
      const formData = new FormData();
      formData.append("messageId", String(selected.id));
      formData.append("recipient", recipient.trim() || selected.contact);
      formData.append("subject", subject.trim() || defaultSubjectFor(selected));
      formData.append("reply", replyText.trim());

      const res = await fetch("/api/contact-reply", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        body: formData,
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        error?: string;
        replyRecord?: OutgoingReplyRecord;
      } | null;

      if (data?.replyRecord) {
        const rec = data.replyRecord;
        setRepliesMap((prev) => ({
          ...prev,
          [selected.id]: [rec, ...(prev[selected.id] ?? [])],
        }));
      }

      if (!res.ok || !data?.ok) {
        setFeedback({
          id: selected.id,
          ok: false,
          text: data?.error || "Failed to send reply. The original message has been preserved.",
        });
        return;
      }

      setHandledIds((prev) => {
        const next = new Set(prev);
        next.add(selected.id);
        return next;
      });
      setReplyText("");
      setFeedback({
        id: selected.id,
        ok: true,
        text: data.message || "Reply sent successfully.",
      });
    } catch {
      setFeedback({
        id: selected.id,
        ok: false,
        text: "Could not reach the server. Your draft and the original message were preserved.",
      });
    } finally {
      setSending(false);
    }
  }

  const selectedReplies = selected ? (repliesMap[selected.id] ?? []) : [];

  return (
    <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
      {/* Incoming message list */}
      <div className="card overflow-hidden">
        <div className="border-b border-line px-4 py-3">
          <p className="eyebrow">Incoming messages</p>
        </div>
        <div className="max-h-[34rem] space-y-2 overflow-y-auto p-3">
          {items.length === 0 ? (
            <div className="py-12 text-center">
              <Mail className="mx-auto h-6 w-6 text-muted" strokeWidth={1.5} aria-hidden />
              <p className="mt-2 text-sm text-muted">
                No contact messages yet. Submissions from the public contact form appear here.
              </p>
            </div>
          ) : (
            items.map((m) => {
              const replyCount = (repliesMap[m.id] ?? []).length;
              const isSelected = selectedId === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => selectMessage(m)}
                  className={`w-full cursor-pointer rounded-xl border p-4 text-left text-sm transition-all ${
                    isSelected
                      ? "border-ink bg-canvas/80 shadow-xs"
                      : "border-transparent hover:border-line hover:bg-canvas/50"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{m.name}</p>
                      <p className="mt-0.5 truncate text-xs text-ink-soft">{m.contact}</p>
                    </div>
                    {!m.handled ? (
                      <span className="shrink-0 rounded-full bg-accent/12 px-2 py-0.5 text-[0.65rem] font-medium text-accent">
                        New
                      </span>
                    ) : (
                      <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[0.65rem] font-medium text-emerald-800">
                        Replied
                      </span>
                    )}
                  </div>
                  <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-ink-soft">
                    {m.message}
                  </p>
                  <div className="mt-2.5 flex items-center justify-between text-[0.68rem] text-muted">
                    <span>{new Date(m.createdAt).toLocaleString()}</span>
                    {replyCount > 0 ? (
                      <span className="inline-flex items-center gap-1 text-accent">
                        <Reply className="h-3 w-3" strokeWidth={1.7} aria-hidden />
                        {replyCount} {replyCount === 1 ? "reply" : "replies"}
                      </span>
                    ) : null}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Message thread + Reply composer */}
      <div className="card flex flex-col p-6">
        {selected ? (
          <div className="space-y-6">
            {/* Original message */}
            <div className="border-b border-line pb-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="display text-2xl text-ink">{selected.name}</h2>
                  <p className="mt-0.5 text-sm text-ink-soft">{selected.contact}</p>
                </div>
                <span className="text-xs text-muted">
                  {new Date(selected.createdAt).toLocaleString()}
                </span>
              </div>

              <div className="mt-4 rounded-xl border border-line bg-canvas/60 p-4 text-sm">
                <p className="whitespace-pre-wrap leading-relaxed text-ink">{selected.message}</p>
              </div>
            </div>

            {/* Previous Outgoing Replies */}
            {selectedReplies.length > 0 ? (
              <div className="space-y-3">
                <p className="eyebrow">Previous outgoing replies ({selectedReplies.length})</p>
                <ul className="space-y-2.5">
                  {selectedReplies.map((rep) => (
                    <li
                      key={rep.id}
                      className="rounded-xl border border-line bg-paper p-3.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="chip text-[0.62rem] capitalize">{rep.channel}</span>
                          {rep.subject ? (
                            <span className="font-medium text-ink">{rep.subject}</span>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.65rem] font-medium ${
                              rep.status === "sent"
                                ? "bg-emerald-50 text-emerald-800"
                                : rep.status === "failed"
                                  ? "bg-red-50 text-red-700"
                                  : "bg-amber-50 text-amber-800"
                            }`}
                          >
                            {rep.status === "sent" ? (
                              <CheckCircle2 className="h-3 w-3" aria-hidden />
                            ) : rep.status === "failed" ? (
                              <XCircle className="h-3 w-3" aria-hidden />
                            ) : (
                              <Clock className="h-3 w-3" aria-hidden />
                            )}
                            {rep.status}
                          </span>
                          <span className="text-[0.66rem] text-muted">
                            {new Date(rep.createdAt).toLocaleString()}
                          </span>
                        </div>
                      </div>
                      <p className="mt-2 whitespace-pre-wrap leading-relaxed text-ink-soft">
                        {rep.body}
                      </p>
                      {rep.error ? <p className="mt-1.5 text-red-600">{rep.error}</p> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* Reply Composer */}
            <div className="space-y-4 rounded-xl border border-line bg-canvas/40 p-5">
              <div className="flex items-center gap-2">
                <Reply className="h-4 w-4 text-accent" strokeWidth={1.7} aria-hidden />
                <h3 className="text-sm font-medium text-ink">Reply to {selected.name}</h3>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="reply-recipient">To (recipient)</label>
                  <input
                    id="reply-recipient"
                    type="text"
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                    className="field"
                  />
                </div>
                <div>
                  <label className="label" htmlFor="reply-subject">Subject</label>
                  <input
                    id="reply-subject"
                    type="text"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    className="field"
                  />
                </div>
              </div>

              <div>
                <label className="label" htmlFor="reply-body">Your reply</label>
                <textarea
                  id="reply-body"
                  ref={textareaRef}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  rows={5}
                  className="field resize-y"
                  placeholder="Write your reply here (supports English, French & UTF-8)…"
                />
              </div>

              {feedback && feedback.id === selected.id ? (
                <div
                  role={feedback.ok ? "status" : "alert"}
                  className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                    feedback.ok
                      ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                      : "border-red-200 bg-red-50 text-red-700"
                  }`}
                >
                  {feedback.text}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-muted">
                  Sent from the configured OSSZ email account (and queued for WhatsApp if a phone number is present).
                </p>
                <button
                  type="button"
                  onClick={() => void sendReply()}
                  className="btn btn-primary btn-sm"
                  disabled={sending || !replyText.trim()}
                >
                  <Send className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden />
                  {sending ? "Sending…" : "Send reply"}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 py-14 text-center text-sm text-muted">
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
