import { setupWorker } from "msw/browser";

/** Browser worker used only when `NEXT_PUBLIC_API_MODE=mock` (see lib/mock-browser.ts). */
export const worker = setupWorker();
