// Run with the published OpenAPI document on stdin. The snapshot stays offline at runtime.
import { readFileSync } from "node:fs";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const spec = JSON.parse(Buffer.concat(chunks).toString());
const schemas = spec.components.schemas;
function resolve(schema) {
  if (!schema) return {};
  if (schema.$ref) {
    const { $ref, ...siblings } = schema;
    const target = schemas[$ref.split("/").at(-1)];
    if (!target) throw new Error(`Missing schema: ${$ref}`);
    return { ...resolve(target), ...siblings };
  }
  const options = (schema.anyOf ?? schema.oneOf)?.filter((entry) => entry.type !== "null");
  return options?.length === 1 ? { ...schema, ...resolve(options[0]) } : schema;
}
function valueRules(raw) {
  const field = resolve(raw);
  const rules = {};
  for (const key of ["type", "enum", "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "pattern", "required"]) {
    if (field[key] !== undefined) rules[key] = field[key];
  }
  if (field.items) rules.items = valueRules(field.items);
  if (field.properties) rules.properties = Object.fromEntries(Object.entries(field.properties).map(([id, child]) => [id, valueRules(child)]));
  // A nullable scalar flattened by resolve already carries the concrete scalar's rules.
  if (!field.type && field.oneOf) rules.oneOf = field.oneOf.map(valueRules);
  if (!field.type && field.anyOf) rules.anyOf = field.anyOf.map(valueRules);
  return rules;
}
const operations = [];
for (const [path, { post }] of Object.entries(spec.paths)) {
  if (!post || !/^\/v2\/(image|design|svg|tool)\//.test(path)) continue;
  const content = post.requestBody.content;
  const multipart = Boolean(content["multipart/form-data"]);
  const schema = resolve((content["multipart/form-data"] ?? content["application/json"]).schema);
  const fields = Object.entries(schema.properties ?? {}).map(([id, raw]) => {
    const field = resolve(raw);
    const item = resolve(field.items);
    const type = Array.isArray(field.type) ? field.type.find((value) => value !== "null") : field.type;
    const kind = field.format === "binary" ? "file" : item.format === "binary" ? "files"
      : type === "array" ? "list" : type === "object" || (!type && (field.anyOf || field.oneOf)) ? "json"
        : type === "integer" ? "integer" : type === "number" ? "number"
          : type === "boolean" ? "boolean" : "text";
    const choices = field.enum?.filter((entry) => entry !== null);
    const description = field.description ?? "";
    const fileField = kind === "file" || kind === "files";
    const megabytes = fileField && /(?:max(?: size)?|up to|at most)\s+(\d+)\s*MB/i.exec(description)?.[1];
    const listedCount = kind === "files" && (id === "character_reference_images" ? 1 :
      /\bmax\s+(\d+)\s*[,;]/i.exec(description)?.[1] ?? /\bmax(?:imum)?\s+(\d+)\s+files\b/i.exec(description)?.[1]);
    return {
      id, kind,
      ...(schema.required?.includes(id) ? { required: true } : {}),
      ...(choices?.length ? { choices } : {}),
      ...(field.minimum !== undefined ? { minimum: field.minimum } : {}),
      ...(field.maximum !== undefined ? { maximum: field.maximum } : {}),
      ...(field.minLength !== undefined ? { minLength: field.minLength } : {}),
      ...(field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
      ...(field.minItems !== undefined ? { minItems: field.minItems } : {}),
      ...(field.maxItems !== undefined || listedCount ? { maxItems: field.maxItems ?? Number(listedCount) } : {}),
      ...(field.pattern ? { pattern: field.pattern } : {}),
      ...(field.default !== undefined && field.default !== null ? { defaultValue: field.default } : {}),
      ...(megabytes && { maxBytes: Number(megabytes) * 1_000_000 }),
      ...(kind === "list" && { rules: valueRules(field) }),
      ...(kind === "json" && { rules: valueRules(field) }),
    };
  });
  const quote = post.parameters?.some(({ name, in: location }) => name === "dry_run" && location === "query");
  operations.push({ path, title: post.summary, multipart, ...(quote && { quote: true }), fields });
}
const snapshot = "[\n" + operations.map((operation) => "  " + JSON.stringify(operation)).join(",\n") + "\n]\n";
if (process.argv.includes("--check")) {
  const saved = readFileSync(new URL("../src/composer/ideogram-image-schema.json", import.meta.url), "utf8");
  if (saved !== snapshot) {
    console.error("Ideogram image schema differs from the checked-in snapshot.");
    process.exitCode = 1;
  } else console.log(`Ideogram image schema matches ${operations.length} published POST routes.`);
} else process.stdout.write(snapshot);
