import { NextResponse } from "next/server";

import { listPlaybookCompanyIds, loadBrandPlaybook } from "@/lib/brandPlaybook";
import { requireWorkerProxyAuthForLocalFallback } from "@/lib/workerProxyAccess";

/** Lists exclusive batch lanes: the two hand-configured clients plus every
 * playbook company, so newly onboarded companies appear in the Create UI
 * with zero code. */
export async function GET(request: Request) {
  const denied = requireWorkerProxyAuthForLocalFallback(request);
  if (denied) return denied;

  const legacy = ["dapital", "cluely"];
  const clients: Array<{ id: string; name: string }> = [];
  const seen = new Set<string>();
  for (const id of [...legacy, ...listPlaybookCompanyIds()]) {
    if (seen.has(id)) continue;
    seen.add(id);
    let name = id.charAt(0).toUpperCase() + id.slice(1);
    try {
      name = loadBrandPlaybook(id)?.displayName ?? name;
    } catch {
      // Malformed playbook: keep the fallback name, do not break the list.
    }
    clients.push({ id, name });
  }
  return NextResponse.json({ ok: true, clients });
}
