import { parseStructuredJsonText } from "@/lib/structuredOutput";
import { claimOpenAIUsageBudget } from "@/lib/_node/openaiClient";

const OFFICIAL_ANTHROPIC_API_BASE = "https://api.anthropic.com/v1";
const DEFAULT_ANTHROPIC_MODEL =
  process.env.ANTHROPIC_SCRIPT_MODEL ?? "claude-sonnet-4-5";

type EnvLike = Record<string, string | undefined>;

type AnthropicTextBlock = {
  type: "text";
  text: string;
};

type AnthropicMessagesResponse = {
  content?: AnthropicTextBlock[];
  stop_reason?: string | null;
};

type AnthropicMessageResult = {
  text: string;
  stopReason: string | null;
};

type ClaudeClientDeps = {
  apiKey?: string;
  messagesUrl?: string;
  fetch?: typeof fetch;
  claimUsage?: typeof claimOpenAIUsageBudget;
};

export type ClaudeThinkingConfig = {
  type: "disabled";
};

type ClaudeTextOptions = {
  prompt: string;
  system?: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  requestAttempts?: number;
  thinking?: ClaudeThinkingConfig;
  outputSchema?: Record<string, unknown>;
  deps?: ClaudeClientDeps;
};

type ClaudeStructuredOutputOptions = Omit<ClaudeTextOptions, "outputSchema"> & {
  schemaName: string;
  schema: Record<string, unknown>;
};

const ANTHROPIC_SUPPORTED_STRING_FORMATS = new Set([
  "date-time",
  "time",
  "date",
  "duration",
  "email",
  "hostname",
  "uri",
  "ipv4",
  "ipv6",
  "uuid",
]);

const ANTHROPIC_REMOVED_VALIDATION_CONSTRAINTS = new Set([
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
]);

const ANTHROPIC_UNSUPPORTED_STRUCTURAL_KEYWORDS = new Set([
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "patternProperties",
  "propertyNames",
  "dependentRequired",
  "dependentSchemas",
  "dependencies",
  "prefixItems",
  "unevaluatedItems",
  "unevaluatedProperties",
  "contains",
  "minContains",
  "maxContains",
]);

const ANTHROPIC_TRANSPORT_SCHEMA_KEYWORDS = new Set([
  "$ref",
  "$defs",
  "definitions",
  "type",
  "properties",
  "items",
  "required",
  "additionalProperties",
  "enum",
  "const",
  "default",
  "anyOf",
  "allOf",
  "description",
  "title",
  "format",
  "minItems",
]);

const ANTHROPIC_SUPPORTED_TYPES = new Set([
  "object",
  "array",
  "string",
  "integer",
  "number",
  "boolean",
  "null",
]);

function schemaConstraintValue(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

function transportConstraintNotes(schema: Record<string, unknown>): string[] {
  const notes: string[] = [];
  const minItems = schema.minItems;
  const maxItems = schema.maxItems;
  if (typeof minItems === "number" && typeof maxItems === "number" && minItems === maxItems) {
    notes.push(`The array must contain exactly ${minItems} items; the caller validates this after the response.`);
  } else {
    if (typeof minItems === "number" && minItems !== 0 && minItems !== 1) {
      notes.push(`The array must contain at least ${minItems} items; the caller validates this after the response.`);
    }
    if (typeof maxItems === "number") {
      notes.push(`The array must contain at most ${maxItems} items; the caller validates this after the response.`);
    }
  }
  for (const key of [
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    "minLength",
    "maxLength",
    "uniqueItems",
    "minProperties",
    "maxProperties",
  ]) {
    if (key in schema) {
      notes.push(`Original ${key} constraint ${schemaConstraintValue(schema[key])} is validated by the caller after the response.`);
    }
  }
  if ("pattern" in schema) {
    notes.push("The original regex pattern must be validated by the caller after the response.");
  }
  if ("format" in schema && !ANTHROPIC_SUPPORTED_STRING_FORMATS.has(String(schema.format))) {
    notes.push(`Original string format ${schemaConstraintValue(schema.format)} is validated by the caller after the response.`);
  }
  return notes;
}

function cloneSchemaData(
  value: unknown,
  path: string,
  visiting: WeakSet<object>,
): unknown {
  if (Array.isArray(value)) {
    if (visiting.has(value)) {
      throw new TypeError(`Anthropic structured-output schema cannot be recursive at ${path}.`);
    }
    visiting.add(value);
    try {
      return value.map((item, index) => cloneSchemaData(item, `${path}[${index}]`, visiting));
    } finally {
      visiting.delete(value);
    }
  }
  if (!value || typeof value !== "object") return value;
  if (visiting.has(value)) {
    throw new TypeError(`Anthropic structured-output schema cannot be recursive at ${path}.`);
  }
  visiting.add(value);
  try {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, child]) => [
      key,
      cloneSchemaData(child, `${path}.${key}`, visiting),
    ]));
  } finally {
    visiting.delete(value);
  }
}

