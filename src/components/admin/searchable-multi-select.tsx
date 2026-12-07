"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";

export type MultiSelectOption = {
  id: number;
  label: string;
  subtitle?: string;
  badge?: string;
  searchText?: string;
};

export function SearchableMultiSelect({
  id,
  label,
  placeholder = "Search and select…",
  emptyText = "No matching records found.",
  options,
  selectedIds,
  onChange,
  helperText,
  tone = "default",
}: {
  id: string;
  label: string;
  placeholder?: string;
  emptyText?: string;
  options: MultiSelectOption[];
  selectedIds: number[];
  onChange: (nextIds: number[]) => void;
  helperText?: string;
  tone?: "default" | "exclusion";
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const optionById = useMemo(() => {
    const map = new Map<number, MultiSelectOption>();
    for (const o of options) map.set(o.id, o);
    return map;
  }, [options]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => {
      const hay = `${o.label} ${o.subtitle ?? ""} ${o.badge ?? ""} ${o.searchText ?? ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
    const t = window.setTimeout(() => searchInputRef.current?.focus(), 20);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function toggle(optId: number) {
    if (selectedSet.has(optId)) {
      onChange(selectedIds.filter((x) => x !== optId));
    } else {
      onChange([...selectedIds, optId]);
    }
  }

  function selectAllFiltered() {
    const next = new Set(selectedIds);
    for (const o of filtered) next.add(o.id);
    onChange(Array.from(next));
  }

  function clearAll() {
    onChange([]);
  }

  const chipStyle =
    tone === "exclusion"
      ? "border-red-200 bg-red-50 text-red-800"
      : "border-accent/30 bg-[#fbf7f3] text-ink";

  return (
    <div ref={rootRef} className="relative">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="label mb-1">
          {label}
        </label>
        {selectedIds.length > 0 ? (
          <button
            type="button"
            onClick={clearAll}
            className="text-[0.68rem] text-muted underline-offset-2 hover:text-ink hover:underline"
          >
            Clear ({selectedIds.length})
          </button>
        ) : null}
      </div>

      <button
        id={id}
        type="button"
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((prev) => !prev)}
        className="field flex min-h-[42px] w-full items-center justify-between gap-2 text-left text-sm"
      >
        <span className={selectedIds.length === 0 ? "text-muted" : "text-ink"}>
          {selectedIds.length === 0
            ? placeholder
            : `${selectedIds.length} ${selectedIds.length === 1 ? "item" : "items"} selected`}
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {selectedIds.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {selectedIds.map((sid) => {
            const opt = optionById.get(sid);
            return (
              <span
                key={sid}
                className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-0.5 text-[0.72rem] ${chipStyle}`}
              >
                <span className="truncate">{opt ? opt.label : `#${sid}`}</span>
                <button
                  type="button"
                  onClick={() => toggle(sid)}
                  aria-label={`Remove ${opt?.label ?? sid}`}
                  className="shrink-0 rounded-full p-0.5 hover:bg-black/10"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            );
          })}
        </div>
      ) : null}

      {open ? (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="absolute left-0 right-0 z-50 mt-1.5 overflow-hidden rounded-xl border border-line bg-paper shadow-[0_18px_40px_-14px_rgba(27,25,23,0.22)]"
        >
          <div className="flex items-center gap-2 border-b border-line bg-[#fafafa] px-3 py-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Type to filter…"
              className="w-full bg-transparent text-xs text-ink outline-none placeholder:text-muted"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="text-muted hover:text-ink"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          {filtered.length > 0 ? (
            <div className="flex items-center justify-between border-b border-line/70 px-3 py-1.5 text-[0.68rem] text-muted">
              <span>{filtered.length} shown</span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={selectAllFiltered}
                  className="font-medium text-accent hover:underline"
                >
                  Select matching
                </button>
                {selectedIds.length > 0 ? (
                  <button type="button" onClick={clearAll} className="hover:text-ink hover:underline">
                    Clear
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="max-h-56 overflow-y-auto py-1">
            {filtered.length === 0 ? (
              <p className="px-3 py-5 text-center text-xs text-muted">{emptyText}</p>
            ) : (
              filtered.map((opt) => {
                const checked = selectedSet.has(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="option"
                    aria-selected={checked}
                    onClick={() => toggle(opt.id)}
                    className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs transition-colors ${
                      checked
                        ? tone === "exclusion"
                          ? "bg-red-50/70 text-red-900"
                          : "bg-[#fbf7f3] text-ink"
                        : "text-ink hover:bg-accent-soft/60"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                          checked
                            ? tone === "exclusion"
                              ? "border-red-600 bg-red-600 text-white"
                              : "border-ink bg-ink text-white"
                            : "border-line bg-paper"
                        }`}
                      >
                        {checked ? <Check className="h-3 w-3" /> : null}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{opt.label}</span>
                        {opt.subtitle ? (
                          <span className="block truncate text-[0.68rem] text-muted">
                            {opt.subtitle}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    {opt.badge ? (
                      <span className="shrink-0 rounded-full border border-line bg-paper px-2 py-0.5 text-[0.62rem] text-ink-soft">
                        {opt.badge}
                      </span>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : null}

      {helperText ? <p className="mt-1 text-[0.68rem] text-muted">{helperText}</p> : null}
    </div>
  );
}
