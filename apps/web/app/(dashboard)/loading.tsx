export default function DashboardLoading() {
  return (
    <main data-spatial-page className="min-h-screen px-4 py-6 sm:px-6 xl:px-8">
      <div className="mx-auto flex max-w-[1440px] flex-col gap-4">
        <div data-spatial-surface="content" className="rounded-[20px] border p-5">
          <div className="h-5 w-44 animate-shimmer rounded" />
          <div className="mt-3 h-3 w-72 max-w-full animate-shimmer rounded" />
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          {[0, 1, 2].map((item) => (
            <div key={item} data-spatial-surface="content" className="rounded-[18px] border p-4">
              <div className="h-3 w-20 animate-shimmer rounded" />
              <div className="mt-4 h-7 w-16 animate-shimmer rounded" />
            </div>
          ))}
        </div>
        <div data-spatial-surface="content" className="rounded-[20px] border p-5">
          <div className="h-4 w-36 animate-shimmer rounded" />
          <div className="mt-4 grid gap-3">
            {[0, 1, 2, 3].map((item) => (
              <div key={item} className="h-12 animate-shimmer rounded-lg" />
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}
