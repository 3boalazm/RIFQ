import { createContext } from "react";

/** Root native-stack route key whose opening transition has completed. */
export const VisibleRouteContext = createContext<string | null>(null);

export function createPrivacyHandoff(
  acknowledge: (generation: number) => void,
  generation: number,
  routeKey: string,
  isCurrent: () => boolean,
) {
  let laidOut = false;
  let visibleRoute: string | null = null;
  let sent = false;
  function check() {
    if (sent || !laidOut || visibleRoute !== routeKey || !isCurrent()) return;
    sent = true;
    acknowledge(generation);
  }
  return {
    onLayout() {
      laidOut = true;
      check();
    },
    onVisibleRoute(key: string | null) {
      visibleRoute = key;
      check();
    },
  };
}
