import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "vite";
import sharp from "sharp";
import { utils as spreadsheet, write as writeSpreadsheet } from "xlsx";

const png = (background) => sharp({ create: { width: 64, height: 64, channels: 4, background } }).png().toBuffer();
const background = await png("#102030");
const layer = await sharp({ create: { width: 8, height: 8, channels: 4, background: "#fa1220" } }).png().toBuffer();
const mask = await png("#ffffff");
const partialMask = await sharp({ create: { width: 64, height: 64, channels: 4, background: "#000" } })
  .composite([{ input: await sharp({ create: { width: 32, height: 64, channels: 4, background: "#fff" } }).png().toBuffer(),
    left: 0, top: 0 }]).png().toBuffer();
const mismatchedMask = await png("#ffffff").then((bytes) => sharp(bytes).resize(32, 32).png().toBuffer());
const files = new Map([["background", background], ["layer", layer]]);
const upstream = globalThis.fetch;
const calls = { split: 0, generate: 0, edit: 0, layerize: 0, quote: 0, sam: 0, recover: 0, partner: 0 };
let recoveryPolls = 0;
globalThis.fetch = async (input, options) => {
  const url = String(input);
  if (url === "https://fal.run/fal-ai/qwen-image-layered") {
    calls.split++;
    assert.match(JSON.parse(options.body).image_url, /^data:image\/png;base64,/);
    return Response.json({ images: [{ url: "https://v3b.fal.media/layer" }, { url: "https://v3b.fal.media/background" }] });
  }
  if (url === "https://api.ideogram.ai/v2/image/generate/ideogram-4-6") {
    assert.equal(options.headers["Api-Key"], "test-ideogram-key");
    const body = JSON.parse(options.body);
    if (body.prompt === "Recover me") {
      calls.recover++;
      return Response.json({ generation_id: "recover-me" });
    }
    calls.generate++;
    assert.equal(body.size, "2048x2048");
    assert.equal(body.quality, "low");
    assert.equal(body.async, true);
    return Response.json({ generation_id: "mock-generation" });
  }
  if (url === "https://api.ideogram.ai/v2/generations/recover-me") {
    assert.equal(options.method, "GET");
    recoveryPolls++;
    if (recoveryPolls === 1) return new Response(null, { status: 502 });
    return Response.json({ status: "completed", data: [{ url: "https://ideogram.ai/background" }] });
  }
  if (url === "https://api.ideogram.ai/v2/image/generate/ideogram-4-6?dry_run=true") {
    calls.quote++;
    if (options.body instanceof FormData) {
      if (options.body.get("prompt") === "Use the label from source image 1") {
        assert.equal(options.body.getAll("images").length, 1);
        return Response.json({ object: "price_quote", usd_micros: 60000, qualifier: "exact" });
      }
      assert.equal(options.body.get("prompt"), "Provider error");
      return Response.json({ error: "mask dimensions are invalid", reject_reason: "feature_limit" }, { status: 400 });
    }
    assert.deepEqual(JSON.parse(options.body), { prompt: "Test quote", quality: "low", async: true });
    return Response.json({ object: "price_quote", usd_micros: 60000, qualifier: "exact" });
  }
  if (url === "https://api.ideogram.ai/v2/image/generate/gpt-image-2?dry_run=true") {
    calls.quote++;
    assert.ok(options.body instanceof FormData);
    const uploaded = Buffer.from(await options.body.get("mask").arrayBuffer());
    const { data } = await sharp(uploaded).toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
    assert.equal(data[0], 255, "GPT Image receives white for user-selected white");
    assert.equal(data[63], 0, "GPT Image receives black for unselected black");
    return Response.json({ object: "price_quote", usd_micros: 100000, qualifier: "estimate", upper_bound_usd_micros: 120000 });
  }
  if (url === "https://api.ideogram.ai/v2/svg/generate/gpt-image-2-6-flare") {
    calls.partner++;
    assert.deepEqual(options.headers, { "Api-Key": "test-ideogram-key", "Content-Type": "application/json" });
    assert.deepEqual(JSON.parse(options.body), { prompt: "Two logos", num_images: 2 });
    return Response.json({ generation_id: "mock-svgs" });
  }
  if (url === "https://api.ideogram.ai/v2/generations/mock-svgs") {
    return Response.json({ status: "completed", data: [
      { url: "https://ideogram.ai/first.svg" }, { url: "https://ideogram.ai/second.svg" },
    ] });
  }
  if (url.endsWith(".svg") && url.startsWith("https://ideogram.ai/")) {
    const color = url.endsWith("first.svg") ? "#fff" : "#000";
    return new Response(`<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1" fill="${color}"/></svg>`);
  }
  if (url === "https://fal.run/fal-ai/sam-3/image") {
    calls.sam++;
    assert.deepEqual(JSON.parse(options.body).point_prompts, [{ x: 16, y: 32, label: 1 }]);
    return Response.json({ masks: [{ url: "https://v3b.fal.media/mask" }] });
  }
  if (url === "https://api.ideogram.ai/v2/design/html/detected-design") {
    assert.equal(options.headers["Api-Key"], "test-ideogram-key");
    return new Response("<!doctype html><html><body>Layerized text</body></html>", { headers: { "Content-Type": "text/html" } });
  }
  if (url === "https://api.ideogram.ai/v2/generations/mock-generation") {
    return Response.json({ status: "completed", data: [{ url: "https://ideogram.ai/background", seed: 42 }] });
  }
  if (url === "https://api.ideogram.ai/v2/image/precise-edit/ideogram-4-6") {
    calls.edit++;
    assert.ok(options.body instanceof FormData);
    assert.equal(options.body.get("prompt"), "Replace the backdrop");
    const uploaded = Buffer.from(await options.body.get("mask").arrayBuffer());
    const { data } = await sharp(uploaded).toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
    assert.equal(data[0], 0, "Ideogram receives black for user-selected white");
    assert.equal(data[63], 255, "Ideogram receives white for unselected black");
    return Response.json({ data: [{ url: "https://ideogram.ai/background" }] });
  }
  if (url === "https://api.ideogram.ai/v2/design/layerize/ideogram-3") {
    calls.layerize++;
    assert.ok(options.body.get("image") instanceof Blob);
    return Response.json({ data: [{ base_image_url: "https://ideogram.ai/background", layered_asset_id: "detected-design", document: {
      text_blocks: [{ text: "Hello", x: 5, y: 5, font_size: 10, width: 45, height: 15 }],
    } }] });
  }
  if (/^https:\/\/(ideogram\.ai|v3b\.fal\.media)\//.test(url)) {
    return new Response(files.get(new URL(url).pathname.slice(1)), { headers: { "Content-Type": "image/png" } });
  }
  if (!url.startsWith("http://127.0.0.1:")) throw new Error("Unexpected upstream request: " + url);
  return upstream(input, options);
};

