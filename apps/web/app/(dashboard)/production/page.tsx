import { Gauge } from "lucide-react";
import { ProductionDashboard } from "@/components/production/production-dashboard";

export default function ProductionPage() {
  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto flex max-w-7xl flex-col gap-6">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Gauge className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold">Production</h1>
            <p className="text-sm text-muted-foreground">
              Daily100 controls, worker status, and batch throughput live here.
            </p>
          </div>
        </div>

        <ProductionDashboard />
      </div>
    </main>
  );
}
