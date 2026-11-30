/**
 * The populated-demo switch (D57), a build-time literal like `participant-flag.ts`. True only for a
 * mock build made with `NEXT_PUBLIC_MOCK_DEMO=on` (the Vercel demo). An API build is always false,
 * so nothing behind this flag can touch real data. Imports nothing.
 */
export const MOCK_DEMO_ENABLED =
  process.env.NEXT_PUBLIC_MOCK_DEMO === "on" &&
  (process.env.NEXT_PUBLIC_API_MODE ?? "mock") === "mock";
