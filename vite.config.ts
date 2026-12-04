import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { composerProvider } from "./server/composer-provider";

export default defineConfig(({ mode }) => ({
  plugins: [react(), composerProvider({ ...loadEnv(mode, process.cwd(), ""), ...process.env })],
  preview: {
    allowedHosts: (() => {
      const origin = process.env.IDEOGRAM_PUBLIC_ORIGIN?.trim();
      if (!origin) return undefined;
      try { return [new URL(origin).hostname]; }
      catch { return undefined; }
    })(),
  },
  build: {
    rollupOptions: {
      output: { manualChunks: {
        "ideogram-capabilities": ["./src/composer/ideogram-image-schema.json"],
        "node-icons": ["iconoir-react"],
      } },
    },
  },
}));