process.env.FAL_KEY = "test-fal-key";
const vite = await createServer({ server: { host: "127.0.0.1", port: 5689, strictPort: true, hmr: false } });
try {
  await vite.listen();
  const base = "http://127.0.0.1:5689";
  async function upload(file) {
    const response = await fetch(base + "/api/composer/assets/", {
      method: "POST", headers: { "X-Playground-Upload": "1", "Content-Type": "image/png" }, body: file,
    });
    assert.equal(response.status, 201);
    return (await response.json()).url;
  }
  const image = await upload(background);
  const imageMask = await upload(partialMask);
  const wrongSizeMask = await upload(mismatchedMask);
  files.set("mask", mask);
  const owner = crypto.randomUUID();
  async function call(action, data = {}) {
    const response = await fetch(base + "/api/composer/jobs", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ owner, action, ...data }),
    });
    const json = await response.json();
    assert.equal(response.status, 200, JSON.stringify(json));
    return json;
  }
  const { scopeFlow } = await vite.ssrLoadModule("/src/composer/graph.ts");
  const { connectionType, enabledCircuit, executeGraph, queuedCircuit, withImageResults } = await vite.ssrLoadModule("/src/composer/graph.ts");
  const generate = { id: "generate-proof", type: "imageOperationNode", position: { x: 0, y: 0 },
    data: { operation: "/v2/image/generate/ideogram-4-6", inputs: { prompt: "First prompt" } } };
  const result = { id: "preview-proof", type: "outputNode", position: { x: 0, y: 0 }, data: {} };
  const edit = { id: "edit-proof", type: "imageOperationNode", position: { x: 0, y: 0 },
    data: { operation: "/v2/image/precise-edit/ideogram-4-6", inputs: { prompt: "Edit next" }, reuse: false } };
  const proofNodes = [generate, result, edit];
  const previewSource = { ...generate, data: { ...generate.data, inputs: { prompt: "Three results", num_images: 3 } } };
  const previewFlow = { nodes: [previewSource, edit], edges: [{
    id: "edit-wire", source: previewSource.id, sourceHandle: "output", target: edit.id, targetHandle: "image",
  }] };
  const prepared = withImageResults(previewFlow, previewFlow, previewFlow);
  assert.equal(prepared.added, 4);
  assert.deepEqual(prepared.work.edges.filter((edge) => edge.source === previewSource.id)
    .map((edge) => edge.sourceHandle), ["output", "output", "image:2", "image:3"]);
  assert.equal(withImageResults(prepared.flow, prepared.flow, prepared.flow).added, 0);
  const scopedPreview = { nodes: [previewSource], edges: [] };
  const rerun = withImageResults(prepared.flow, scopedPreview, prepared.flow);
  assert.equal(rerun.work.nodes.length, 4);
  assert.equal(rerun.work.nodes.some((node) => node.id === edit.id), false);
  const secondResult = rerun.work.edges.find((edge) => edge.sourceHandle === "image:2").target;
  const displayed = {};
  assert.equal(await executeGraph(rerun.work.nodes, rerun.work.edges,
    async () => ({ output: image, images: [image, wrongSizeMask, image] }), new AbortController().signal,
    (id, state) => { if (state.status === "done") displayed[id] = state.value; }), 0);
  assert.equal(displayed[secondResult], wrongSizeMask);
  assert.equal(await executeGraph(rerun.work.nodes, rerun.work.edges,
    async () => ({ output: wrongSizeMask, images: [wrongSizeMask, image, wrongSizeMask] }), new AbortController().signal,
    (id, state) => { if (state.status === "done") displayed[id] = state.value; }), 0);
  assert.equal(displayed[secondResult], image);
  assert.equal(await executeGraph(rerun.work.nodes, rerun.work.edges,
    async () => ({ output: image, images: [image] }), new AbortController().signal, () => {}), 0);
  const proofEdges = [
    { id: "batch-to-result", source: generate.id, sourceHandle: "images", target: result.id, targetHandle: "input" },
    { id: "result-to-edit", source: result.id, sourceHandle: "output", target: edit.id, targetHandle: "image" },
    { id: "reference-one", source: generate.id, sourceHandle: "image:2", target: edit.id, targetHandle: "reference_images" },
    { id: "reference-two", source: result.id, sourceHandle: "output", target: edit.id, targetHandle: "reference_images:2" },
  ];
  const batchResultFlow = { nodes: [previewSource, result], edges: [proofEdges[0]] };
  assert.equal(withImageResults(batchResultFlow, scopedPreview, batchResultFlow).added, 0);
  assert.equal(connectionType(proofNodes, proofEdges, proofEdges[1]), "images");
  assert.equal(connectionType(proofNodes, proofEdges, { ...proofEdges[1], targetHandle: "reference_images" }), "images");
  const { parseFlow } = await vite.ssrLoadModule("/src/composer/flow-file.ts");
  assert.equal(parseFlow(JSON.stringify({ title: "Connection test", nodes: proofNodes, edges: [...proofEdges].reverse() })).edges.length, 4);
  let generations = 0;
  async function proofRun(previous) {
    const states = {};
    const failed = await executeGraph(proofNodes, proofEdges, async (workflow, inputs) => {
      if (workflow.operation === generate.data.operation) generations++;
      else {
        assert.equal(inputs.image, image);
        assert.deepEqual(inputs.reference_images, [wrongSizeMask, image, wrongSizeMask]);
      }
      return { output: image, images: [image, wrongSizeMask] };
    }, new AbortController().signal, (id, state) => { states[id] = state; }, undefined, previous);
    assert.equal(failed, 0);
    return states;
  }
  const savedResult = await proofRun();
  generate.data.inputs.prompt = "Changed prompt";
  generate.data.pinResult = true;
  generate.data.enabled = false;
  const inactiveCircuit = enabledCircuit({ nodes: proofNodes, edges: proofEdges });
  assert.equal(inactiveCircuit.nodes.includes(generate), false);
  assert.equal(inactiveCircuit.edges.some((edge) => edge.source === generate.id), false);
  await executeGraph(proofNodes, proofEdges, async (workflow, inputs) => {
    assert.equal(workflow.operation, edit.data.operation);
    assert.equal(inputs.image, undefined);
    assert.equal(inputs.reference_images, undefined);
    return { output: image };
  }, new AbortController().signal, () => {}, undefined, savedResult);
  assert.equal(generations, 1);
  const frozen = { [generate.id]: savedResult[generate.id].cache.outputs };
  const queued = queuedCircuit({ nodes: proofNodes, edges: proofEdges });
  assert.deepEqual(queued.edges, proofEdges, "Queued runs preserve wires for images that finish before execution.");
  assert.deepEqual(enabledCircuit(queued), inactiveCircuit);
  const frozenCircuit = enabledCircuit(queued, frozen);
  const { resolveNodeInputs } = await vite.ssrLoadModule("/src/composer/use-node-inputs.ts");
  assert.deepEqual(resolveNodeInputs(result.id, undefined, proofNodes, proofEdges, {}, frozen).values.input, [image, wrongSizeMask]);
  assert.deepEqual(resolveNodeInputs(edit.id, edit.data.inputs, proofNodes, proofEdges, {}, frozen).values.reference_images,
    [wrongSizeMask, image, wrongSizeMask]);
  assert.equal(await executeGraph(frozenCircuit.nodes, frozenCircuit.edges, async (workflow, inputs) => {
    assert.equal(workflow.operation, edit.data.operation);
    assert.equal(inputs.image, image);
    assert.deepEqual(inputs.reference_images, [wrongSizeMask, image, wrongSizeMask]);
    return { output: image };
  }, new AbortController().signal, (id) => assert.notEqual(id, generate.id), undefined, {}, frozen), 0);
  assert.equal(withImageResults(frozenCircuit, frozenCircuit, frozenCircuit).flow.edges
    .filter((edge) => edge.source === generate.id).length, 2);
  const uploadNode = { ...result, id: "batch-upload", type: "inputNode", data: { primitive: "image", value: imageMask } };
  const mix = { ...result, id: "mix", type: "combineImagesNode", data: {} };
  const remix = { ...edit, id: "batch-edit", data: { ...edit.data, inputs: { prompt: "Use the batch" } } };
  const variation = { ...previewSource, id: "batch-variation", data: {
    ...previewSource.data, inputs: { prompt: "Make a variation" },
  } };
  const empty = { ...result, id: "empty-review" };
  const mixedNodes = [generate, uploadNode, mix, remix, variation, empty];
  const mixedEdges = [
    { id: "batch-second-slot", source: mix.id, sourceHandle: "output", target: remix.id, targetHandle: "reference_images:2" },
    { id: "upload-to-mix", source: uploadNode.id, sourceHandle: "output", target: mix.id, targetHandle: "in2" },
    { id: "rolled-batch-to-mix", source: generate.id, sourceHandle: "images", target: mix.id, targetHandle: "in1" },
    { id: "batch-first-slot", source: generate.id, sourceHandle: "image:2", target: remix.id, targetHandle: "reference_images" },
    { id: "upload-to-edit", source: uploadNode.id, sourceHandle: "output", target: remix.id, targetHandle: "image" },
    { id: "batch-to-variation", source: mix.id, sourceHandle: "output", target: variation.id, targetHandle: "images" },
  ];
  const mixExpected = [image, wrongSizeMask, imageMask];
  const editExpected = [wrongSizeMask, ...mixExpected];
  assert.deepEqual(resolveNodeInputs(remix.id, remix.data.inputs, mixedNodes, mixedEdges, {}, frozen).values.reference_images, editExpected);
  const actualPrompts = [];
  assert.equal(await executeGraph(mixedNodes, mixedEdges, async (_workflow, inputs) => {
    actualPrompts.push(inputs.prompt);
    if (inputs.prompt === "Use the batch") {
      assert.equal(inputs.image, imageMask);
      assert.deepEqual(inputs.reference_images, editExpected);
    } else {
      assert.equal(inputs.prompt, "Make a variation");
      assert.deepEqual(inputs.images, mixExpected);
    }
    return { output: image };
  }, new AbortController().signal, () => {}, undefined, {}, frozen), 0);
  assert.deepEqual(actualPrompts.sort(), ["Make a variation", "Use the batch"]);
  assert.deepEqual(resolveNodeInputs(remix.id, remix.data.inputs, mixedNodes,
    mixedEdges.filter((edge) => edge.id !== "batch-first-slot"), {}, frozen).values.reference_images, mixExpected);
  const sourceWithoutImage = { ...frozen, [generate.id]: { output: image } };
  const [batchWire, editWire] = proofEdges;
  const preview = { ...result, data: { savedOutput: image } };
  const editWithFallback = { ...edit, data: { ...edit.data, inputs: { ...edit.data.inputs, image } } };
  const pipeline = { nodes: [generate, preview, editWithFallback], edges: [batchWire, editWire] };
  const wireErrors = [];
  assert.equal(await executeGraph(pipeline.nodes, pipeline.edges,
    async () => assert.fail("A missing connected output must not fall back to an embedded image."),
    new AbortController().signal, (_id, state) => { if (state.status === "error") wireErrors.push(state.message); },
    undefined, {}, sourceWithoutImage), 1);
  assert.deepEqual(wireErrors, ["No output reached the connected image input."]);
  assert.equal(resolveNodeInputs(edit.id, editWithFallback.data.inputs, pipeline.nodes, pipeline.edges, {}, sourceWithoutImage).values.image, undefined);
  generate.data.pinResult = false;
  generate.data.enabled = true;
  generate.data.reuse = false;
  await proofRun(savedResult);
  assert.equal(generations, 2);
  const freezeQueueDir = await mkdtemp(join(tmpdir(), "ideogram-frozen-queue-"));
  try {
    const { createComposerJobs } = await vite.ssrLoadModule("/server/composer-jobs.ts");
    const queueCalls = [];
    let finishGeneration;
    let failGeneration = false;
    const generating = new Promise((resolve) => { finishGeneration = resolve; });
    const request = createComposerJobs(async (workflow, inputs) => {
      queueCalls.push(workflow.operation);
      if (workflow.operation === generate.data.operation) {
        if (failGeneration) throw new Error("Mock generation failure");
        return generating;
      }
      assert.equal(inputs.image, image);
      assert.deepEqual(inputs.reference_images, [wrongSizeMask, image, wrongSizeMask]);
      return { output: image };
    }, freezeQueueDir);
    const enqueue = (flow) => request({ owner, action: "enqueue", id: crypto.randomUUID(), flowId: "queued-frozen-test",
      flow: { title: "Queued reuse", ...flow } });
    enqueue({ nodes: [generate], edges: [] });
    const secondRun = enqueue(queuedCircuit({ nodes: [
      { ...generate, data: { ...generate.data, enabled: false } }, result, edit,
    ], edges: proofEdges }));
    assert.equal(secondRun.waiting.length, 1);
    const [waiting] = secondRun.waiting;
    finishGeneration({ output: image, images: [image, wrongSizeMask] });
    let summary;
    for (let i = 0; i < 80 && !summary; i++) {
      await delay(25);
      summary = request({ owner, action: "list" }).history.find((entry) => entry.id === waiting.id);
    }
    assert.equal(summary?.outcome, "Workflow completed successfully");
    assert.deepEqual(queueCalls, [generate.data.operation, edit.data.operation]);
    failGeneration = true;
    enqueue({ nodes: [generate], edges: [] });
    for (let i = 0; i < 80 && request({ owner, action: "list" }).current; i++) await delay(25);
    const failedRun = request({ owner, action: "list" });
    assert.equal(failedRun.results["queued-frozen-test"][generate.id].status, "error");
    assert.equal(failedRun.savedImages["queued-frozen-test"][generate.id].output, image);
    request({ owner, action: "archive" });
    const reloaded = createComposerJobs(() => assert.fail("Listing persisted results cannot invoke the provider."), freezeQueueDir);
    assert.equal(reloaded({ owner, action: "list" }).savedImages["queued-frozen-test"][generate.id].output, image);
  } finally {
    await rm(freezeQueueDir, { recursive: true, force: true });
  }
  const staleNode = { ...edit, data: { ...edit.data, editSource: wrongSizeMask, inputs: { prompt: "Edit next", image, mask: imageMask } } };
  const failures = [];
  assert.equal(await executeGraph([staleNode], [], async () => assert.fail("A stale mask must never reach the provider"),
    new AbortController().signal, (_id, state) => { if (state.status === "error") failures.push(state.message); }), 1);
  assert.match(failures[0], /source image changed/);
  const scope = {
    nodes: ["a", "b", "c", "d", "unrelated"].map((id) => ({ id })),
    edges: [{ source: "a", target: "b" }, { source: "b", target: "d" }, { source: "c", target: "d" }],
  };
  assert.deepEqual(scopeFlow(scope, "b", false).nodes.map(({ id }) => id), ["a", "b"]);
  assert.deepEqual(scopeFlow(scope, "b", true).nodes.map(({ id }) => id), ["a", "b", "c", "d"]);
  const quoteReference = (prompt) => fetch(base + "/api/composer/quote", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "/v2/image/generate/ideogram-4-6", ideogramApiKey: "test-ideogram-key", inputs: { prompt, images: [image] } }),
  });
  assert.equal((await quoteReference("Use the label from @img_1")).status, 200);
  const inactiveReference = await quoteReference("Use the label from @img_2");
  assert.equal(inactiveReference.status, 400);
  assert.match((await inactiveReference.json()).error, /no active source image/);
  const { newLayerWorkflow } = await vite.ssrLoadModule("/src/composer/image-flow.ts");
  const { importImageBatch, importBatchFile } = await vite.ssrLoadModule("/src/composer/image-batch.ts");
  const batch = importImageBatch('prompt,model,num_images\r\n"Two, ""quoted"" lines",4.6,2\r\nSecond,3.0,1', "Batch");
  assert.equal(batch.nodes[0].data.inputs.prompt, 'Two, "quoted" lines');
  assert.equal(batch.nodes[1].data.operation, "/v2/image/generate/ideogram-3");
  assert.throws(() => importImageBatch("prompt,num_images\nSecond,5", "Batch"), /row 2/);
  const workbook = spreadsheet.book_new();
  spreadsheet.book_append_sheet(workbook, spreadsheet.aoa_to_sheet([
    ["prompt", "seed_number", "aspect_ratio", "style", "color_palette"], ["Design a sign", 123, "square", "design", "#abc #12abcd"],
  ]), "Prompts");
  for (const [extension, bookType] of [["xls", "biff8"], ["xlsx", "xlsx"], ["ods", "ods"]]) {
    const file = new File([writeSpreadsheet(workbook, { bookType, type: "array" })], `campaign.${extension}`);
    const imported = await importBatchFile(file);
    assert.equal(imported.nodes[0].data.operation, "/v2/image/generate/ideogram-3");
    assert.deepEqual(imported.nodes[0].data.inputs, {
      prompt: "Design a sign", seed: 123, aspect_ratio: "1x1", style_type: "design",
      num_images: 4, color_palette: { members: [{ color_hex: "#abc" }, { color_hex: "#12abcd" }] },
    });
  }
  const quote = await fetch(base + "/api/composer/quote", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      operation: "/v2/image/generate/ideogram-4-6", ideogramApiKey: "test-ideogram-key", inputs: { prompt: "Test quote", quality: "low" },
    }),
  });
  assert.equal(quote.status, 200);
  assert.equal((await quote.json()).quote.usd_micros, 60000);
  assert.equal(calls.quote, 2);
  const gptQuote = await fetch(base + "/api/composer/quote", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      operation: "/v2/image/generate/gpt-image-2", ideogramApiKey: "test-ideogram-key",
      inputs: { prompt: "Edit the object", images: [image], mask: imageMask },
    }),
  });
  assert.equal(gptQuote.status, 200);
  assert.equal((await gptQuote.json()).quote.upper_bound_usd_micros, 120000);
  const providerError = await fetch(base + "/api/composer/quote", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      operation: "/v2/image/generate/ideogram-4-6", ideogramApiKey: "test-ideogram-key",
      inputs: { prompt: "Provider error", images: [image], mask: imageMask },
    }),
  });
  assert.equal(providerError.status, 400);
  assert.match((await providerError.json()).error, /mask dimensions are invalid.*HTTP 400/);
  const wrongSize = await fetch(base + "/api/composer/quote", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      operation: "/v2/image/generate/ideogram-4-6", ideogramApiKey: "test-ideogram-key",
      inputs: { prompt: "Edit the object", images: [image], mask: wrongSizeMask },
    }),
  });
  assert.equal(wrongSize.status, 400);
  assert.match((await wrongSize.json()).error, /must match the source image dimensions/);
  for (const [inputs, expected] of [
    [{ mask: await upload(mask) }, /selected and unselected/],
    [{ context_window: "0,0,256,256" }, /fit inside/],
    [{ mask: imageMask, reference_images: [image, image, image, image] }, /at most three/],
  ]) {
    const invalidEdit = await fetch(base + "/api/composer/quote", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        operation: "/v2/image/precise-edit/ideogram-4-6", ideogramApiKey: "test-ideogram-key", inputs: {
          prompt: "Replace the backdrop", image, ...inputs,
        },
      }),
    });
    assert.equal(invalidEdit.status, 400);
    assert.match((await invalidEdit.json()).error, expected);
  }
  const flow = newLayerWorkflow();
  flow.nodes.find((node) => node.id === "source").data.value = image;
  for (const id of ["studio", "market"]) flow.nodes.find((node) => node.id === id).data.inputs.quality = "low";
  async function run() {
    const id = crypto.randomUUID();
    await call("enqueue", { id, flowId: "test-image-flow", flow, context: { ideogramApiKey: "test-ideogram-key" } });
    for (let attempt = 0; attempt < 140; attempt++) {
      const result = await call("list");
      const summary = result.history.find((entry) => entry.id === id);
      if (summary) {
        assert.equal(summary.outcome, "Workflow completed successfully", JSON.stringify(summary.nodes));
        return result.results["test-image-flow"];
      }
      await delay(45);
    }
    assert.fail("Workflow did not finish.");
  }
  const first = await run();
  assert.equal(first.split.value.length, 2);
  assert.equal(first.pick.value, first.split.value[0]);
  assert.equal(calls.split, 1);
  assert.equal(calls.generate, 2);
  flow.nodes.find((node) => node.id === "headline").data.value = "REVISED";
  const second = await run();
  assert.equal(calls.split, 2);
  assert.equal(calls.generate, 4);
  assert.equal(second.split.reused, undefined);
  assert.notEqual(first["compose-a"].value, second["compose-a"].value);
  assert.notEqual(first["compose-b"].value, second["compose-b"].value);
  const composed = Buffer.from(await (await fetch(base + second["compose-a"].value)).arrayBuffer());
  const pixel = await sharp(composed).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
  assert.deepEqual([...pixel], [250, 18, 32, 255]);

  for (const [id, path, inputs] of [
    ["edit", "/v2/image/precise-edit/ideogram-4-6", { image, mask: imageMask, prompt: "Replace the backdrop" }],
    ["extract", "/v2/design/layerize/ideogram-3", { image }],
  ]) flow.nodes.push({ id, type: "imageOperationNode", position: { x: 0, y: 0 }, data: { operation: path, inputs } });
  const third = await run();
  assert.equal(calls.edit, 1);
  assert.equal(calls.layerize, 1);
  assert.equal(third.extract.value, image);
  assert.equal(third.edit.value[0], image);
  assert.deepEqual(third.edit.replay, {
    operation: "/v2/image/precise-edit/ideogram-4-6",
    inputs: { image, mask: imageMask, prompt: "Replace the backdrop" },
  });
  flow.nodes.push(
    { id: "select", type: "imageOperationNode", position: { x: 1, y: 0 }, data: {
      operation: "fal:select", inputs: { image, x_percent: 25, y_percent: 50 },
    } },
    { id: "html", type: "imageOperationNode", position: { x: 2, y: 0 }, data: { operation: "/v2/design/html" } },
    { id: "vectors", type: "imageOperationNode", position: { x: 4, y: 0 }, data: {
      operation: "/v2/svg/generate/gpt-image-2-6-flare", inputs: { prompt: "Two logos", num_images: 2 },
    } },
  );
  flow.edges.push({ id: "layerize-html", source: "extract", sourceHandle: "layerize_id", target: "html", targetHandle: "layerize_id" });
  flow.nodes.find((node) => node.id === "compose-a").data.inputs.layout = { layers: [
    { id: "moved", name: "Image", kind: "image", source: await upload(layer), x: 50, y: 50, width: 12.5, height: 12.5, opacity: 100, fit: "contain" },
  ] };
  const studio = flow.nodes.find((node) => node.id === "studio");
  studio.data.enabled = false;
  studio.data.inputs.prompt = "A change for the next generation";
  const downstream = flow.nodes.find((node) => node.id === "edit");
  downstream.data.reuse = false;
  delete downstream.data.inputs.image;
  flow.nodes.push({ id: "saved-preview", type: "outputNode", position: { x: 5, y: 0 }, data: {} });
  flow.edges.push(
    { id: "saved-preview-edge", source: "studio", sourceHandle: "output", target: "saved-preview", targetHandle: "input" },
    { id: "saved-edit-edge", source: "saved-preview", sourceHandle: "output", target: "edit", targetHandle: "image" },
  );
  const fourth = await run();
  assert.equal(fourth["saved-preview"].value, image);
  assert.equal(fourth.edit.value[0], image);
  assert.equal(calls.generate, 7);
  assert.equal(calls.edit, 2);
  assert.equal(calls.sam, 1);
  assert.equal(calls.partner, 1);
  assert.equal(fourth.vectors.ports.files.length, 2);
  assert.equal(new Set(fourth.vectors.value).size, 2);
  const html = await fetch(base + fourth.html.value);
  assert.match(html.headers.get("content-disposition"), /^attachment/);
  assert.match(await html.text(), /Layerized text/);
  const moved = Buffer.from(await (await fetch(base + fourth["compose-a"].value)).arrayBuffer());
  assert.deepEqual([...await sharp(moved).extract({ left: 32, top: 32, width: 1, height: 1 }).raw().toBuffer()], [250, 18, 32, 255]);
  assert.deepEqual([...await sharp(moved).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer()], [16, 32, 48, 255]);

  const versionBackground = await upload(layer);
  const renderVersion = await fetch(base + "/api/composer/run", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "local:compose", inputs: { background: image,
      layout: { background: versionBackground, layers: [] } } }),
  });
  assert.equal(renderVersion.status, 200);
  const renderedVersion = await fetch(base + (await renderVersion.json()).value.output);
  const version = await sharp(Buffer.from(await renderedVersion.arrayBuffer())).metadata();
  assert.deepEqual([version.width, version.height], [8, 8]);

  const exportImage = await fetch(base + "/api/composer/run", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operation: "local:export-image", inputs: { image, format: "webp", width: 32 } }),
  });
  assert.equal(exportImage.status, 200);
  const exportedImage = await fetch(base + (await exportImage.json()).value.output);
  assert.equal(exportedImage.headers.get("content-type"), "image/webp");
  assert.equal((await sharp(Buffer.from(await exportedImage.arrayBuffer())).metadata()).width, 32);

  const recoveredId = crypto.randomUUID();
  const recoverFlow = { title: "Recovery check", edges: [], nodes: [
    { id: "recover", type: "imageOperationNode", position: { x: 0, y: 0 }, data: {
      operation: "/v2/image/generate/ideogram-4-6", inputs: { prompt: "Recover me" },
    } },
  ] };
  await call("enqueue", { id: recoveredId, flowId: "recovery-flow", flow: recoverFlow, context: { ideogramApiKey: "test-ideogram-key" } });
  for (let i = 0; i < 100 && !(await call("list")).recoverable.some((job) => job.id === recoveredId); i++) await delay(50);
  assert.ok((await call("list")).recoverable.some((job) => job.id === recoveredId));
  await call("recover", { id: recoveredId, context: { ideogramApiKey: "test-ideogram-key" } });
  for (let i = 0; i < 100 && !(await call("list")).history.some((job) => job.id === recoveredId); i++) await delay(50);
  assert.equal((await call("list")).history.find((job) => job.id === recoveredId)?.outcome, "Workflow completed successfully");
  assert.equal(calls.recover, 1);
  assert.equal(recoveryPolls, 2);

  const { createComposerJobs } = await vite.ssrLoadModule("/server/composer-jobs.ts");
  const queueDirectory = await mkdtemp(join(tmpdir(), "ideogram-queue-test-"));
  try {
    const id = crypto.randomUUID();
    const context = { ideogramApiKey: "test-ideogram-key" };
    const restartFlow = structuredClone(recoverFlow);
    restartFlow.nodes[0].data.reuse = false;
    let accepted;
    const checkpoint = new Promise((resolve) => { accepted = resolve; });
    const firstQueue = createComposerJobs(async (_workflow, _inputs, _signal, runContext) => {
      assert.equal(runContext.generationId, undefined);
      runContext.onGeneration("restart-generation");
      accepted();
      return new Promise(() => {});
    }, queueDirectory);
    firstQueue({ owner, action: "enqueue", id, flowId: `studio-${id}`, flow: restartFlow, context });
    await Promise.race([checkpoint, delay(1_000).then(() => assert.fail("No persisted checkpoint."))]);
    const onDisk = await readFile(join(queueDirectory, `${owner}.json`), "utf8");
    assert.match(onDisk, /restart-generation/);
    assert.doesNotMatch(onDisk, /test-ideogram-key/);

    let pollAttempts = 0;
    const reopened = createComposerJobs(async (_workflow, _inputs, _signal, runContext) => {
      assert.equal(runContext.generationId, "restart-generation");
      assert.equal(runContext.ideogramApiKey, context.ideogramApiKey);
      pollAttempts++;
      return { output: image, images: [image] };
    }, queueDirectory);
    const queue = (action, data = {}) => reopened({ owner, action, ...data });
    assert.equal(queue("list").recoverable[0].id, id);
    queue("recover", { id, context });
    for (let i = 0; i < 100 && !queue("list").history.length; i++) await delay(10);
    assert.equal(queue("list").history[0]?.outcome, "Workflow completed successfully");
    assert.equal(queue("studio", { id }).results[`studio-${id}`].recover.value[0], image);
    queue("archive", { id });
    assert.equal(queue("studio", { id }).history[0]?.id, id);
    assert.equal(pollAttempts, 1);
  } finally {
    await rm(queueDirectory, { recursive: true, force: true });
  }
  console.log("Image workflow passed: layers, masks, HTML and WebP, quotes, CSV/XLS/XLSX/ODS, and recovery after polling failure and restart.");
} finally {
  globalThis.fetch = upstream;
  await vite.close();
}
