import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import type { Plugin } from "vite";
import { fieldsFromSchema, modelId, versionId } from "../src/composer/workflow-schema";
import { createComposerJobs, JobError } from "./composer-jobs";
import { imageOperation } from "../src/composer/image-operations";
import { assetPrefix, ImageError, mediaLimit, readAsset, storeAsset, storeHtml } from "./image-assets";
import { executeImageOperation, quoteImageOperation } from "./image-operations";
import type { RunContext } from "../src/composer/graph";

type Env = Record<string, string | undefined>;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function first(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : undefined;
}

class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function credential(env: Env, name: string) {
  const key = env[name]?.trim();
  if (!key) throw new RequestError(503, `Set ${name} in .env.local and restart Vite.`);
  return key;
}

async function request(url: string, signal: AbortSignal, headers: Record<string, string>, body?: object) {
  const response = await fetch(url, {
    signal, redirect: "error", headers: { ...headers, "Content-Type": "application/json" },
    ...(body && { method: "POST", body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new RequestError(502, `Provider returned HTTP ${response.status}.`);
  return record(await response.json());
}

function required(value: unknown, name: string, max = 10_000) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new RequestError(400, `Invalid ${name}.`);
  return value;
}

function media(value: unknown, kind: "audio" | "video") {
  const url = required(value, kind, 2_700_000);
  if (!url.startsWith("https://") && !url.startsWith(`data:${kind}/`)) {
    throw new RequestError(400, `Use an HTTPS URL or upload a ${kind} file.`);
  }
  return url;
}

async function describeModel(body: Record<string, unknown>, env: Env, signal: AbortSignal) {
  const { provider, model } = body;
  if (typeof model !== "string" || model.length > 200 || !modelId.test(model)) {
    throw new RequestError(400, "Invalid model identifier.");
  }
  if (provider === "replicate" && model.split("/").length === 2) {
    const key = credential(env, "REPLICATE_API_TOKEN");
    const response = await request(`https://api.replicate.com/v1/models/${model}`, signal, { Authorization: `Bearer ${key}` });
    const latest = record(response.latest_version);
    if (typeof latest.id !== "string" || !versionId.test(latest.id)) throw new RequestError(422, "The model has no importable version.");
    const schemas = record(record(record(latest.openapi_schema).components).schemas);
    if (!schemas.Input) throw new RequestError(422, "No model input schema was returned.");
    return { provider, model, version: latest.id, fields: fieldsFromSchema(schemas.Input), outputType: "any" };
  }
  if (provider === "fal") {
    const query = new URLSearchParams({ endpoint_id: model, expand: "openapi-3.0" });
    const response = await request(`https://api.fal.ai/v1/models?${query}`, signal, {});
    const item = Array.isArray(response.models) ? response.models.map(record).find((entry) => entry.endpoint_id === model) : undefined;
    const schema = record(item?.openapi ?? response.openapi);
    const definitions = record(record(schema.components).schemas);
    let input: unknown;
    for (const route of Object.values(record(schema.paths))) {
      const post = record(record(route).post);
      const bodySchema = record(record(record(post.requestBody).content)["application/json"]).schema;
      const ref = record(bodySchema).$ref;
      if (typeof ref === "string" && ref.startsWith("#/components/schemas/")) input = definitions[ref.split("/").at(-1)!];
      else if (bodySchema) input = bodySchema;
      if (input) break;
    }
    input ??= definitions.Input ?? Object.entries(definitions).find(([name]) => name.endsWith("Input"))?.[1];
    if (!input) throw new RequestError(422, "No model input schema was returned.");
    const category = String(record(item?.metadata).category ?? "");
    const outputType = category.endsWith("-to-image") ? "image"
      : category.endsWith("-to-video") ? "video"
        : category.endsWith("-to-audio") || category === "text-to-speech" ? "audio"
          : category.endsWith("-to-text") ? "text" : "any";
    return { provider, model, fields: fieldsFromSchema(input), outputType };
  }
  throw new RequestError(400, "Unsupported provider or model.");
}

async function generate(body: Record<string, unknown>, env: Env, signal: AbortSignal, run?: RunContext) {
  const input = record(body.inputs);
  const model = body.model;
  const context = record(body.context);
  const ideogramKey = typeof context.ideogramApiKey === "string" && /^[!-~]{1,500}$/.test(context.ideogramApiKey)
    ? context.ideogramApiKey : env.IDEOGRAM_API_KEY?.trim();
  if (body.operation !== undefined) {
    const operation = imageOperation(body.operation);
    if (!operation) throw new RequestError(400, "Unknown image operation.");
    const key = operation.provider === "ideogram" ? ideogramKey
      : operation.provider === "fal" ? env.FAL_API_KEY?.trim() || env.FAL_KEY?.trim() : undefined;
    return executeImageOperation(operation, input, signal, key, run);
  }
  let value: unknown;
  if (body.provider === "ideogram" && model === "ideogram-4-5") {
    const key = ideogramKey;
    if (!key) throw new RequestError(503, "Save your Ideogram API key using the key icon.");
    const result = await request("https://api.ideogram.ai/v2/image/generate/ideogram-4-5", signal,
      { "Api-Key": key }, { prompt: required(input.prompt, "prompt") });
    value = record(first(result.data)).url;
  } else if (body.provider === "fal" && typeof model === "string" && model.length <= 200 && (modelId.test(model) || model === "replace-audio")) {
    const key = env.FAL_API_KEY?.trim() || credential(env, "FAL_KEY");
    const merge = model === "replace-audio";
    const endpoint = merge ? "fal-ai/ffmpeg-api/merge-audio-video" : model;
    const options = merge ? { video_url: media(input.video, "video"), audio_url: media(input.audio, "audio") }
      : input;
    const result = await request(`https://fal.run/${endpoint}`, signal, { Authorization: `Key ${key}` }, options);
    value = record(result.video).url ?? record(first(result.images)).url ?? record(result.image).url ?? record(result.audio).url ?? result;
  } else if (body.provider === "replicate" && typeof model === "string" && model.length <= 200 && modelId.test(model) &&
    model.split("/").length === 2 && (model === "black-forest-labs/flux-schnell" || (typeof body.version === "string" && versionId.test(body.version)))) {
    const key = credential(env, "REPLICATE_API_TOKEN");
    const headers = { Authorization: `Bearer ${key}` };
    const base = "https://api.replicate.com/v1";
    const version = typeof body.version === "string" && versionId.test(body.version) ? body.version : undefined;
    const path = version ? "/predictions" : `/models/${model}/predictions`;
    let result = await request(`${base}${path}`, signal,
      { ...headers, Prefer: "wait=30", "Cancel-After": "2m" }, { input, ...(version && { version }) });
    while (result.status === "processing" || result.status === "starting") {
      if (typeof result.id !== "string" || !/^[a-z\d]+$/i.test(result.id)) throw new RequestError(502, "Invalid prediction ID.");
      await delay(1500, undefined, { signal });
      result = await request(`${base}/predictions/${result.id}`, signal, headers);
    }
    if (result.status !== "succeeded") throw new RequestError(502, "Replicate prediction did not complete.");
    value = result.output;
  } else throw new RequestError(400, "Unsupported provider or model.");

  if (value === null || value === undefined) throw new RequestError(502, "The provider returned no usable output.");
  if (Array.isArray(value) && !value.every((item) => typeof item === "string")) return { output: value };
  return value;
}

const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

function publicOrigin(env: Env) {
  const value = env.IDEOGRAM_PUBLIC_ORIGIN?.trim();
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return;
    return url;
  } catch { return; }
}

function quote(body: Record<string, unknown>, env: Env, signal: AbortSignal) {
  const operation = imageOperation(body.operation);
  if (!operation) throw new RequestError(400, "Unknown image operation.");
  const supplied = body.ideogramApiKey;
  const key = typeof supplied === "string" && /^[!-~]{1,500}$/.test(supplied) ? supplied : env.IDEOGRAM_API_KEY?.trim();
  if (!key) throw new RequestError(503, "Save your Ideogram API key using the key icon.");
  return quoteImageOperation(operation, record(body.inputs), key, signal);
}

export function composerProvider(env: Env): Plugin {
  let active = 0;
  const jobs = createComposerJobs(async (workflow, inputs, signal, context) => {
    const value = await generate({
      provider: workflow.provider, model: workflow.model, version: workflow.version, operation: workflow.operation, inputs, context,
    }, env, AbortSignal.any([signal, AbortSignal.timeout(workflow.operation ? 480_000 : 120_000)]), context);
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
    if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value as string[];
    if (value && typeof value === "object") return record(value);
    throw new Error("Provider returned no output.");
  });
  async function handle(req: IncomingMessage, res: ServerResponse, next: () => void) {
    const describing = req.url === "/api/composer/model";
    const quoting = req.url === "/api/composer/quote";
    const managingJobs = req.url === "/api/composer/jobs";
    const asset = req.url?.startsWith(assetPrefix);
    if (!asset && !describing && !quoting && !managingJobs && req.url !== "/api/composer/run") return next();
    const send = (status: number, body: object) => {
      if (!res.destroyed) res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
    };
    const remote = req.socket.remoteAddress;
    const host = req.headers.host ?? "";
    const hostname = URL.canParse(`http://${host}`) ? new URL(`http://${host}`).hostname : "";
    const configuredOrigin = publicOrigin(env);
    const localRequest = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote ?? "") && localHosts.has(hostname);
    const publicRequest = configuredOrigin?.host === host &&
      (!req.headers.origin || req.headers.origin === configuredOrigin.origin);
    if ((!localRequest && !publicRequest) || req.headers["sec-fetch-site"] === "cross-site") {
      return send(403, { error: configuredOrigin ? "Provider access is restricted to this application origin." : "Provider access is local only." });
    }
    if (asset && req.method === "GET") {
      try {
        const { bytes, mime } = await readAsset(req.url!.slice(assetPrefix.length));
        res.writeHead(200, {
          "Content-Type": mime, "Content-Length": bytes.length, "Cache-Control": "private, max-age=86400",
          "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
          ...(mime === "text/html" && { "Content-Disposition": "attachment; filename=\"layerized-design.html\"" }),
        }).end(bytes);
      } catch (error) {
        send(error instanceof ImageError ? error.status : 500, { error: "Could not read the local asset." });
      }
      return;
    }
    const uploading = asset && req.url === assetPrefix && req.headers["x-playground-upload"] === "1";
    if (req.method !== "POST" || (!uploading && !req.headers["content-type"]?.startsWith("application/json")) || (asset && !uploading)) {
      return send(400, { error: "Send a JSON POST request." });
    }
    if (active >= 4) return send(429, { error: "Too many provider requests." });
    active++;
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > (uploading ? mediaLimit : 5_500_000)) {
          send(413, { error: uploading ? "Asset exceeds the 50 MB local limit." : "Payload is too large. Upload images as workspace assets." });
          return;
        }
        chunks.push(buffer);
      }
      if (uploading) {
        const bytes = Buffer.concat(chunks);
        const type = req.headers["content-type"];
        return send(201, { url: type === "text/html" ? await storeHtml(bytes) : await storeAsset(bytes, type === "image/svg+xml") });
      }
      let body: unknown;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { throw new RequestError(400, "Invalid JSON."); }
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
      if (managingJobs) send(200, jobs(record(body)));
      else if (quoting) send(200, { quote: await quote(record(body), env, signal) });
      else if (describing) send(200, { workflow: await describeModel(record(body), env, signal) });
      else send(200, { value: await generate(record(body), env, signal) });
    } catch (error) {
      if (error instanceof RequestError || error instanceof JobError || error instanceof ImageError) send(error.status, { error: error.message });
      else send(502, { error: "Provider request timed out or could not be completed." });
    } finally { active--; }
  }

  return {
    name: "composer-provider",
    configureServer(server) { server.middlewares.use(handle); },
    configurePreviewServer(server) { server.middlewares.use(handle); },
  };
}
