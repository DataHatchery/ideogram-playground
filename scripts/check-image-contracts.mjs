import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "vite";
import sharp from "sharp";

const schema = JSON.parse(await readFile(new URL("../src/composer/ideogram-image-schema.json", import.meta.url)));
const originalFetch = globalThis.fetch;
const key = "image-contract-test";
const base = "https://api.ideogram.ai";
const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#aabbcc" } }).png().toBuffer();
const file = "data:image/png;base64," + png.toString("base64");
const calls = new Map(schema.map((entry, index) => [entry.path, { ...entry, id: `contract-${index}` }]));
const ids = new Map([...calls.values()].map((entry) => [entry.id, entry]));
const structuredPrompt = { high_level_description: "A poster", compositional_deconstruction: {} };

function fields(payload) {
  if (typeof payload === "string") return JSON.parse(payload);
  assert.ok(payload instanceof FormData);
  return [...payload.entries()].map(([name, value]) => [name, typeof value === "string" ? value : value.type]);
}

globalThis.fetch = async (input, request) => {
  const url = String(input);
  if (url === "https://ideogram.ai/test.png") return new Response(png);
  if (url === "https://ideogram.ai/test.svg") return new Response('<svg xmlns="http://www.w3.org/2000/svg"/>');
  assert.ok(url.startsWith(base), url);
  assert.equal(request.headers["Api-Key"], key);
  const { pathname, searchParams } = new URL(url);
  if (pathname === "/v2/design/html/test-layer" || pathname === `/v2/design/html/${calls.get("/v2/design/layerize/ideogram-3").id}`) {
    assert.equal(request.method ?? "GET", "GET");
    return new Response("<!doctype html><html><body>Test</body></html>");
  }
  if (pathname === "/v1/ideogram-v4/magic-prompt") {
    assert.deepEqual(JSON.parse(request.body), { text_prompt: "A poster" });
    return Response.json({ json_prompt: structuredPrompt, aspect_ratio: "1x1" });
  }
  if (pathname === "/v1/layerize-logos") {
    assert.equal(request.body.getAll("reference_images").length, 1);
    return Response.json({ base_image_url: "https://ideogram.ai/test.png",
      layers: [{ x: 0, y: 0, width: 8, height: 8, ref_id: "REF_0" }] });
  }
  if (pathname.startsWith("/v2/generations/")) {
    const endpoint = ids.get(pathname.split("/").at(-1));
    assert.equal(request.method, "GET");
    assert.ok(endpoint, pathname);
    const data = endpoint.path.startsWith("/v2/svg/") ? [{ url: "https://ideogram.ai/test.svg", asset_id: "test-svg" }]
      : endpoint.path.startsWith("/v2/design/") ? [{ object_type: "layerized_image", base_image_url: "https://ideogram.ai/test.png", text_blocks: [{ text: "Title" }] }]
        : [{ url: "https://ideogram.ai/test.png", seed: 1, is_image_safe: true }];
    return Response.json({ generation_id: endpoint.id, status: "completed", data });
  }
  const endpoint = calls.get(pathname);
  assert.ok(endpoint, url);
  assert.equal(request.method, "POST");
  const payload = fields(request.body);
  if (searchParams.get("dry_run") === "true") {
    assert.equal(endpoint.quote, true);
    endpoint.quotePayload = payload;
    return Response.json({ object: "price_quote", usd_micros: 1000, qualifier: "exact" });
  }
  endpoint.runPayload = payload;
  if (pathname.endsWith("/describe/ideogram-4")) return Response.json({ json_prompt: structuredPrompt });
  if (pathname.endsWith("/describe/ideogram-3")) return Response.json({ descriptions: [{ text: "A poster" }] });
  return Response.json({ generation_id: endpoint.id });
};

