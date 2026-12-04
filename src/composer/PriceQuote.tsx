import { useEffect, useState } from "react";
import type { Edge, Node } from "@xyflow/react";
import { readIdeogramApiKey } from "./api-key";
import { editSourceIssue, frozenImageOutputs, imageSlot, operationCacheKey, type RunState, type SavedImages } from "./graph";
import { editableFields, imageOperation, imagePriceNote } from "./image-operations";
import { imageCombinationIssue, imageFieldIssue, isEmptyInput } from "./image-inputs";
import { resolveNodeInputs } from "./use-node-inputs";
import { object } from "./workflow-schema";
import { getImageQuote } from "./quote-client";
import { gptImageExamplePrice, publishedImagePrice } from "./published-image-price";

export type NodePrice =
  | { kind: "free" | "reuse" | "checking"; detail?: string }
  | { kind: "pending" | "unavailable" | "invalid"; detail: string }
  | { kind: "priced"; micros: number; estimated: boolean; ceiling?: number; preview?: true; published?: true; example?: true; exampleHigh?: number };

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const dollars = (micros: number) => micros > 0 && micros < 5_000 ? "<$0.01" : money.format(micros / 1_000_000);
const priceRange = (low: number, high: number) => {
  const start = dollars(low);
  const end = dollars(high);
  return start === end ? start : `${start}–${end}`;
};
const unavailable = (detail: string): NodePrice => ({ kind: "unavailable", detail });

export function nodePriceLabel(price: NodePrice) {
  switch (price.kind) {
    case "free": return { text: "$0", title: "No generation charge" };
    case "reuse": return { text: "Reuse", title: price.detail ?? "The next run reuses the saved output without a new charge." };
    case "checking":
    case "pending": return undefined;
    case "invalid": return { text: "Fix input", title: price.detail };
    case "unavailable": return { text: "Unpriced", title: price.detail };
    case "priced": {
      const high = price.exampleHigh ?? (price.published ? price.ceiling : undefined);
      const range = high !== undefined && dollars(price.micros) !== dollars(high)
        ? { min: dollars(price.micros), max: dollars(high) } : undefined;
      return { text: (price.estimated ? "~" : "") + (high !== undefined ? priceRange(price.micros, high) : dollars(price.micros)), range,
      title: price.example ? "Illustrative estimate from Ideogram’s short-prompt pricing examples. The range is not a billing cap."
        : price.published ? `Estimated from published rates${price.ceiling === undefined ? "" : `, up to ${dollars(price.ceiling)} if the image is larger`}`
        : price.preview ? "Estimated using saved upstream outputs. Fresh outputs can change the price."
        : price.ceiling === undefined ? "Ideogram price quote" : `Ideogram quote, up to ${dollars(price.ceiling)}` };
    }
  }
}

export function totalPrice(prices: NodePrice[]) {
  let total = 0;
  let hasKnownPrice = false;
  let unknown = 0;
  let estimated = false;
  let checking = false;
  let ceiling = 0;
  let publishedRange = 0;
  let hasExample = false;
  for (const price of prices) {
    if (price.kind === "checking") checking = true;
    if (price.kind === "priced" || price.kind === "reuse") hasKnownPrice = true;
    if (price.kind === "priced") {
      total += price.micros;
      ceiling += price.ceiling ?? price.micros;
      if (price.published && price.ceiling !== undefined) publishedRange += price.ceiling - price.micros;
      if (price.exampleHigh !== undefined) publishedRange += price.exampleHigh - price.micros;
      hasExample ||= price.example === true;
      estimated ||= price.estimated;
    } else if (price.kind !== "free" && price.kind !== "reuse") unknown++;
  }
  const amount = publishedRange > 0 ? priceRange(total, total + publishedRange) : total ? dollars(total) : "$0";
  return {
    amount: hasKnownPrice ? amount : undefined,
    approximate: total > 0,
    partial: unknown > 0,
    text: checking ? "Pricing…" : unknown ? "Price incomplete" : `${estimated ? "~" : ""}${amount}`,
    title: unknown ? `${unknown} ${unknown === 1 ? "step is" : "steps are"} waiting for inputs or pricing.`
      : hasExample ? "Includes illustrative token-based pricing from Ideogram’s examples."
      : ceiling > total ? `Estimated cost up to ${dollars(ceiling)}` : "Estimated price for the next run",
  };
}

