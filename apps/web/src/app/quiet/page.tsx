import type { Metadata } from "next";

/**
 * The page «إخفاء سريع» lands on: nothing here names the product or the topic (design-guidelines
 * §11). It replaced the screen that was open; earlier screens of the visit stay behind Back.
 */
export const metadata: Metadata = {
  title: "صفحة فارغة",
  robots: { index: false, follow: false },
};

export default function QuietPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center p-6" data-testid="quiet-page">
      <h1 className="text-body text-ink3">صفحة فارغة</h1>
    </main>
  );
}