function schemaRecord(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`Anthropic structured-output schema node must be an object at ${path}.`);
  }
  return value as Record<string, unknown>;
}

function projectAnthropicTransportNode(
  source: Record<string, unknown>,
  path: string,
  visiting: WeakSet<object>,
): Record<string, unknown> {
  if (visiting.has(source)) {
    throw new TypeError(`Anthropic structured-output schema cannot contain object cycles at ${path}.`);
  }
  visiting.add(source);
  try {
    const projected: Record<string, unknown> = {};
    const notes = transportConstraintNotes(source);
    const projectSchemaMap = (value: unknown, mapPath: string): Record<string, unknown> => {
      const map = schemaRecord(value, mapPath);
      return Object.fromEntries(Object.entries(map).map(([name, child]) => [
        name,
        projectAnthropicTransportNode(schemaRecord(child, `${mapPath}.${name}`), `${mapPath}.${name}`, visiting),
      ]));
    };
    const projectSchemaArray = (value: unknown, arrayPath: string): Record<string, unknown>[] => {
      if (!Array.isArray(value)) {
        throw new TypeError(`Anthropic structured-output schema requires an array at ${arrayPath}.`);
      }
      return value.map((child, index) => projectAnthropicTransportNode(
        schemaRecord(child, `${arrayPath}[${index}]`),
        `${arrayPath}[${index}]`,
        visiting,
      ));
    };

    for (const [key, child] of Object.entries(source)) {
      if (ANTHROPIC_REMOVED_VALIDATION_CONSTRAINTS.has(key)) continue;
      if (ANTHROPIC_UNSUPPORTED_STRUCTURAL_KEYWORDS.has(key)) {
        throw new TypeError(
          `Anthropic structured-output schema contains unsupported ${key} at ${path}.`,
        );
      }
      if (key === "pattern") {
        if (typeof child !== "string") {
          throw new TypeError(`Anthropic structured-output schema pattern must be a string at ${path}.`);
        }
        continue;
      }
      if (key === "minItems") {
        if (child === 0 || child === 1) projected.minItems = child;
        else if (typeof child !== "number") {
          throw new TypeError(`Anthropic structured-output schema minItems must be numeric at ${path}.`);
        }
        continue;
      }
      if (key === "format") {
        if (ANTHROPIC_SUPPORTED_STRING_FORMATS.has(String(child))) projected.format = child;
        else if (typeof child !== "string") {
          throw new TypeError(`Anthropic structured-output schema format must be a string at ${path}.`);
        }
        continue;
      }
      if (key === "properties" || key === "$defs" || key === "definitions") {
        projected[key] = projectSchemaMap(child, `${path}.${key}`);
        continue;
      }
      if (key === "items") {
        projected.items = projectAnthropicTransportNode(
          schemaRecord(child, `${path}.items`),
          `${path}.items`,
          visiting,
        );
        continue;
      }
      if (key === "anyOf" || key === "allOf") {
        projected[key] = projectSchemaArray(child, `${path}.${key}`);
        continue;
      }
      if (key === "additionalProperties") continue;
      if (!ANTHROPIC_TRANSPORT_SCHEMA_KEYWORDS.has(key)) {
        throw new TypeError(
          `Anthropic structured-output schema contains unsupported or unknown ${key} at ${path}.`,
        );
      }
      projected[key] = cloneSchemaData(child, `${path}.${key}`, visiting);
    }

    const types = Array.isArray(source.type) ? source.type : [source.type];
    const hasObjectType = types.includes("object");
    if (hasObjectType) {
      if (!("properties" in projected)) projected.properties = {};
      projected.additionalProperties = false;
    }
    if (!("type" in projected) && !("anyOf" in projected) && !("allOf" in projected) && !("$ref" in projected)) {
      throw new TypeError(
        `Anthropic structured-output schema requires type, anyOf, allOf, or $ref at ${path}.`,
      );
    }
    if (notes.length > 0) {
      const existing = typeof source.description === "string" ? source.description.trim() : "";
      projected.description = [existing, ...notes].filter(Boolean).join(" ");
    }
    return projected;
  } finally {
    visiting.delete(source);
  }
}

