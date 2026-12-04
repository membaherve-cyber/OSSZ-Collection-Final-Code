"use client";

import { useState, type ReactNode } from "react";

/**
 * Segmented control that swaps between the two rendered treatments.
 *
 * The option content itself is server-rendered and passed in as nodes, so this
 * component only decides which of them is on screen — it never re-fetches or
 * re-renders the artwork.
 */
export function OptionSwitch({ a, b }: { a: ReactNode; b: ReactNode }) {
  const [view, setView] = useState<"split" | "a" | "b">("split");

  const tabs: Array<[typeof view, string]> = [
    ["split", "Both"],
    ["a", "Option A"],
    ["b", "Option B"],
  ];

  return (
    <div>
      <div className="sticky top-[4.5rem] z-30 -mx-4 mb-8 border-y border-line bg-canvas/95 px-4 py-3 backdrop-blur">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex rounded-sm border border-line bg-paper p-1">
            {tabs.map(([key, label]) => (
              <button
                key={key}
                onClick={() => setView(key)}
                aria-pressed={view === key}
                className={`rounded-sm px-3.5 py-2 text-[0.68rem] font-medium uppercase tracking-[0.18em] transition-colors ${
                  view === key
                    ? "bg-ink text-white"
                    : "text-muted hover:bg-accent-soft hover:text-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted">
            Live rendering — both treatments run the same catalogue data.
          </p>
        </div>
      </div>

      <div className="grid gap-10">
        {view !== "b" && <div>{a}</div>}
        {view !== "a" && <div>{b}</div>}
      </div>
    </div>
  );
}
