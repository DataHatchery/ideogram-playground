# Ideogram Playground · Local edition

A visual workflow editor for Ideogram. Connect prompts, reference images,
generation, editing, and compositing nodes on a reusable canvas.

## Run locally

Use Node.js 22 (22.12 or later) and pnpm 9.

```bash
git clone https://github.com/DataHatchery/ideogram-playground.git
cd ideogram-playground
pnpm install --frozen-lockfile
pnpm dev
```

Open the local URL printed in the terminal, usually
`http://localhost:5173`. Keep the terminal running while you use the app. You
can build and run the starter prompt workflow immediately.

To generate or edit with Ideogram, create an API key in
[Ideogram API settings](https://ideogram.ai/platform). In the Playground, click
the key icon in the sidebar, paste your key, and save it. Add a **Generate
Image** node, enter a prompt, and click **Run**. Ideogram bills generation to
the key's workspace.

The browser saves your flows and API key for that local URL. The Node process
on your machine runs the queue and keeps uploads and results under
`~/.ideogram-playground/`. Provider operations send the key and required inputs
to Ideogram. Use **Export Flow + Media** to keep a portable copy of a workflow
and its referenced assets.

## Composer

- Searchable node picker for Ideogram image operations, compositing, inputs,
  combine nodes, comments, and results.
- Typed connections and dependency-ordered execution. The starter flow produces
  a copyable prompt recipe locally.
- Local flow tabs, rename, duplicate, delete, JSON import/export, context menus,
  copy/paste, and undo/redo.
- Runs use a local server queue. Reloading or closing the tab leaves the server
  running jobs. Reopening in the same browser restores results and history.
  The Queue can recover accepted Ideogram jobs using their recorded generation
  IDs. Jobs without a recorded ID require a new run.
- Copy a flow link from the Flows panel. The recipient opens a separate copy.
  New image uploads and provider results are local workspace assets, so flow
  links and JSON exports carry their references and need the same asset store.

## Preview the production build locally

```bash
pnpm build
pnpm preview
```

Open the preview URL printed in the terminal. The local provider and queue
routes also work in preview. If it opens on a different port, the browser uses
separate local storage for that URL.

## Optional local key setup

For a single-user local setup, you can also set `IDEOGRAM_API_KEY` in
`.env.local` and restart `pnpm dev`. Keep that file out of Git.

## Workspace and backups

This edition is designed for a single-user workspace on your machine. Use
**Export Flow + Media** and **Import JSON** to move a workflow and its input
files between installations. Use **Export Results ZIP** for completed images.

## Image workflows

The image picker groups Ideogram operations by task. Select a model within an
operation to see its fields and compatible ports. New image nodes accept local
PNG, JPEG and WebP uploads. Generate, editing, text extraction, SVG and
commerce operations share the checked-in Ideogram v2 capability snapshot.
Partner models listed in these node menus use the Ideogram API and key.
On Generate nodes, type `@` to mention an attached source image or attach one
from the Library. Mentions are translated into positional natural language
in the provider request. Model switches retain inactive attachments locally.

The optional AI layer splitter and Magic Wand require `FAL_KEY` in `.env.local`.
Open **Flows → New Layer Workflow** to connect a single split and shared
headline to two compositions. Upload a flat image, run, select a layer from
the picker, and run again. Provider nodes reuse successful results when their
inputs match. Turn that option off on a node to request a fresh generation.
Compose uses local image processing. The default foreground scale is 100%.
Open its layer editor to move, reorder, resize, crop, and style independent
image and text layers. Upload or choose a library image directly in the editor
to add a layer or replace the selected image. Connect Extract Text Layers' Text blocks to import
positioned editable text.
Duplicate layouts in the editor's version strip and compare two versions
side by side. Saving the layout selects the version used on the next run. Lock an image or
text layer, select **Canvas**, and choose **Edit background**. Locked assets
and text are snapshotted and kept as editable layers above the new background.
Select multiple layers with Shift-click to move their unlocked layers
together. Studio provides undo and redo, zoom, and a pan mode.

**Images** in the sidebar opens the local library of uploads and workflow
results. Favorite images, group them in collections, and reuse them with
**Browse library** on an image field. Use a collection to keep style
references together. Create a saved character with one reference image and
an optional preservation mask, then pick it on an Ideogram 3.0 Character
node.

Use **Edit area** or **Edit image** on an uploaded image in the Library, a
raster image node, or a generated result to open the full-screen Image Editor
on a new Precise Edit node. It follows Ideogram's edit flow: describe the
change beside the image, then use Brush, Erase, Rectangle, Lasso, or the
optional Magic Wand to constrain it. Done attaches the selection; choosing
Use whole image leaves the mask empty for a global edit. The adapter translates
mask polarity for the chosen Ideogram model. Upload controls show a thumbnail,
ready state, replacement, removal, and drag-and-drop support. Drop PNG, JPEG,
or WebP files on the workflow canvas to create Image Input nodes at that point.

Node headers and **Run** quote supported Ideogram requests automatically. The
total excludes matching cached outputs. A partial total marks inputs or
prices that are pending. Right-click a node to run it with its dependencies
or run its downstream branch.

Use **Flows → Import Image Batch** to build a graph from up to 500 prompt rows
in a CSV, XLS, XLSX, or ODS file. Spreadsheet import reads the first sheet.
Use `prompt` as a header and review each row, the selected model, and the image
count before starting the run. Blank model and count fields default to
Ideogram 3.0 and four images, as in Ideogram's batch template.
**Export Results ZIP** downloads completed results from a full or partial
run. Use **Export Image** for a PNG, JPEG, or WebP at the original or a
smaller size, and connect **Upscale** for larger exports.
**Export Flow + Media** bundles referenced input assets in a portable JSON
file that can be restored with **Import JSON**.

The image smoke test mocks provider calls and does not spend credits.

```bash
pnpm check:image-contracts
node scripts/check-image-workflow.mjs
```

To check the registry against a new download of Ideogram's OpenAPI JSON:

```bash
node scripts/snapshot-ideogram-images.mjs --check < ideogram-api-v2.json
```

The queue uses asynchronous submission where the endpoint supports it.
Nodes also accept an external HTTPS webhook URL on supported routes. The
local app collects results by polling, and the receiving service handles
verification of webhook signatures.

### Screenshots

![Ideogram Playground overview](docs/images/ideogram-intro.png)

![A simple workflow with connected nodes](docs/images/ideogram-node-picker-demo-2.png)

![Reusing a previous result in a workflow](docs/images/ideogram-node-picker-demo-3.png)

![A connected workflow for a pet clothing campaign](docs/images/ideogram-flow-4.png)

![The built-in image editor](docs/images/ideogram-flow-6.png)

![Fashion photoshoot workflow with garment references, pose inputs, and results](docs/images/ideogram-flow-5.png)

### Image coverage

| Surface | Available in the playground | Remaining parity gaps |
| --- | --- | --- |
| [Image API](https://developer.ideogram.ai/v2/api-reference) | All 60 published v2 image, design, SVG and commerce POST routes. Also Layerize HTML, v1 Magic Prompt and v1 reference-logo extraction. | Route matching and mocked execution do not establish live access for each account or validate every field combination. |
| [Image app](https://docs.ideogram.ai/create/create) | Model selection, prompt and source images, per-node quotes, generated previews and downloads, local batch import. Open a result to start an edit, remix, describe, remove its background, upscale, use it as a source, or create a layer editor node. Recreate restores the recorded model, inputs and settings in a new node for review. | Older results without a request snapshot cannot be recreated. Results created in Ideogram’s hosted app are outside the local library. |
| [Studio](https://docs.ideogram.ai/edit/studio) | Independent image and text layers, paste and drop, crop, version comparison, PNG/JPEG/WebP export at original or smaller sizes, and AI tools scoped to the canvas or selected layer. Applied edits save immediately. Paid Studio edits use the recoverable queue and can be reopened after reload. Directional Extend uses a masked Precise Edit and composites the original region back into the output. Studio price checks use the provider dry-run endpoint where available. | Extend is a playground implementation with a 256–2048 px per-side range. Applying a canvas-level edit creates a flattened version, with editable text restored by Layerize text. Protected background edits require a result at the original canvas dimensions. Export uses the Upscale tool as a separate step for larger sizes. |
| [Collections](https://docs.ideogram.ai/organize-and-share/collections) | Local image library, favorites, movable nested collections, saved character references, and ZIP export of selected images or a collection with a metadata CSV. | Hosted collection permissions and team sharing are not connected to this local library. |

## License

The code is distributed under the [MIT License](LICENSE). The bundled
JetBrains Mono font is distributed under the [SIL Open Font License](public/fonts/OFL.txt).
