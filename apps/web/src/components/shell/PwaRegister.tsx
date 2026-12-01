"use client";

import { useEffect } from "react";
import { API_MODE } from "@/lib/api";

/**
 * Registers the offline service worker (public/sw.js) in real builds only. A mock build keeps the
 * MSW worker, which owns the same scope; registering both would replace it and break the mocks.
 */
export function PwaRegister() {
  useEffect(() => {
    if (API_MODE === "mock" || process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);
  return null;
}
