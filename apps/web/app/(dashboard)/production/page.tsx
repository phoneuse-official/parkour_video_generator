import { ProductionDashboard } from "@/components/production/production-dashboard";
import { ProductionHeading } from "./production-heading";

export default function ProductionPage() {
  return (
    <main data-spatial-page className="min-h-screen p-4 text-[#F3F5F7] [.light_&]:text-[#202630] sm:p-6">
      <div className="mx-auto flex min-w-0 max-w-7xl flex-col gap-5 sm:gap-6">
        <ProductionHeading />

        <ProductionDashboard />
      </div>
    </main>
  );
}