function decodeLocalRefToken(token: string, path: string): string {
  if (/~(?![01])/u.test(token)) {
    throw new TypeError(`Anthropic structured-output schema has an invalid local $ref at ${path}.`);
  }
  return token.replace(/~1/gu, "/").replace(/~0/gu, "~");
}

function resolveLocalSchemaRef(
  root: Record<string, unknown>,
  ref: string,
  path: string,
): Record<string, unknown> {
  if (ref !== "#" && !ref.startsWith("#/")) {
    throw new TypeError(
      `Anthropic structured-output transport schema cannot use external $ref at ${path}.`,
    );
  }
  let target: unknown = root;
  if (ref !== "#") {
    for (const rawToken of ref.slice(2).split("/")) {
      const token = decodeLocalRefToken(rawToken, path);
      if (!target || typeof target !== "object" ||
        !Object.prototype.hasOwnProperty.call(target, token)) {
        throw new TypeError(
          `Anthropic structured-output transport schema has an unresolved local $ref at ${path}.`,
        );
      }
      target = (target as Record<string, unknown>)[token];
    }
  }
  return schemaRecord(target, `${path} -> ${ref}`);
}

function schemaChildren(
  node: Record<string, unknown>,
  path: string,
): Array<{ node: Record<string, unknown>; path: string }> {
  const children: Array<{ node: Record<string, unknown>; path: string }> = [];
  for (const key of ["properties", "$defs", "definitions"] as const) {
    const map = node[key];
    if (!map || typeof map !== "object" || Array.isArray(map)) continue;
    for (const [name, child] of Object.entries(map)) {
      children.push({ node: schemaRecord(child, `${path}.${key}.${name}`), path: `${path}.${key}.${name}` });
    }
  }
  if (node.items !== undefined) {
    children.push({ node: schemaRecord(node.items, `${path}.items`), path: `${path}.items` });
  }
  for (const key of ["anyOf", "allOf"] as const) {
    const variants = node[key];
    if (!Array.isArray(variants)) continue;
    variants.forEach((child, index) => children.push({
      node: schemaRecord(child, `${path}.${key}[${index}]`),
      path: `${path}.${key}[${index}]`,
    }));
  }
  return children;
}

function assertNoRecursiveLocalRefs(root: Record<string, unknown>): void {
  const expanding = new WeakSet<object>();
  const walk = (node: Record<string, unknown>, path: string): void => {
    if (expanding.has(node)) {
      throw new TypeError(`Anthropic structured-output transport schema cannot be recursive at ${path}.`);
    }
    expanding.add(node);
    try {
      if ("$ref" in node) {
        if (typeof node.$ref !== "string") {
          throw new TypeError(`Anthropic structured-output transport schema $ref must be a string at ${path}.`);
        }
        walk(resolveLocalSchemaRef(root, node.$ref, path), `${path} -> ${node.$ref}`);
      }
      for (const child of schemaChildren(node, path)) walk(child.node, child.path);
    } finally {
      expanding.delete(node);
    }
  };
  walk(root, "$");
}

