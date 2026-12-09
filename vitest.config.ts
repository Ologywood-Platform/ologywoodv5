import { defineConfig } from "vitest/config";
import path from "path";

const templateRoot = path.resolve(import.meta.dirname);

export default defineConfig({
  root: templateRoot,
  // Regression runs must use explicit fixture env only, never local/live .env files.
  envDir: false,
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: {
      "@": path.resolve(templateRoot, "client", "src"),
      "@shared": path.resolve(templateRoot, "shared"),
      "@assets": path.resolve(templateRoot, "attached_assets"),
    },
  },
  test: {
    environment: "node",
    setupFiles: ["server/testSupport/controlledNetwork.ts"],
    include: ["server/**/*.test.ts", "server/**/*.spec.ts", "server/**/*.test.tsx"],
  },
});
