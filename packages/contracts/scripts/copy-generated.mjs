// TypeScript does not emit input .d.ts files. Keep the schema next to the published index types.
import { copyFileSync, mkdirSync } from "node:fs";

const output = new URL("../dist/generated/", import.meta.url);
mkdirSync(output, { recursive: true });
copyFileSync(new URL("../src/generated/schema.d.ts", import.meta.url), new URL("schema.d.ts", output));
