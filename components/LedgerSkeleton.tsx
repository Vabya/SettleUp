export function LedgerSkeleton({ variant = 'workspace' }: { variant?: 'workspace' | 'room' | 'form' }) {
  if (variant === 'form') {
    return (
      <div className="max-w-4xl mx-auto px-4 py-8 grid grid-cols-1 lg:grid-cols-12 gap-6 animate-pulse">
        <div className="lg:col-span-6 h-72 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
        <div className="lg:col-span-6 h-72 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
      </div>
    );
  }

  if (variant === 'room') {
    return (
      <div className="min-h-screen bg-[#141413] animate-pulse">
        <div className="h-14 border-b border-[#2E2C27] bg-[#1C1B19]" />
        <div className="max-w-5xl mx-auto px-4 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 space-y-3">
            <div className="h-12 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
            <div className="h-20 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
            <div className="h-20 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
            <div className="h-20 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
          </div>
          <div className="hidden lg:block lg:col-span-5 h-64 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#141413] animate-pulse">
      <div className="h-14 border-b border-[#2E2C27] bg-[#1C1B19]" />
      <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 space-y-4">
          <div className="h-24 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
          <div className="h-64 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
        </div>
        <div className="lg:col-span-4 space-y-4">
          <div className="h-36 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
          <div className="h-72 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
        </div>
        <div className="lg:col-span-4 space-y-4">
          <div className="h-44 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
          <div className="h-64 rounded-lg bg-[#1C1B19] border border-[#2E2C27]" />
        </div>
      </div>
    </div>
  );
}
