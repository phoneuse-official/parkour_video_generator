import type { CompanyId } from "@/config/brand";

export type ProductionQueueSnapshot = {
  companyId: CompanyId;
  source: number;
  script: number;
  prepare: number;
  render: number;
  upload: number;
};

export function emptyProductionQueue(companyId: CompanyId): ProductionQueueSnapshot {
  return { companyId, source: 0, script: 0, prepare: 0, render: 0, upload: 0 };
}
