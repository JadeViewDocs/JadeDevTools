import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

export default defineConfig({
  root: resolve(__dirname, "web"),
  base: "./",
  plugins: [react()],
  build: {
    outDir: resolve(__dirname, "web/dist"),
    emptyOutDir: true,
    target: "chrome110",
  },
});
