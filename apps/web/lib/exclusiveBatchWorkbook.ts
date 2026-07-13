import { readFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import {
  isExclusiveVisualContract,
  type ExclusiveVisualContract,
} from "@/lib/exclusiveVisualContract";
import {
  isExclusiveScriptGenerationProvenance,
  type ExclusiveScriptGenerationProvenance,
} from "@/lib/exclusiveScriptProvenance";

export type ExclusiveScriptRow = {
  number: number;
  angle: string;
  script: string;
  /** Optional exact output id used by a server-reserved selection manifest. */
  variantId?: string;
  /** Server-revalidated source/asset plan created before paid media work. */
  qualityContract?: ExclusiveVisualContract;
  /** Exact writer/reviewer model route receipt, SHA-bound to `script`. */
  scriptProvenance?: ExclusiveScriptGenerationProvenance;
};

type ExclusiveScriptWorkbookDocument = Record<string, unknown> & {
  companyId?: string;
  scripts: unknown[];
};

/** Serialize the exact append shape used by both the paid generator and its
 * no-provider crash recovery. Keeping this byte construction shared lets the
 * transaction receipt pin an expected post-append SHA instead of accepting a
 * merely similar or partially appended workbook. */
export function serializeExclusiveScriptWorkbookAppend(params: {
  workbookBefore: string;
  companyId: string;
  rows: readonly ExclusiveScriptRow[];
}): string {
  const parsed = JSON.parse(params.workbookBefore) as unknown;
  if (!Array.isArray(parsed) && (!parsed || typeof parsed !== "object")) {
    throw new Error("Append target is not a JSON script workbook.");
  }
  const document: ExclusiveScriptWorkbookDocument = Array.isArray(parsed)
    ? { companyId: params.companyId, scripts: parsed }
    : parsed as ExclusiveScriptWorkbookDocument;
  if (!Array.isArray(document.scripts)) {
    throw new Error("Append target is not a JSON script workbook.");
  }
  return JSON.stringify({
    ...document,
    companyId: params.companyId,
    scripts: [...document.scripts, ...params.rows],
  }, null, 2);
}

export function slugifyExclusiveAngle(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 44)
    .replace(/-+$/, "");
  return slug || fallback;
}

export function exclusiveVariantId(number: number, angle: string): string {
  return `xlsx-${String(number).padStart(3, "0")}-${slugifyExclusiveAngle(angle, `script-${number}`)}`;
}

function safeVariantId(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,119}$/.test(value)
    ? value
    : undefined;
}

/** JSON workbook from generate-scripts.ts or a server-created selection manifest. */
export function readJsonExclusiveScripts(
  raw: string,
  options: { start: number; limit: number },
): ExclusiveScriptRow[] {
  const parsed = JSON.parse(raw) as { scripts?: ExclusiveScriptRow[] } | ExclusiveScriptRow[];
  const rows = Array.isArray(parsed) ? parsed : parsed.scripts ?? [];
  return rows
    .filter((row) => row && typeof row.script === "string" && row.script.trim())
    .map((row, index) => {
      const parsedNumber = Number(row.number);
      return {
        number: Number.isFinite(parsedNumber) ? Math.trunc(parsedNumber) : index + 1,
        angle: String(row.angle ?? ""),
        script: row.script.trim(),
        variantId: safeVariantId(row.variantId),
        ...(isExclusiveVisualContract(row.qualityContract)
          ? { qualityContract: row.qualityContract }
          : {}),
        ...(isExclusiveScriptGenerationProvenance(row.scriptProvenance, row.script.trim())
          ? { scriptProvenance: row.scriptProvenance }
          : {}),
      };
    })
    .filter((row) => row.number >= options.start)
    .slice(0, options.limit);
}