const vite = await createServer({ server: { middlewareMode: true, watch: null, hmr: false, ws: false } });
try {
  const { gptImageExamplePrice, publishedImagePrice } = await vite.ssrLoadModule("/src/composer/published-image-price.ts");
  assert.equal(gptImageExamplePrice({ resolution: "1024x1024", quality: "medium", num_images: 2, images: ["one"] }, []).micros, 36_592);
  assert.equal(gptImageExamplePrice({ resolution: "1024x1024" }, ["images"]), undefined);
  assert.equal(gptImageExamplePrice({}, []).exampleHigh, 108_100);
  assert.equal(gptImageExamplePrice({}, [], true).exampleHigh, 429_200);
  const backgroundExample = gptImageExamplePrice({ image: "source", quality: "medium" }, [], true, true);
  assert.equal(backgroundExample.micros, 50_392);
  assert.equal(backgroundExample.exampleHigh, 116_292);
  const generate46 = "/v2/image/generate/ideogram-4-6";
  assert.equal(publishedImagePrice(generate46, { quality: "high", num_images: 2 }, ["images"]).micros, 440_000);
  assert.equal(publishedImagePrice(generate46, { quality: "high", num_images: 2, size: "auto_4k" }, ["images"]).micros, 1_200_000);
  assert.equal(publishedImagePrice(generate46, { quality: "medium", size: "source" }, ["images"]).ceiling, 200_000);
  assert.equal(publishedImagePrice("/v2/image/remove-background/ideogram-1", {}, ["image"]).micros, 10_000);
  for (const [path, inputs, micros] of [
    ["/v2/image/describe/ideogram-3", {}, 10_000],
    ["/v2/image/describe/ideogram-4", {}, 10_000],
    ["/v2/design/layerize/ideogram-3", {}, 90_000],
    ["/v2/svg/vectorize/ideogram-vector-1", {}, 100_000],
    ["/v2/svg/generate/ideogram-vector-1", { quality: "high", image_asset_identifiers: ["ref"], num_images: 2 }, 640_000],
    ["/v2/image/replace-background/ideogram-3", { rendering_speed: "quality" }, 90_000],
    ["/v2/image/generate/ideogram-3-transparent", { rendering_speed: "turbo", upscale_factor: "x2" }, 160_000],
    ["/v2/image/remix/ideogram-4-5", { quality: "high", reference_images: ["ref"] }, 220_000],
    ["/v2/image/generate/nano-banana-pro", { resolution_tier: "4K", num_images: 2 }, 480_000],
    ["/v2/image/generate/p-image-ideogram", { quality: "very_low", resolution: "1k" }, 3_000],
    ["fal:split", {}, 50_000],
    ["fal:select", {}, 5_000],
  ]) assert.equal(publishedImagePrice(path, inputs, []).micros, micros, path);
  assert.equal(publishedImagePrice("/v2/image/generate/auto", {}, []), undefined);
  const ad = "/v2/tool/ad-resizer";
  assert.equal(publishedImagePrice(ad, { resolution: "1080x1350", quality: "medium" }, ["image"]).micros, 19_500);
  assert.equal(publishedImagePrice(ad, { resolution: "1080x1920", quality: "medium" }, ["image"]).exampleHigh, 36_000);
  assert.equal(publishedImagePrice(ad, { resolution: "1080x1920", quality: "medium", num_images: 2 }, ["image"]), undefined);
  const reframe = "/v2/image/reframe/ideogram-3";
  assert.equal(publishedImagePrice(reframe, { resolution: "768x1344", num_images: 2 }, ["image"]).micros, 120_000);
  assert.equal(publishedImagePrice(reframe, { resolution: "768x1344" }, ["image", "rendering_speed"]), undefined);
  const precise46 = "/v2/image/precise-edit/ideogram-4-6";
  for (const context_window of ["none", "auto", "0,0,256,256", "0,0,4096,4096"]) {
    const price = publishedImagePrice(precise46, { quality: "medium", num_images: 2, context_window }, ["image"]);
    assert.equal(price.micros, 120_000);
    assert.equal(price.ceiling, 400_000);
  }
  assert.equal(publishedImagePrice(precise46, { quality: "very_low" }, ["image"]).ceiling, undefined);
  assert.equal(publishedImagePrice(precise46, { quality: "high" }, ["image", "context_window"]).ceiling, 600_000);
  const { totalPrice, nodePriceLabel } = await vite.ssrLoadModule("/src/composer/PriceQuote.tsx");
  assert.equal(nodePriceLabel({ kind: "unavailable", detail: "No quote." }).text, "Unpriced");
  assert.equal(totalPrice([{ kind: "unavailable", detail: "No quote." }]).partial, true);
  const knownWithWaiting = totalPrice([
    { kind: "priced", micros: 100_000, estimated: true },
    { kind: "pending", detail: "Waiting for the ad master." },
    { kind: "checking" },
  ]);
  assert.equal(knownWithWaiting.amount, "$0.10");
  assert.equal(knownWithWaiting.partial, true);
  assert.equal(knownWithWaiting.text, "Pricing…");
  assert.equal(totalPrice([{ kind: "pending", detail: "Waiting for the ad master." }]).amount, undefined);
  const reusedWithWaiting = totalPrice([{ kind: "reuse" }, { kind: "pending", detail: "Waiting for an output." }]);
  assert.equal(reusedWithWaiting.amount, "$0");
  assert.equal(reusedWithWaiting.approximate, false);
  assert.equal(reusedWithWaiting.text, "Price incomplete");
  assert.equal(totalPrice([{ kind: "reuse" }]).text, "$0");
  assert.equal(nodePriceLabel({ kind: "reuse" }).text, "Reuse");
  assert.equal(nodePriceLabel({ kind: "free" }).text, "$0");
  const editRange = publishedImagePrice(precise46, {}, ["image"]);
  assert.equal(nodePriceLabel(editRange).text, "~$0.06–$0.20");
  assert.equal(totalPrice([editRange, { kind: "priced", micros: 10_000, estimated: false }]).amount, "$0.07–$0.21");
  const { editableFields, imageFamilies, imageMaskBehavior, imageOperation, imagePorts, imageResult } = await vite.ssrLoadModule("/src/composer/image-operations.ts");
  const { imageNodeCatalog, createNode, ports, withImageResults, frozenImageOutputs } = await vite.ssrLoadModule("/src/composer/graph.ts");
  const { executeImageOperation, quoteImageOperation } = await vite.ssrLoadModule("/server/image-operations.ts");
  const signal = AbortSignal.timeout(20_000);
  await Promise.all([...calls.values()].map(async (contract) => {
    const operation = imageOperation(contract.path);
    assert.ok(operation?.family, contract.path);
    assert.equal(operation.provider, "ideogram");
    const family = imageFamilies.find(({ name }) => name === operation.family);
    const entry = imageNodeCatalog.find(({ label }) => label === family.name);
    assert.ok(family.models.includes(operation) && entry, contract.path);
    const node = createNode({ ...entry, data: { ...entry.data, operation: contract.path } }, { x: 0, y: 0 });
    const inputs = editableFields(operation);
    assert.deepEqual(ports(node).inputs.filter(({ id }) => !id.includes(":")).map(({ id }) => id),
      inputs.filter(({ id }) => id !== "quality" && id !== "num_images").map(({ id }) => id));
    assert.deepEqual(inputs.map(({ id }) => id), contract.fields.filter(({ id }) => id !== "async").map(({ id }) => id));
    const values = Object.fromEntries(inputs.filter(({ required }) => required).map((field) => [
      field.id, field.choices?.[0] ?? (field.kind === "file" ? file : field.kind === "files" ? [file]
        : field.id === "custom_model_uri" ? "model/test/version/one" : field.id === "colors" ? ["#ffaa33"] : "A poster"),
    ]));
    if (/\/remix\/ideogram-4-[56]$|\/svg\/vectorize\//.test(contract.path)) values.image_asset_identifier = { asset_type: "UPLOAD", asset_id: "test" };
    if (contract.path.includes("/svg/vectorize/")) {
      values.shape_density = "12.5";
      values.color_variety = 6.5;
      const flow = { nodes: [node], edges: [] };
      const preview = withImageResults(flow, flow, flow);
      assert.equal(preview.added, 1);
      assert.equal(preview.flow.edges[0].sourceHandle, "output");
    }
    if (contract.path === "/v2/tool/ghost-mannequin") values.garment_images = [file];
    if (operation.quote) await quoteImageOperation(operation, values, key, signal);
    const accepted = [];
    const outputs = imageResult(operation, await executeImageOperation(operation, values, signal, key, {
      onGeneration: (id) => accepted.push(id),
    }));
    assert.ok(imagePorts(operation).outputs.some(({ id }) => id === "output"));
    assert.ok(outputs.output, contract.path);
    if (contract.path.includes("/svg/vectorize/")) {
      assert.match(outputs.output, /\.svg$/);
      assert.ok(contract.runPayload.some(([id, value]) => id === "shape_density" && value === "12.5"));
    }
    if (contract.path === "/v2/design/layerize/ideogram-3") {
      assert.equal(outputs.layerize_id, contract.id);
      const legacy = { ...outputs };
      delete legacy.layerize_id;
      const restored = frozenImageOutputs({ ...node, data: { ...node.data, enabled: false } }, { [node.id]: legacy });
      assert.equal(restored.layerize_id, contract.id);
      assert.match((await executeImageOperation(imageOperation("/v2/design/html"), { layerize_id: restored.layerize_id }, signal, key)).output, /\.html$/);
    }
    if (contract.path.includes("/describe/")) assert.deepEqual(accepted, []);
    else assert.deepEqual(accepted, [contract.id]);
    if (operation.quote) assert.deepEqual(contract.runPayload, contract.quotePayload, contract.path);
    assert.ok(contract.runPayload, contract.path);
  }));
  const html = imageOperation("/v2/design/html");
  assert.ok(imageNodeCatalog.some(({ data }) => data.operation === html.path));
  assert.ok(imageNodeCatalog.every(({ type, data }) => type !== "workflowNode" && type !== "replaceAudioNode" &&
    data.primitive !== "video" && data.primitive !== "audio" && imageOperation(data.operation)?.provider !== "fal"));
  assert.match((await executeImageOperation(html, { layerize_id: "test-layer" }, signal, key)).output, /\.html$/);
  const expand = imageOperation("/v1/ideogram-v4/magic-prompt");
  const expanded = imageResult(expand, await executeImageOperation(expand, { text_prompt: "A poster" }, signal, key));
  assert.equal(expanded.aspect_ratio, "1x1");
  assert.deepEqual(expanded.json_prompt, structuredPrompt);
  const logos = imageOperation("/v1/layerize-logos");
  const logoResult = imageResult(logos, await executeImageOperation(logos, { design_image: file, reference_images: [file] }, signal, key));
  assert.equal(logoResult.layers.items[0].ref_id, "REF_0");

  const { resolveNodeInputs } = await vite.ssrLoadModule("/src/composer/use-node-inputs.ts");
  const nodes = [
    { id: "text", type: "inputNode", data: { value: "A new poster" } },
    { id: "prompt", type: "ideogramPromptNode", data: {} },
  ];
  const edges = [
    { source: "text", target: "prompt", targetHandle: "prompt" },
    { source: "prompt", sourceHandle: "prompt", target: "generate", targetHandle: "prompt" },
  ];
  const preview = resolveNodeInputs("generate", {}, nodes, edges, {});
  assert.equal(preview.values.prompt, "A new poster");
  assert.deepEqual(preview.unresolved, []);
  assert.deepEqual(resolveNodeInputs("generate", {}, nodes.slice(1), edges, {}).unresolved, ["prompt"]);

  const colorways = imageOperation("/v2/tool/colorways");
  await assert.rejects(quoteImageOperation(colorways, { image: file, colors: ["bad-color"] }, key, signal), /invalid format/);
  const remix = imageOperation("/v2/image/remix/ideogram-4-6");
  await assert.rejects(quoteImageOperation(remix, { image_asset_identifier: { asset_type: "UPLOAD" }, prompt: "Edit" }, key, signal), /needs asset_id/);
  const gen = imageOperation("/v2/image/generate/ideogram-4-6");
  assert.equal(imageMaskBehavior(gen).apiPolarity, "black-change");
  assert.equal(imageMaskBehavior(imageOperation("/v2/image/generate/gpt-image-2")).apiPolarity, "white-change");
  assert.equal(imageMaskBehavior(imageOperation("/v2/image/remove-object/ideogram-1")).apiPolarity, "white-remove");
  assert.equal(imageMaskBehavior(imageOperation("/v2/image/precise-edit/ideogram-4-6")).sourceField, "image");
  await assert.rejects(quoteImageOperation(gen, { mask: file, prompt: "Edit" }, key, signal), /source image/);
  await assert.rejects(quoteImageOperation(gen, { prompt: "Edit", size: "auto_4k", quality: "very_low" }, key, signal), /unavailable/);
  await assert.rejects(quoteImageOperation(gen, { prompt: "Edit", size: "source" }, key, signal), /requires a source image/);
  await assert.rejects(quoteImageOperation(gen, { prompt: "Edit", size: "1024x999" }, key, signal), /supported dimensions/);
  const gen45 = imageOperation("/v2/image/generate/ideogram-4-5");
  await assert.rejects(quoteImageOperation(gen45, { prompt: "A poster", quality: "very_low" }, key, signal), /requires a source image/);
  const gen3 = imageOperation("/v2/image/generate/ideogram-3");
  await assert.rejects(quoteImageOperation(gen3, { prompt: "A poster", style_preset: "art_deco", style_reference_images: [file] }, key, signal), /Choose a style preset/);
  await assert.rejects(quoteImageOperation(gen, { images: Array(6).fill(file), prompt: "Edit" }, key, signal), /number of items/);
  await assert.rejects(quoteImageOperation(gen, { webhook_url: "http://example.com/hook", prompt: "Edit" }, key, signal), /HTTPS/);
  console.log(`Verified frontend ports, backend requests, and mock outputs for ${schema.length} image POST routes and Layerize HTML.`);
} finally {
  globalThis.fetch = originalFetch;
  await vite.close();
}
