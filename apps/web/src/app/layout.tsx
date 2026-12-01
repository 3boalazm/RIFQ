import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "@masaha/ui-tokens/tokens.css";
import "./globals.css";
import "@masaha/ui-tokens/fonts.css";
import { DEMO_REVIEW_TITLE } from "@/lib/page-meta";
import { MockProvider } from "@/components/shell/MockProvider";
import { PwaRegister } from "@/components/shell/PwaRegister";
import { API_MODE } from "@/lib/api";
import { PARTICIPANT_SURFACE_ENABLED } from "@/lib/participant-flag";

// Neutral title until the product name is decided (D1, design-guidelines §11).
// `data-api-mode` is the build's mock/api mode, rendered server-side so the AT-01 run can assert it
// before blaming the app for 404s (review finding 1) — see the comment on `API_MODE`.
// `data-participant-surface` is the same for the participant switch (D36): the value the bundle was
// compiled with, which tests/ops/test_web_image_participant_surface.sh reads from the built image.
export const metadata: Metadata = {
  title: DEMO_REVIEW_TITLE,
  description: "",
  robots: { index: false, follow: false },
  // The neutral orb (public/icons): the tab and the home-screen icon name nothing.
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F7F4EF" },
    { media: "(prefers-color-scheme: dark)", color: "#111216" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading the request headers renders every page per request, so each one carries the nonce of
  // its own CSP (src/middleware.ts); a prerendered page would ship scripts without it.
  await headers();
  return (
    <html
      lang="ar"
      dir="rtl"
      data-theme="light"
      data-api-mode={API_MODE}
      data-participant-surface={PARTICIPANT_SURFACE_ENABLED ? "on" : "off"}
    >
      <body className="min-h-dvh bg-bg font-ui text-ink antialiased">
        <PwaRegister />
        <MockProvider>{children}</MockProvider>
      </body>
    </html>
  );
}
