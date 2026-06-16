export type NeuralViralityReport = {
  id: string;
  generatedAt: string;
  ok: boolean;
  status: "completed" | "disabled" | "failed" | string;
  backend: "proxy" | "tribe_v2" | "disabled" | string;
  modelId: string;
  score: number | null;
  threshold: number;
  viralBand: "weak" | "watchable" | "strong" | "viral_ready" | "unknown" | string;
  viralCandidate: boolean | null;
  confidence: number;
  components: Record<string, number>;
  signals: Record<string, unknown>;
  timeline?: Array<{
    startSec: number;
    endSec: number;
    activation: number;
    peakActivation: number;
    novelty: number;
    notes: string[];
  }>;
  recommendations: string[];
  limitations: string[];
  reportPath?: string;
  tribeUnavailableReason?: string;
};