export function useWorkflowPrices(nodes: Node[], edges: Edge[], results: Record<string, RunState>, busy: boolean, savedImages: SavedImages) {
  const [key, setKey] = useState(readIdeogramApiKey);
  const [view, setView] = useState<{ signature: string; key: string; prices: Record<string, NodePrice> }>();
  useEffect(() => {
    const changed = (event: Event) => {
      if (event instanceof StorageEvent && event.key && !event.key.endsWith("ideogram-api-key.v1")) return;
      setKey(readIdeogramApiKey());
    };
    window.addEventListener("ideogram-key-changed", changed);
    window.addEventListener("storage", changed);
    return () => { window.removeEventListener("ideogram-key-changed", changed); window.removeEventListener("storage", changed); };
  }, []);
  const relevant = new Set(nodes.filter((node) => node.type === "imageOperationNode" ||
    node.type === "workflowNode" || node.type === "replaceAudioNode").map((node) => node.id));
  for (const id of relevant) {
    for (const edge of edges) if (edge.target === id) relevant.add(edge.source);
  }
  const signature = JSON.stringify([
    nodes.filter(({ id }) => relevant.has(id)).map((node) => {
      const { id, type, data } = node;
      const frozen = frozenImageOutputs(node, savedImages);
      if (frozen) return { id, type, frozen };
      return { id, type, data:
      type === "imageOperationNode" ? { operation: data.operation, inputs: data.inputs, reuse: data.reuse, editSource: data.editSource }
        : type === "workflowNode" ? { workflow: data.workflow }
          : type === "inputNode" ? { value: data.value } : type === "ideogramPromptNode" ? {
            prompt: data.prompt, style: data.style, typography: data.typography, negativePrompt: data.negativePrompt,
            aspectRatio: data.aspectRatio, renderingSpeed: data.renderingSpeed, magicPrompt: data.magicPrompt,
          } : type === "outputNode" ? { savedOutput: data.savedOutput } : { inputCount: data.inputCount } };
    }),
    edges.filter(({ target }) => relevant.has(target)).map(({ source, target, sourceHandle, targetHandle }) => ({ source, target, sourceHandle, targetHandle })),
    Object.entries(results).flatMap(([id, state]) => relevant.has(id) && state.status === "done" && state.cacheKey ? [[id, state.cacheKey, state.ports]] : []),
    busy,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      if (!signal.aborted) timer = setTimeout(check, 450);
    };
    async function check() {
      const editing = Boolean(document.activeElement?.matches("textarea, input[type=text], input[type=url], [contenteditable=true]"));
      if (editing) document.activeElement?.addEventListener("blur", schedule, { once: true, signal });
      const prices: Record<string, NodePrice> = {};
      const reusable: Record<string, RunState> = {};
      const remaining = new Map(nodes.map((node) => [node.id, node]));
      const requests: { id: string; path: string; inputs: Record<string, unknown>; preview?: true; fallback?: NodePrice }[] = [];
      while (remaining.size && !signal.aborted) {
        const ready = [...remaining.values()].filter((node) => !edges.some((edge) => edge.target === node.id && remaining.has(edge.source)));
        if (!ready.length) break;
        for (const node of ready) {
          remaining.delete(node.id);
          if (frozenImageOutputs(node, savedImages)) {
            prices[node.id] = { kind: "reuse", detail: "Using saved images" };
            continue;
          }
          const op = node.type === "imageOperationNode" ? imageOperation(node.data.operation) : undefined;
          const provider = op?.provider ?? (node.type === "workflowNode" ? object(node.data.workflow).provider : undefined);
          if (!op && (provider || node.type === "replaceAudioNode")) { prices[node.id] = unavailable("This node has no automatic price quote."); continue; }
          if (!op || op.path === "/v2/design/html") { prices[node.id] = { kind: "free" }; continue; }
          const { values, unresolved, connected } = resolveNodeInputs(node.id, node.data.inputs, nodes, edges, reusable, savedImages);
          const waitingFields = new Set(unresolved.map(imageSlot));
          const knownFields = editableFields(op).filter((field) => !waitingFields.has(field.id));
          const missing = knownFields.find((field) => {
            const value = values[field.id];
            return field.required && (isEmptyInput(value) || (typeof value === "string" && !value.trim()) ||
              (Array.isArray(value) && value.length === 0));
          });
          if (missing) {
            prices[node.id] = { kind: "pending", detail: `Set ${missing.id.replaceAll("_", " ")} to see the price.` };
            continue;
          }
          if (unresolved.length) {
            const issue = knownFields.map((field) => imageFieldIssue(field, values[field.id])).find(Boolean);
            const estimate = !issue && (op.provider === "local" ? { kind: "free" as const }
              : publishedImagePrice(op.path, values, unresolved));
            prices[node.id] = issue ? { kind: "invalid", detail: issue }
              : estimate || { kind: "pending", detail: `Waiting for connected inputs: ${unresolved.join(", ")}.` };
            if (!issue && (!estimate || (estimate.kind === "priced" && estimate.example)) && op.quote) {
              const preview = resolveNodeInputs(node.id, node.data.inputs, nodes, edges, { ...results, ...reusable }, savedImages);
              if (!preview.unresolved.length && !editSourceIssue(node, preview.values, preview.connected) &&
                  !editableFields(op).some((field) => imageFieldIssue(field, preview.values[field.id])) &&
                  !imageCombinationIssue(op, preview.values)) {
                requests.push({ id: node.id, path: op.path, inputs: preview.values, preview: true });
              }
            }
            continue;
          }
          const prior = results[node.id];
          if (op.provider === "local" && !busy && node.data.reuse !== false && prior?.status === "done" && prior.cacheKey &&
              prior.cacheKey === await operationCacheKey(node, connected)) {
            reusable[node.id] = prior;
            const fresh = publishedImagePrice(op.path, values, []);
            const label = fresh && nodePriceLabel(fresh);
            prices[node.id] = { kind: "reuse", detail: label
              ? `The next run reuses the saved output. Fresh run ${label.text}.` : undefined };
          } else if (op.provider === "local") prices[node.id] = { kind: "free" };
          else if (!op.quote) {
            const published = publishedImagePrice(op.path, values, unresolved);
            const issue = !published ? undefined : editableFields(op)
              .map((field) => imageFieldIssue(field, values[field.id])).find(Boolean) ?? imageCombinationIssue(op, values);
            prices[node.id] = issue ? { kind: "invalid", detail: issue }
              : published ?? unavailable(imagePriceNote(op) ?? "This model has no dry-run price.");
          }
          else {
            const stale = editSourceIssue(node, values, connected);
            if (stale) {
              prices[node.id] = { kind: "invalid", detail: stale };
              continue;
            }
            const gptBackground = op.path === "/v2/image/replace-background/gpt-image-2";
            const gpt2 = op.path === "/v2/image/generate/gpt-image-2";
            const gpt25 = /^\/v2\/image\/generate\/gpt-image-2-5-(flare|sunburst)$/.test(op.path);
            const fallback = gpt2 || gpt25 || gptBackground
              ? gptImageExamplePrice(values, unresolved, gpt2 || gptBackground, gptBackground) : undefined;
            const published = publishedImagePrice(op.path, values, unresolved);
            const issue = editableFields(op).map((field) => imageFieldIssue(field, values[field.id])).find(Boolean) ??
              imageCombinationIssue(op, values);
            if (issue) prices[node.id] = { kind: "invalid", detail: issue };
            else {
              const estimate = published ?? fallback;
              if (estimate) prices[node.id] = estimate;
              requests.push({ id: node.id, path: op.path, inputs: values, fallback: estimate });
            }
          }
        }
      }
      if (signal.aborted) return;
      setView({ signature, key, prices: { ...prices } });
      if (editing) return;
      async function worker() {
        while (requests.length && !signal.aborted) {
          const item = requests.shift()!;
          const price = await getImageQuote(item.path, item.inputs, key, signal);
          if (signal.aborted || !price) return;
          if (item.preview) {
            if (price.kind !== "priced") continue;
            prices[item.id] = { ...price, estimated: true, preview: true, ceiling: undefined };
          } else prices[item.id] = price.kind === "unavailable" && item.fallback ? item.fallback : price;
          setView({ signature, key, prices: { ...prices } });
        }
      }
      await Promise.all([worker(), worker()]);
    }
    schedule();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [signature, key]);

  return Object.fromEntries(nodes.filter((node) => node.type !== "comment").map((node) => {
    if (frozenImageOutputs(node, savedImages)) return [node.id, { kind: "reuse", detail: "Using saved images" } as NodePrice];
    const op = imageOperation(node.data.operation);
    const local = node.type !== "workflowNode" && node.type !== "replaceAudioNode" && (!op || op.provider === "local");
    return [node.id, (view?.signature === signature && view.key === key ? view.prices[node.id] : undefined) ??
      { kind: local ? "free" : "checking" } as NodePrice];
  }));
}
