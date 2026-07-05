import { ProductionDashboard } from "@/components/production/production-dashboard";
import { ProductionHeading } from "./production-heading";

export default function ProductionPage() {
  return (
    <main className="min-h-screen p-6">
      <div className="mx-auto flex max-w-7xl flex-col gap-6">
        <ProductionHeading />

        <ProductionDashboard />
      </div>
    </main>
  );
}
