import { editableFields, imageOperation } from "./image-operations";
import { isEmptyInput, normalizeInput } from "./image-inputs";
import type { NodePrice } from "./PriceQuote";
import { referencePrompt } from "./reference-images";
import { object } from "./workflow-schema";

type QuoteSession = {
  apiKey: string;
  cache: Map<string, { price: NodePrice; expires: number }>;
  pending: Map<string, Promise<NodePrice>>;
};

let session: QuoteSession | undefined;
let active = 0;
const waiters = new Set<() => void>();

function quoteSignature(path: string, inputs: Record<string, unknown>) {
  const operation = imageOperation(path);
  const fields = operation ? editableFields(operation).flatMap((field) => {
    const value = inputs[field.id];
    if (isEmptyInput(value)) return [];
    return [[field.id, field.id === "prompt" ? referencePrompt(operation, value) : normalizeInput(field, value)]];
  }) : Object.entries(inputs);
  return JSON.stringify([path, fields], (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))) : value);
}

async function requestQuote(operation: string, inputs: Record<string, unknown>, key: string): Promise<NodePrice> {
  try {
    const response = await fetch("/api/composer/quote", {
      method: "POST", signal: AbortSignal.timeout(30_000), headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation, inputs, ideogramApiKey: key || undefined }),
    });
    const body = object(await response.json());
    if (!response.ok) return { kind: "unavailable", detail: typeof body.error === "string" ? body.error : "Quote unavailable." };
    const quote = object(body.quote);
    const micros = quote.usd_micros;
    if (typeof micros !== "number" || !Number.isFinite(micros) || micros < 0) {
      return { kind: "unavailable", detail: "Ideogram returned no price." };
    }
    return { kind: "priced", micros, estimated: quote.qualifier === "estimate",
      ceiling: typeof quote.upper_bound_usd_micros === "number" ? quote.upper_bound_usd_micros : undefined };
  } catch {
    return { kind: "unavailable", detail: "The price service is unavailable." };
  }
}

function waitForSlot(signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    const wake = () => {
      waiters.delete(wake);
      signal?.removeEventListener("abort", wake);
      resolve();
    };
    waiters.add(wake);
    signal?.addEventListener("abort", wake, { once: true });
  });
}

export async function getImageQuote(path: string, inputs: Record<string, unknown>, apiKey: string, signal?: AbortSignal) {
  if (signal?.aborted) return;
  if (session?.apiKey !== apiKey) session = { apiKey, cache: new Map(), pending: new Map() };
  const account = session;
  const signature = quoteSignature(path, inputs);
  while (!signal?.aborted) {
    const cached = account.cache.get(signature);
    if (cached && cached.expires > Date.now()) return cached.price;
    const pending = account.pending.get(signature);
    if (pending) return pending;
    if (active >= 2) {
      await waitForSlot(signal);
      continue;
    }

    // A graph edit may drop its interest in a quote after it has already reached Ideogram.
    // Keep that request alive so another pass can use the same promise.
    active++;
    const request = requestQuote(path, inputs, apiKey).then((price) => {
      if (account.cache.size >= 500) {
        const oldest = account.cache.keys().next();
        if (!oldest.done) account.cache.delete(oldest.value);
      }
      account.cache.set(signature, { price, expires: Date.now() + (price.kind === "priced" ? 300_000 : 10_000) });
      return price;
    }).finally(() => {
      active--;
      account.pending.delete(signature);
      for (const wake of waiters) wake();
    });
    account.pending.set(signature, request);
    return request;
  }
}
