import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

// NestJS needs `emitDecoratorMetadata`; esbuild (Vite's default) does not emit it,
// so transform with SWC using the tsconfig's decorator settings.
export default defineConfig({
  plugins: [swc.vite({ module: { type: "es6" } })],
  test: {
    environment: "node",
    include: ["test/unit/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
