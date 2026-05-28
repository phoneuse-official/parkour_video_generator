const OPENAI_API_BASE = "https://api.openai.com/v1";
const DEFAULT_STRUCTURED_MODEL =
  process.env.OPENAI_STRUCTURED_MODEL ?? "gpt-4.1-mini";
const DEFAULT_TEXT_MODEL =
  process.env.OPENAI_SCRIPT_MODEL ??
  process.env.OPENAI_STRUCTURED_MODEL ??
  "gpt-4.1";
const DEFAULT_IMAGE_MODEL =
  process.env.OPENAI_IMAGE_GENERATION_MODEL ?? "gpt-image-1-mini";

type InputTextPart = {
  type: "input_text";
  text: string;
};

type InputImagePart = {
  type: "input_image";
  image_url: string;
};

type InputPart = InputTextPart | InputImagePart;

type ResponseOutput = {
  output?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      text?: string;
    }>;
  }>;
};

type StructuredOutputOptions = {
  prompt: string;
  schemaName: string;
  schema: Record<string, unknown>;
  imageInputs?: Array<{
    label: string;
    dataUrl: string;
  }>;
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
};

type TextOutputOptions = {
  prompt: string;
  system?: string;
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
};

type VisionFrameInput = {
  frameId: string;
  timestampSec: number;
  dataUrl: string;
};

type VisionStructuredOutputOptions = Omit<StructuredOutputOptions, "imageInputs"> & {
  frames: VisionFrameInput[];
};

type ImageGenerationResponse = {
  data?: Array<{
    b64_json?: string;
  }>;
};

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
): Promise<Response> {
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, init);
      if (!response.ok && isRetryableStatus(response.status) && attempt < attempts) {
        await response.text().catch(() => "");
        await sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (attempt >= attempts) {
        break;
      }
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function getOpenAIApiKey(): string {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("Missing OPENAI_API_KEY in environment.");
  }

  return apiKey;
}

function extractOutputText(payload: ResponseOutput): string {
  const texts =
    payload.output
      ?.flatMap((item) => item.content ?? [])
      .filter(
        (part) => part.type === "output_text" && typeof part.text === "string",
      )
      .map((part) => part.text ?? "") ?? [];

  return texts.join("").trim();
}

export async function openaiStructuredOutput<T>({
  prompt,
  schemaName,
  schema,
  imageInputs = [],
  model = DEFAULT_STRUCTURED_MODEL,
  maxOutputTokens = 1600,
  temperature = 0.2,
}: StructuredOutputOptions): Promise<T> {
  const content: InputPart[] = [{ type: "input_text", text: prompt }];
  for (const image of imageInputs) {
    content.push({ type: "input_text", text: image.label });
    content.push({ type: "input_image", image_url: image.dataUrl });
  }

  const response = await fetchWithRetry(`${OPENAI_API_BASE}/responses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getOpenAIApiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      input: [
        {
          role: "user",
          content,
        },
      ],
      max_output_tokens: maxOutputTokens,
      temperature,
      text: {
        format: {
          type: "json_schema",
          name: schemaName,
          strict: true,
          schema,
        },
      },
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`OpenAI Responses API failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as ResponseOutput;
  const text = extractOutputText(payload);
  if (!text) {
    throw new Error("OpenAI Responses API returned no structured text output.");
  }

  return JSON.parse(text) as T;
}

export async function openaiText({
  prompt,
  system,
  model = DEFAULT_TEXT_MODEL,
  maxOutputTokens = 3000,
  temperature = 0.7,
}: TextOutputOptions): Promise<string> {
  const input = system
    ? [
        { role: "system", content: [{ type: "input_text", text: system }] },
        { role: "user", content: [{ type: "input_text", text: prompt }] },
      ]
    : [
        {
          role: "user",
          content: [{ type: "input_text", text: prompt }],
        },
      ];

  const response = await fetchWithRetry(`${OPENAI_API_BASE}/responses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getOpenAIApiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      input,
      max_output_tokens: maxOutputTokens,
      temperature,
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`OpenAI Responses API failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as ResponseOutput;
  const text = extractOutputText(payload);
  if (!text) {
    throw new Error("OpenAI Responses API returned no text output.");
  }

  return text;
}

export async function openaiVisionStructuredOutput<T>({
  frames,
  prompt,
  ...options
}: VisionStructuredOutputOptions): Promise<T> {
  return openaiStructuredOutput<T>({
    ...options,
    prompt,
    imageInputs: frames.map((frame, index) => ({
      label:
        `Frame ${index + 1}\n` +
        `frameId: ${frame.frameId}\n` +
        `timestampSec: ${frame.timestampSec}`,
      dataUrl: frame.dataUrl,
    })),
  });
}

export async function generateImageWithOpenAI(prompt: string): Promise<Buffer> {
  const response = await fetchWithRetry(`${OPENAI_API_BASE}/images/generations`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getOpenAIApiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: DEFAULT_IMAGE_MODEL,
      prompt,
      size: "1024x1024",
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`OpenAI image generation failed (${response.status}): ${body}`);
  }

  const payload = (await response.json()) as ImageGenerationResponse;
  const b64 = payload.data?.[0]?.b64_json;
  if (!b64) {
    throw new Error("OpenAI image generation returned no image payload.");
  }

  return Buffer.from(b64, "base64");
}
