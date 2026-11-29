"use client";

import { useEffect, useState } from "react";
import { API_MODE } from "@/lib/api";
import { t } from "@/lib/copy";
import { startMocks } from "@/lib/mock-browser";

type MockState = "starting" | "ready" | "failed";

/**
 * Boots the mock service worker before the first screen mounts, so a reviewer never sees a
 * request race. In `api` mode this renders its children immediately.
 *
 * Fails closed (GPT review of PR #9, finding 1): if the worker cannot start, no screen renders,
 * because every `/api/*` call would otherwise fall through to the real proxy route. The readiness
 * marker `html[data-mocks="ready"]` is set only after the worker is intercepting; a failure sets
 * `data-mocks="failed"` and shows an alert instead of the app.
 */
export function MockProvider({ children }: { children: React.ReactNode }) {
  const mock = API_MODE === "mock";
  const [state, setState] = useState<MockState>(mock ? "starting" : "ready");

  useEffect(() => {
    if (!mock) return;
    let cancelled = false;
    startMocks().then(
      () => {
        if (cancelled) return;
        document.documentElement.dataset.mocks = "ready";
        setState("ready");
      },
      (error: unknown) => {
        if (cancelled) return;
        document.documentElement.dataset.mocks = "failed";
        console.error("mock service worker failed to start", error);
        setState("failed");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [mock]);

  if (state === "failed") {
    return (
      <p role="alert" className="m-6 rounded-md border border-danger/50 bg-danger/10 p-4 text-body text-ink">
        {t("mock.startFailed")}
      </p>
    );
  }
  if (state === "starting") {
    return (
      <p role="status" className="p-6 text-body text-ink2">
        {t("common.loading")}
      </p>
    );
  }
  return <>{children}</>;
}
