export default function OffersRewardsLoading() {
  return (
    <div className="bg-paper">
      <div className="bg-[#141311] py-20">
        <div className="wrap grid gap-10 lg:grid-cols-2">
          <div className="space-y-4">
            <div className="h-4 w-36 rounded bg-white/10" />
            <div className="h-14 w-4/5 rounded bg-white/10" />
            <div className="h-14 w-3/4 rounded bg-white/10" />
            <div className="h-5 w-full max-w-md rounded bg-white/10" />
            <div className="mt-6 flex gap-3">
              <div className="h-11 w-40 rounded bg-white/15" />
              <div className="h-11 w-40 rounded bg-white/10" />
            </div>
          </div>
          <div className="aspect-[4/3] rounded bg-white/10" />
        </div>
      </div>
      <div className="wrap py-20">
        <div className="h-8 w-56 rounded bg-accent-soft" />
        <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="space-y-3 border border-line p-4">
              <div className="aspect-[3/4] bg-accent-soft" />
              <div className="h-4 w-3/4 bg-accent-soft" />
              <div className="h-4 w-1/2 bg-accent-soft" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
