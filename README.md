# Ideogram.ai Playground

Generate, edit, and reuse images on a node-based canvas.

[Open the playground](https://ideogram.datahatchery.com/) · [Read the blog post](https://datahatchery.com/blog/moe/posts/ideogram-ai-hackathon/) · [Run locally](#run-locally)

![Ideogram Playground overview](docs/images/ideogram-intro.png)

![A simple workflow with connected nodes](docs/images/ideogram-node-picker-demo-2.png)

![Reusing a previous result in a workflow](docs/images/ideogram-node-picker-demo-3.png)

![A connected workflow for a pet clothing campaign](docs/images/ideogram-flow-4.png)

![The built-in image editor](docs/images/ideogram-flow-6.png)

![Fashion photoshoot workflow with garment references, pose inputs, and results](docs/images/ideogram-flow-5.png)

## Run locally

Use Node.js 22 (22.12 or later) and pnpm 9.

```bash
git clone https://github.com/DataHatchery/ideogram-playground.git
cd ideogram-playground
pnpm install --frozen-lockfile
pnpm dev
```

Open the URL printed in the terminal. The starter workflow runs without an API key.
For generation or editing, save an [Ideogram API key](https://ideogram.ai/platform) using the key button in the sidebar.

Uploads and results are stored under `~/.ideogram-playground/`. Use **Export Flow + Media** to back up a workflow with its input files.

## License

[MIT](LICENSE) · [JetBrains Mono font license](public/fonts/OFL.txt)
