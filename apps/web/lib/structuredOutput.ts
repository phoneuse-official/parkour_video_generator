/**
 * Parse the exact JSON document returned by a structured-output provider.
 *
 * OpenAI's native Responses API returns plain JSON text when `text.format`
 * uses a strict JSON schema. Some OpenAI-compatible gateways preserve the
 * JSON value but wrap it in a single Markdown `json` fence. Accept only that
 * narrow compatibility form; prose before/after the document stays rejected.
 */
export function parseStructuredJsonText<T>(raw: string): T {
  const text = raw.trim();
  try {
    return JSON.parse(text) as T;
  } catch (directError) {
    const fenced = /^```json[\t ]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
    if (!fenced) {
      throw directError;
    }
    return JSON.parse(fenced[1].trim()) as T;
  }
}
