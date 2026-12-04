import type { FlowFile } from "./flow-file";
import { editableFields, imageOperation } from "./image-operations";

function splitCsv(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let state: "plain" | "quoted" | "closed" = "plain";
  function pushField() { row.push(field); field = ""; state = "plain"; }
  function pushRow() { pushField(); rows.push(row); row = []; }
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (state === "quoted") {
      if (char !== '"') field += char;
      else if (source[i + 1] === '"') { field += '"'; i++; }
      else state = "closed";
    } else if (char === ",") pushField();
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && source[i + 1] === "\n") i++;
      pushRow();
    } else if (char === '"' && state === "plain" && !field) state = "quoted";
    else if (state === "closed" || char === '"') throw new Error(`CSV row ${rows.length + 1}: invalid quoting.`);
    else field += char;
  }
  if (state === "quoted") throw new Error(`CSV row ${rows.length + 1}: missing closing quote.`);
  if (row.length || field || state === "closed") pushRow();
  return rows;
}

const aliases: Record<string, string> = {
  "2": "ideogram-2", "3": "ideogram-3", "4": "ideogram-4",
  "2.0": "ideogram-2", "2a": "ideogram-2a", "3.0": "ideogram-3",
  "4.0": "ideogram-4", "4.5": "ideogram-4-5", "4.6": "ideogram-4-6",
};
const fieldAliases: Record<string, string> = { seed_number: "seed", rendering: "rendering_speed", style: "style_type" };
const ratioAliases: Record<string, string> = { square: "1:1", landscape: "16:9", portrait: "9:16" };
const palettes = ["ember", "fresh", "jungle", "magic", "melon", "mosaic", "pastel", "ultramarine"];

/** Import a visible, editable workflow. Creating it performs no provider requests. */
export function importImageBatch(csv: string, name: string): FlowFile {
  return buildBatch(splitCsv(csv.replace(/^\uFEFF/, "")), name, "CSV");
}

export async function importBatchFile(file: File): Promise<FlowFile> {
  if (file.size > 1_000_000) throw new Error("Use a batch file under 1 MB.");
  const name = file.name.replace(/\.(csv|xls|xlsx|ods)$/i, "") || "Image batch";
  if (/\.csv$/i.test(file.name)) return importImageBatch(await file.text(), name);
  if (!/\.(xls|xlsx|ods)$/i.test(file.name)) throw new Error("Choose a CSV, XLS, XLSX, or ODS file.");
  const { read, utils } = await import("xlsx");
  const workbook = read(await file.arrayBuffer(), { sheets: 0, sheetRows: 502, cellFormula: false });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet?.["!ref"]) throw new Error("The first sheet is empty.");
  const range = utils.decode_range(sheet["!fullref"] ?? sheet["!ref"]);
  if (range.e.r - range.s.r > 500 || range.e.c - range.s.c >= 64) throw new Error("Use at most 500 prompt rows and 64 columns.");
  const rows = utils.sheet_to_json<string[]>(sheet, { header: 1, defval: "", raw: false, blankrows: true });
  return buildBatch(rows, name, "Spreadsheet");
}

function buildBatch(rows: string[][], name: string, format: string): FlowFile {
  const headers = rows.shift()?.map((column) => column.trim().toLowerCase()) ?? [];
  while (headers.at(-1) === "") headers.pop();
  if (!headers.includes("prompt")) throw new Error("The batch file needs a prompt column.");
  if (new Set(headers).size !== headers.length) throw new Error("Batch columns must have unique names.");
  const data = rows.map((values, index) => ({ values, rowNumber: index + 2 })).filter(({ values }) => values.some((value) => value.trim()));
  if (!data.length || data.length > 500) throw new Error("Use a batch file with 1–500 prompt rows.");
  return { title: name.slice(0, 140), viewport: { x: 28, y: 28, zoom: .8 }, edges: [], nodes: data.map(({ values, rowNumber }, index) => {
    function reject(message: string): never { throw new Error(`${format} row ${rowNumber}: ${message}`); }
    if (values.slice(headers.length).some((value) => value.trim())) reject("a column is missing its header.");
    const record = Object.fromEntries(headers.map((header, col) => [header, values[col]?.trim() ?? ""]));
    const model = record.model?.toLowerCase() || "3.0";
    const modelId = aliases[model] ?? model;
    const operation = /^ideogram-|^auto$/.test(modelId) ? imageOperation("/v2/image/generate/" + modelId) : undefined;
    if (!operation) reject(`unsupported image model “${model}”.`);
    const fields = new Map(editableFields(operation).map((field) => [field.id, field]));
    const inputs: Record<string, unknown> = { num_images: 4 };
    for (const [column, cell] of Object.entries(record)) {
      if (!cell || column === "model") continue;
      if (column === "visibility") {
        if (cell.toLowerCase() !== "private") reject("only private batch visibility is supported.");
        if (fields.has("private")) inputs.private = true;
        continue;
      }
      if (column === "style" && modelId === "ideogram-4") continue;
      const id = fieldAliases[column] ?? column;
      if (column === "color_palette" && fields.has(id)) {
        const colors = cell.split(/\s+/);
        if (palettes.includes(cell.toLowerCase())) inputs[id] = { name: cell.toLowerCase() };
        else if (colors.length <= 5 && colors.every((color) => /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color))) {
          inputs[id] = { members: colors.map((color_hex) => ({ color_hex })) };
        } else reject("choose a preset palette or up to five hex colors.");
        continue;
      }
      const entered = id === "aspect_ratio" ? ratioAliases[cell.toLowerCase()] ?? cell : cell;
      const field = fields.get(id);
      if (!field || field.kind === "file" || field.kind === "files" || field.kind === "json" || field.kind === "list") {
        reject(`${column} is unavailable for ${model}.`);
      }
      if (field.minLength !== undefined && entered.length < field.minLength ||
          field.maxLength !== undefined && entered.length > field.maxLength) reject(`${column} has an invalid length.`);
      const options = field.choices;
      if (options) {
        const option = options.find((choice) => String(choice).toLowerCase() === entered.toLowerCase() ||
          String(choice) === entered.replace(":", "x"));
        if (option === undefined) reject(`${column} has an unsupported value.`);
        inputs[id] = option;
      } else if (field.kind === "integer" || field.kind === "number") {
        const value = Number(entered);
        const maximum = id === "num_images" ? Math.min(4, field.maximum ?? 4) : field.maximum ?? Infinity;
        if (!Number.isFinite(value) || (field.kind === "integer" && !Number.isInteger(value)) ||
          value < (field.minimum ?? -Infinity) || value > maximum) reject(`${column} is outside the supported range.`);
        inputs[id] = value;
      } else if (field.kind === "boolean") {
        if (!/^(true|false)$/i.test(entered)) reject(`${column} must be true or false.`);
        inputs[id] = entered.toLowerCase() === "true";
      } else inputs[id] = entered;
    }
    for (const field of fields.values()) if (field.required && !Object.hasOwn(inputs, field.id)) reject(`${field.id} is required.`);
    return { id: `row-${rowNumber}`, type: "imageOperationNode", position: { x: (index % 4) * 400, y: Math.floor(index / 4) * 580 },
      data: { label: `Batch row ${rowNumber}`, operation: operation.path, inputs } };
  }) };
}