/** Anthropic accepts only a documented subset of JSON Schema. Mirror the
 * official SDK approach by sending a position-aware compatible projection and
 * describing removed validation-only constraints. Callers remain responsible
 * for enforcing their original schema after parsing the response. */
export function anthropicStructuredOutputTransportSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const projected = projectAnthropicTransportNode(schemaRecord(schema, "$"), "$", new WeakSet());
  assertAnthropicStructuredOutputTransportSchema(projected);
  return projected;
}

/** Defense in depth for direct/gateway calls: reject an incompatible wire
 * schema before the response budget is claimed or fetch is invoked. */
export function assertAnthropicStructuredOutputTransportSchema(
  schema: Record<string, unknown>,
): void {
  const visiting = new WeakSet<object>();
  const visit = (node: Record<string, unknown>, path: string): void => {
    if (visiting.has(node)) {
      throw new TypeError(`Anthropic structured-output transport schema cannot contain object cycles at ${path}.`);
    }
    visiting.add(node);
    try {
      for (const keyword of ANTHROPIC_REMOVED_VALIDATION_CONSTRAINTS) {
        if (keyword in node) {
          throw new TypeError(
            `Anthropic structured-output transport schema contains unsupported ${keyword} at ${path}.`,
          );
        }
      }
      for (const keyword of ANTHROPIC_UNSUPPORTED_STRUCTURAL_KEYWORDS) {
        if (keyword in node) {
          throw new TypeError(
            `Anthropic structured-output transport schema contains unsupported ${keyword} at ${path}.`,
          );
        }
      }
      if ("pattern" in node) {
        throw new TypeError(
          `Anthropic structured-output transport schema must omit validation-only pattern at ${path}.`,
        );
      }
      for (const keyword of Object.keys(node)) {
        if (!ANTHROPIC_TRANSPORT_SCHEMA_KEYWORDS.has(keyword)) {
          throw new TypeError(
            `Anthropic structured-output transport schema contains unsupported or unknown ${keyword} at ${path}.`,
          );
        }
      }
      if ("minItems" in node && node.minItems !== 0 && node.minItems !== 1) {
        throw new TypeError(
          `Anthropic structured-output transport schema supports minItems only as 0 or 1 at ${path}.`,
        );
      }
      if ("format" in node && !ANTHROPIC_SUPPORTED_STRING_FORMATS.has(String(node.format))) {
        throw new TypeError(
          `Anthropic structured-output transport schema contains unsupported format at ${path}.`,
        );
      }
      const types = Array.isArray(node.type) ? node.type : [node.type];
      if (types.length === 0 || types.some((type) =>
        type !== undefined && (typeof type !== "string" || !ANTHROPIC_SUPPORTED_TYPES.has(type)))) {
        throw new TypeError(`Anthropic structured-output transport schema has an invalid type at ${path}.`);
      }
      const hasObjectType = types.includes("object");
      if (hasObjectType && node.additionalProperties !== false) {
        throw new TypeError(
          `Anthropic structured-output transport schema requires additionalProperties false at ${path}.`,
        );
      }
      if (hasObjectType && (!node.properties ||
        typeof node.properties !== "object" || Array.isArray(node.properties))) {
        throw new TypeError(
          `Anthropic structured-output transport schema requires an object properties map at ${path}.`,
        );
      }
      if (!("type" in node) && !("anyOf" in node) && !("allOf" in node) && !("$ref" in node)) {
        throw new TypeError(
          `Anthropic structured-output transport schema requires type, anyOf, allOf, or $ref at ${path}.`,
        );
      }
      if (Array.isArray(node.enum) && node.enum.some((entry) =>
        entry !== null && typeof entry === "object")) {
        throw new TypeError(
          `Anthropic structured-output transport schema cannot use complex enum values at ${path}.`,
        );
      }
      if (node.required !== undefined && (!Array.isArray(node.required) ||
        !node.required.every((name) => typeof name === "string"))) {
        throw new TypeError(`Anthropic structured-output transport schema has invalid required at ${path}.`);
      }
      if (hasObjectType && Array.isArray(node.required)) {
        const properties = node.properties as Record<string, unknown>;
        const missing = node.required.find((name) => !Object.prototype.hasOwnProperty.call(properties, name));
        if (missing) {
          throw new TypeError(
            `Anthropic structured-output transport schema required property ${missing} is undefined at ${path}.`,
          );
        }
      }
      if (node.$ref !== undefined && typeof node.$ref !== "string") {
        throw new TypeError(`Anthropic structured-output transport schema $ref must be a string at ${path}.`);
      }
      const allOfChildren = Array.isArray(node.allOf) ? node.allOf : [];
      const seenForRefSearch = new WeakSet<object>();
      const containsRef = (value: unknown): boolean => {
        if (!value || typeof value !== "object") return false;
        if (seenForRefSearch.has(value)) return false;
        seenForRefSearch.add(value);
        if (Array.isArray(value)) return value.some(containsRef);
        const record = value as Record<string, unknown>;
        return "$ref" in record || schemaChildren(record, path).some((child) => containsRef(child.node));
      };
      if (allOfChildren.some(containsRef)) {
        throw new TypeError(
          `Anthropic structured-output transport schema cannot combine allOf with $ref at ${path}.`,
        );
      }
      for (const child of schemaChildren(node, path)) {
        visit(child.node, child.path);
      }
    } finally {
      visiting.delete(node);
    }
  };
  visit(schemaRecord(schema, "$"), "$");
  assertNoRecursiveLocalRefs(schema);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  attempts = 4,
  fetchImpl: typeof fetch = fetch,
  beforeAttempt?: () => Promise<void>,
): Promise<Response> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    // Reserve the shared response budget immediately before every outbound
    // attempt. Retried HTTP requests are separately billable and must never
    // be hidden behind a single counter claim.
    await beforeAttempt?.();
    try {
      const response = await fetchImpl(url, init);
      if (!response.ok && isRetryableStatus(response.status) && attempt < attempts) {
        await response.text().catch(() => "");
        await sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (error instanceof Error && error.name === "AbortError") {
        throw error;
      }
      if (attempt >= attempts) {
        break;
      }
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function getAnthropicApiKey(): string {
  const apiKey = process.env.ANTHROPIC_API_KEY ?? process.env.VECTORENGINE_API_KEY;
  if (!apiKey) {
    throw new Error("Missing ANTHROPIC_API_KEY or VECTORENGINE_API_KEY in environment.");
  }

  return apiKey;
}

export function resolveAnthropicMessagesUrl(env: EnvLike = process.env): string {
  const configured = env.ANTHROPIC_BASE_URL?.trim();
  const base = (configured || OFFICIAL_ANTHROPIC_API_BASE).replace(/\/+$/, "");
  return base.endsWith("/messages") ? base : `${base}/messages`;
}

async function claudeMessage({
  prompt,
  system,
  model = DEFAULT_ANTHROPIC_MODEL,
  maxTokens = 3000,
  temperature = 0.8,
  timeoutMs,
  requestAttempts = 4,
  thinking,
  outputSchema,
  deps,
}: ClaudeTextOptions): Promise<AnthropicMessageResult> {
  if (outputSchema) {
    assertAnthropicStructuredOutputTransportSchema(outputSchema);
  }
  const apiKey = deps?.apiKey ?? getAnthropicApiKey();
  // Exact Sonnet 5 rejects the non-default temperature used by older models.
  // Callers opt out of its default adaptive thinking only when their workload
  // needs the whole max_tokens budget for a bounded final response.
  const exactSonnet5 = model === "claude-sonnet-5";
  const controller = timeoutMs && timeoutMs > 0 ? new AbortController() : null;
  let timeout: ReturnType<typeof setTimeout> | null = null;
  const deadline = controller && timeoutMs
    ? new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          // Some gateway response bodies have ignored AbortSignal after
          // fetch() resolved with headers. Reject the caller independently so
          // a paid request has a real wall-clock boundary even when the
          // transport fails to close its socket promptly.
          reject(new DOMException("Anthropic request deadline exceeded", "AbortError"));
        }, timeoutMs);
      })
    : null;
  try {
    const request = (async (): Promise<AnthropicMessageResult> => {
      const response = await fetchWithRetry(deps?.messagesUrl ?? resolveAnthropicMessagesUrl(), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        signal: controller?.signal,
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          ...(thinking ? { thinking } : {}),
          ...(!exactSonnet5 ? { temperature } : {}),
          system,
          messages: [
            {
              role: "user",
              content: prompt,
            },
          ],
          ...(outputSchema ? {
            output_config: {
              format: {
                type: "json_schema",
                schema: outputSchema,
              },
            },
          } : {}),
        }),
      }, Math.max(1, Math.floor(requestAttempts)), deps?.fetch ?? fetch, () =>
        (deps?.claimUsage ?? claimOpenAIUsageBudget)("responses", model));

      if (!response.ok) {
        const body = await response.text();
        throw new Error(`Anthropic Messages API failed (${response.status}): ${body}`);
      }

      // Keep the deadline armed until the entire body has been consumed. A
      // gateway can send headers and then stall; clearing at fetch() resolution
      // would leave a paid transient unit hung without an execution deadline.
      const payload = (await response.json()) as AnthropicMessagesResponse;
      const text =
        payload.content
          ?.filter((part): part is AnthropicTextBlock => part.type === "text")
          .map((part) => part.text)
          .join("")
          .trim() ?? "";

      return {
        text,
        stopReason: typeof payload.stop_reason === "string" ? payload.stop_reason : null,
      };
    })();
    return deadline ? await Promise.race([request, deadline]) : await request;
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