function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  let eocdOffset = -1;
  const scanStart = Math.max(0, buffer.length - 22 - 65535);
  for (let offset = buffer.length - 22; offset >= scanStart; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("Not a valid .xlsx file (zip end-of-central-directory not found).");
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  let cursor = buffer.readUInt32LE(eocdOffset + 16);
  const entries = new Map<string, Buffer>();
  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Corrupt .xlsx file (bad central directory entry).");
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    if (compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error("Zip64 .xlsx files are not supported by this reader.");
    }
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) entries.set(name, Buffer.from(data));
    else if (method === 8) entries.set(name, inflateRawSync(data));
    else throw new Error(`Unsupported zip compression method ${method} for ${name}.`);
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function concatTextRuns(xml: string): string {
  let text = "";
  for (const match of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) {
    text += decodeXmlEntities(match[1] ?? "");
  }
  return text;
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  return [...xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map((match) =>
    concatTextRuns(match[1] ?? ""));
}

function columnIndexFromCellRef(ref: string): number {
  let index = 0;
  for (const char of ref) {
    if (char < "A" || char > "Z") break;
    index = index * 26 + (char.charCodeAt(0) - 64);
  }
  return index - 1;
}

function parseSheetRows(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cellMatch of (rowMatch[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cellMatch[1] ?? "";
      const body = cellMatch[2] ?? "";
      const refMatch = attrs.match(/\br="([A-Z]+)\d*"/);
      if (!refMatch?.[1]) continue;
      const columnIndex = columnIndexFromCellRef(refMatch[1]);
      const cellType = attrs.match(/\bt="([^"]+)"/)?.[1] ?? "n";
      let value = "";
      if (cellType === "s") {
        const shared = body.match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1];
        value = shared === undefined ? "" : (sharedStrings[Number(shared.trim())] ?? "");
      } else if (cellType === "inlineStr") {
        value = concatTextRuns(body);
      } else {
        const raw = body.match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1];
        value = raw === undefined ? "" : decodeXmlEntities(raw);
      }
      if (columnIndex >= 0) cells[columnIndex] = value;
    }
    rows.push(cells);
  }
  return rows;
}

export function readXlsxExclusiveScripts(
  buffer: Buffer,
  options: { start: number; limit: number },
): ExclusiveScriptRow[] {
  const entries = readZipEntries(buffer);
  const sheetNames = [...entries.keys()]
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/(\d+)/)?.[1] ?? 0) - Number(b.match(/(\d+)/)?.[1] ?? 0));
  const sheetName = entries.has("xl/worksheets/sheet1.xml") ? "xl/worksheets/sheet1.xml" : sheetNames[0];
  const sheetXml = sheetName ? entries.get(sheetName) : undefined;
  if (!sheetXml) throw new Error("No worksheet found in the .xlsx file.");
  const sharedStrings = parseSharedStrings(entries.get("xl/sharedStrings.xml")?.toString("utf8") ?? null);
  const rows = parseSheetRows(sheetXml.toString("utf8"), sharedStrings);
  const scripts: ExclusiveScriptRow[] = [];
  let sheetRowIndex = 0;
  for (const row of rows.slice(1)) {
    sheetRowIndex += 1;
    const script = (row[5] ?? "").trim();
    if (!script) continue;
    const angle = (row[1] ?? "").trim();
    const parsedNumber = Number.parseInt((row[0] ?? "").trim(), 10);
    const number = Number.isFinite(parsedNumber) ? parsedNumber : sheetRowIndex;
    if (number < options.start) continue;
    scripts.push({ number, angle, script });
    if (scripts.length >= options.limit) break;
  }
  return scripts;
}

export async function readExclusiveScriptWorkbook(
  filePath: string,
  options: { start?: number; limit?: number } = {},
): Promise<ExclusiveScriptRow[]> {
  const start = Math.max(1, Math.trunc(options.start ?? 1));
  // This workbook is an append-only production inventory. A 10,000-row page
  // cap made the next ID repeat after roughly seven weeks at scale. Callers
  // that want a page pass an explicit limit; inventory/ID callers read all.
  const requestedLimit = options.limit ?? Number.MAX_SAFE_INTEGER;
  const limit = Math.max(1, Math.min(1_000_000, Math.trunc(requestedLimit)));
  const contents = await readFile(filePath);
  return filePath.toLowerCase().endsWith(".json")
    ? readJsonExclusiveScripts(contents.toString("utf8"), { start, limit })
    : readXlsxExclusiveScripts(contents, { start, limit });
}
