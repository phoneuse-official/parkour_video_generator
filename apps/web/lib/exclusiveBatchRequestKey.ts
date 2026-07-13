const EXCLUSIVE_BATCH_REQUEST_KEY = /^[a-zA-Z0-9._:-]{8,120}$/;

/** Paid batch creation must always be replay-safe. A missing or malformed
 * key is rejected instead of silently becoming a fresh, non-idempotent run. */
export function requireExclusiveBatchRequestKey(value: string | null | undefined): string {
  const requestKey = value?.trim() ?? "";
  if (!EXCLUSIVE_BATCH_REQUEST_KEY.test(requestKey)) {
    throw new Error(
      "Idempotency-Key is required and must be 8-120 ASCII letters, digits, periods, underscores, colons, or hyphens.",
    );
  }
  return requestKey;
}
