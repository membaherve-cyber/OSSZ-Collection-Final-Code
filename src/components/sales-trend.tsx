import { formatXAF } from "@/lib/utils";

/**
 * §9.2 — 14-day revenue trend rendered as crisp inline SVG with zero extra
 * charting dependency and exact original data calculation.
 */
export function SalesTrend({ points }: { points: Array<{ day: string; total: number }> }) {
  if (points.length === 0) {
    return (
      <div className="mt-5 flex h-40 items-center justify-center rounded-xl border border-dashed border-line bg-canvas/50 text-sm text-muted">
        No sales recorded yet.
      </div>
    );
  }

  const W = 560;
  const H = 160;
  const PAD_X = 10;
  const PAD_Y = 14;
  const max = Math.max(...points.map((p) => p.total), 1);
  const step = points.length > 1 ? (W - PAD_X * 2) / (points.length - 1) : 0;

  const coords = points.map((p, i) => {
    const x = points.length > 1 ? PAD_X + i * step : W / 2;
    const y = H - PAD_Y - (p.total / max) * (H - PAD_Y * 2);
    return [x, y] as const;
  });

  const line = coords
    .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`)
    .join(" ");
  const area =
    coords.length > 1
      ? `${line} L${coords[coords.length - 1][0].toFixed(1)},${H - PAD_Y} L${coords[0][0].toFixed(1)},${H - PAD_Y} Z`
      : "";
  const peak = points.reduce((a, b) => (b.total > a.total ? b : a), points[0]);
  const total = points.reduce((sum, p) => sum + p.total, 0);

  return (
    <figure className="mt-4">
      <figcaption className="sr-only">
        Revenue over the last {points.length} days. Total {formatXAF(total)}, best day {peak.day} at{" "}
        {formatXAF(peak.total)}.
      </figcaption>

      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2">
        <p className="display text-2xl tabular-nums text-ink">{formatXAF(total)}</p>
        <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-[0.68rem] font-medium text-ink-soft tabular-nums">
          Peak {formatXAF(peak.total)} · {peak.day}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="mt-2 h-40 w-full overflow-visible"
        preserveAspectRatio="none"
        role="img"
        aria-label={`Revenue trend, total ${formatXAF(total)}`}
      >
        <defs>
          <linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--color-accent)" stopOpacity="0.24" />
            <stop offset="100%" stopColor="var(--color-accent)" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Subtle minimalist horizontal guide hairlines */}
        {[0.25, 0.5, 0.75, 1].map((ratio) => {
          const y = PAD_Y + (H - PAD_Y * 2) * ratio;
          return (
            <line
              key={ratio}
              x1={PAD_X}
              x2={W - PAD_X}
              y1={y}
              y2={y}
              stroke="var(--color-line)"
              strokeWidth="1"
              strokeDasharray={ratio === 1 ? undefined : "3 5"}
            />
          );
        })}

        {area ? <path d={area} fill="url(#trendFill)" /> : null}
        {coords.length > 1 ? (
          <path
            d={line}
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
        {coords.map(([x, y], i) => (
          <circle
            key={i}
            cx={x}
            cy={y}
            r="3.2"
            fill="var(--color-paper)"
            stroke="var(--color-accent)"
            strokeWidth="2"
          />
        ))}
      </svg>

      <div className="mt-2 flex justify-between text-[0.68rem] text-muted">
        <span>{points[0]?.day}</span>
        <span>{points[points.length - 1]?.day}</span>
      </div>
    </figure>
  );
}