export async function claudeText(options: ClaudeTextOptions): Promise<string> {
  const result = await claudeMessage(options);
  if (!result.text) {
    throw new Error("Anthropic Messages API returned no text output.");
  }
  return result.text;
}

export function parseClaudeStructuredOutput<T>(text: string, schemaName: string): T {
  try {
    const value = parseStructuredJsonText<unknown>(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("root must be an object");
    }
    return value as T;
  } catch (error) {
    const trimmed = text.trim();
    const reason = error instanceof Error && error.message === "root must be an object"
      ? "JSON root must be an object"
      : trimmed.startsWith("```")
        ? "invalid or non-exact fenced JSON"
        : trimmed.startsWith("{")
          ? "malformed JSON object"
          : trimmed.startsWith("[")
            ? "JSON root must be an object"
            : "non-JSON text";
    throw new SyntaxError(
      `Anthropic structured output for ${schemaName} was not valid JSON: ${reason}`,
    );
  }
}

export function assertClaudeStructuredStopReason(
  stopReason: string | null,
  schemaName: string,
): void {
  if (stopReason === "refusal") {
    throw new Error(`Anthropic structured output for ${schemaName} stopped with refusal.`);
  }
  if (stopReason === "max_tokens") {
    throw new Error(`Anthropic structured output for ${schemaName} reached max_tokens.`);
  }
  if (stopReason && stopReason !== "end_turn" && stopReason !== "stop_sequence") {
    throw new Error(
      `Anthropic structured output for ${schemaName} stopped with unsupported reason ${stopReason}.`,
    );
  }
}

export async function claudeStructuredOutput<T>({
  schemaName,
  schema,
  system,
  ...options
}: ClaudeStructuredOutputOptions): Promise<T> {
  const transportSchema = anthropicStructuredOutputTransportSchema(schema);
  let result: AnthropicMessageResult;
  try {
    result = await claudeMessage({
      ...options,
      system: [
        system,
        "Return only one JSON object matching the supplied JSON schema exactly. Put the schema properties directly on the root object; never wrap the result in a schema-name key. Do not add markdown or commentary.",
      ].filter(Boolean).join("\n"),
      outputSchema: transportSchema,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(
        `Anthropic Messages API timed out using ${options.model ?? DEFAULT_ANTHROPIC_MODEL} for ${schemaName}.`,
      );
    }
    throw error;
  }
  assertClaudeStructuredStopReason(result.stopReason, schemaName);
  if (!result.text) {
    throw new Error("Anthropic Messages API returned no text output.");
  }
  return parseClaudeStructuredOutput<T>(result.text, schemaName);
}
