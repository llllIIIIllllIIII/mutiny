import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative base so the built folder works on any static host or subpath.
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: { target: "es2022" },
  optimizeDeps: { exclude: ["@zama-fhe/sdk"] },
  worker: { format: "es" },
});
