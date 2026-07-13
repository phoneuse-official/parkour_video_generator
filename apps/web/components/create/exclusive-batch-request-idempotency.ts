export type ExclusiveBatchRequestSemantics = {
  clientId: string;
  count: number;
  renderConcurrency: number;
};

type PendingExclusiveBatchRequest = {
  fingerprint: string;
  requestKey: string;
};

type RequestKeyFactory = (clientId: string) => string;

function semanticsFingerprint(input: ExclusiveBatchRequestSemantics): string {
  return JSON.stringify([input.clientId, input.count, input.renderConcurrency]);
}

/** Keeps one ambiguous UI submission retryable without turning later,
 * semantically different submissions into the same server request. */
export class ExclusiveBatchRequestIdempotency {
  private pending: PendingExclusiveBatchRequest | null = null;

  constructor(
    private readonly createRequestKey: RequestKeyFactory = (clientId) =>
      `exclusive:${clientId}:${globalThis.crypto.randomUUID()}`,
  ) {}

  begin(input: ExclusiveBatchRequestSemantics): string {
    const fingerprint = semanticsFingerprint(input);
    if (this.pending?.fingerprint === fingerprint) {
      return this.pending.requestKey;
    }
    const requestKey = this.createRequestKey(input.clientId);
    this.pending = { fingerprint, requestKey };
    return requestKey;
  }

  markFailed(requestKey: string): void {
    if (this.pending?.requestKey !== requestKey) return;
    // The server may have committed the run even when the browser lost its
    // response. Keep this exact key so a retry resolves to that same run.
  }

  markSucceeded(requestKey: string): void {
    // A slow response for an older semantic request must not clear a newer
    // request that is already pending.
    if (this.pending?.requestKey === requestKey) {
      this.pending = null;
    }
  }
}
