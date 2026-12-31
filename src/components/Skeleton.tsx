import React from 'react';

export function SkeletonBlock({ className = '' }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`skeleton-shimmer rounded-xl ${className}`}
    />
  );
}

export function TableSkeleton({ rows = 6, cols = 6 }: { rows?: number; cols?: number }) {
  return (
    <div role="status" aria-label="جاري تحميل البيانات" className="divide-y divide-[var(--border-subtle)]">
      {Array.from({ length: rows }).map((_, rIdx) => (
        <div
          key={rIdx}
          className="grid gap-4 px-4 py-3.5"
          style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: cols }).map((_, cIdx) => (
            <SkeletonBlock
              key={cIdx}
              className={
                cIdx === 0
                  ? 'h-4 w-24'
                  : cIdx === cols - 1
                    ? 'h-6 w-20 justify-self-end rounded-lg'
                    : 'h-4 w-full max-w-[140px]'
              }
            />
          ))}
        </div>
      ))}
    </div>
  );
}

export function CustomerProfileSkeleton() {
  return (
    <div role="status" aria-label="جاري تحميل ملف العميل" className="space-y-5">
      <div className="glass-panel rounded-3xl p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <SkeletonBlock className="h-14 w-14 rounded-2xl" />
            <div className="space-y-2">
              <SkeletonBlock className="h-5 w-44" />
              <SkeletonBlock className="h-3.5 w-32" />
            </div>
          </div>
          <div className="flex gap-2">
            <SkeletonBlock className="h-9 w-28 rounded-xl" />
            <SkeletonBlock className="h-9 w-24 rounded-xl" />
          </div>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="glass-card space-y-2 rounded-2xl p-3">
              <SkeletonBlock className="h-3 w-16" />
              <SkeletonBlock className="h-6 w-12" />
            </div>
          ))}
        </div>
      </div>

      <div className="glass-panel space-y-3 rounded-3xl p-6">
        <SkeletonBlock className="h-4 w-36" />
        <TableSkeleton rows={4} cols={4} />
      </div>
    </div>
  );
}

export function NotificationListSkeleton({ count = 5 }: { count?: number }) {
  return (
    <div role="status" aria-label="جاري تحميل الإشعارات" className="divide-y divide-[var(--border-subtle)]">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="flex items-start justify-between gap-4 px-5 py-4">
          <div className="flex flex-1 items-start gap-3">
            <SkeletonBlock className="mt-1 h-4 w-4 shrink-0 rounded-md" />
            <div className="flex-1 space-y-2">
              <div className="flex items-center gap-2">
                <SkeletonBlock className="h-4 w-44" />
                <SkeletonBlock className="h-3 w-12" />
              </div>
              <SkeletonBlock className="h-3.5 w-3/4" />
              <SkeletonBlock className="h-3 w-40" />
            </div>
          </div>
          <div className="flex gap-2">
            <SkeletonBlock className="h-8 w-20 rounded-xl" />
            <SkeletonBlock className="h-8 w-8 rounded-xl" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function CardGridSkeleton({ count = 6, colsClass = 'sm:grid-cols-2 lg:grid-cols-3' }: { count?: number; colsClass?: string }) {
  return (
    <div role="status" aria-label="جاري التحميل" className={`grid grid-cols-1 gap-4 ${colsClass}`}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="glass-panel space-y-3 rounded-3xl p-5">
          <div className="flex items-center justify-between">
            <SkeletonBlock className="h-3.5 w-24" />
            <SkeletonBlock className="h-8 w-8 rounded-xl" />
          </div>
          <SkeletonBlock className="h-7 w-28" />
          <SkeletonBlock className="h-3 w-40" />
        </div>
      ))}
    </div>
  );
}

export function RadarSkeleton() {
  return (
    <div role="status" aria-label="جاري تحميل الرادار" className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <div className="glass-panel-spatial flex items-center justify-center rounded-3xl p-10 lg:col-span-8">
        <SkeletonBlock className="aspect-square w-full max-w-[440px] rounded-full" />
      </div>
      <div className="space-y-4 lg:col-span-4">
        <div className="glass-panel space-y-3 rounded-3xl p-5">
          <SkeletonBlock className="h-4 w-32" />
          <SkeletonBlock className="h-6 w-28" />
          <SkeletonBlock className="h-24 w-full rounded-2xl" />
          <div className="flex gap-2">
            <SkeletonBlock className="h-9 flex-1 rounded-xl" />
            <SkeletonBlock className="h-9 flex-1 rounded-xl" />
          </div>
        </div>
        <div className="glass-panel space-y-2.5 rounded-3xl p-5">
          <SkeletonBlock className="h-4 w-36" />
          <SkeletonBlock className="h-12 w-full rounded-2xl" />
          <SkeletonBlock className="h-12 w-full rounded-2xl" />
          <SkeletonBlock className="h-12 w-full rounded-2xl" />
        </div>
      </div>
    </div>
  );
}
