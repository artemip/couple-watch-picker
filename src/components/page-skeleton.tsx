export function PageSkeleton({ title, rows = 6 }: { title: string; rows?: number }) {
  return (
    <div className="mx-auto max-w-lg px-4 py-6" aria-busy="true" aria-label={`Loading ${title}`}>
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <div className="mt-2 h-4 w-24 animate-pulse rounded bg-white/5" />
      </div>
      <div className="space-y-3">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex gap-3 rounded-[20px] border border-white/8 bg-zinc-900 p-3">
            <div className="h-24 w-16 shrink-0 animate-pulse rounded-lg bg-white/5" />
            <div className="flex-1 space-y-2 py-1">
              <div className="h-4 w-2/3 animate-pulse rounded bg-white/5" />
              <div className="h-3 w-1/3 animate-pulse rounded bg-white/5" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
