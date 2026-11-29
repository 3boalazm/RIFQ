import { useFocusEffect, useNavigation } from "expo-router";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { AppState, NativeModules, Platform, View } from "react-native";
import { createPrivacyHandoff, VisibleRouteContext } from "@/lib/privacy-handshake";

interface CoverBridge {
  pendingGeneration(): Promise<number | null>;
  acknowledgeLockRendered(generation: number): void;
}

/** Mount only on safe screens: PIN, signed-out login, and invite acceptance. */
export function PrivacyReady() {
  const navigation = useNavigation();
  const visibleRoute = useContext(VisibleRouteContext);
  const [layout, setLayout] = useState<{
    key: number;
    handoff: ReturnType<typeof createPrivacyHandoff>;
  } | null>(null);
  useEffect(() => {
    layout?.handoff.onVisibleRoute(visibleRoute);
  }, [layout, visibleRoute]);
  const sequence = useRef(0);
  useFocusEffect(
    useCallback(() => {
      const bridge = NativeModules.MasahaPrivacyCover as CoverBridge | undefined;
      if (Platform.OS !== "ios" || !bridge) return;
      const sync = (active: boolean) => {
        const key = ++sequence.current;
        if (!active) {
          setLayout(null);
          return;
        }
        const state = navigation.getState();
        const routeKey = state?.routes[state.index]?.key;
        if (!routeKey) return;
        const current = () =>
          key === sequence.current && navigation.isFocused() && AppState.currentState === "active";
        void bridge
          .pendingGeneration()
          .then((generation) => {
            if (generation === null || !current()) return;
            setLayout({
              key,
              handoff: createPrivacyHandoff(
                (value) => bridge.acknowledgeLockRendered(value),
                generation,
                routeKey,
                current,
              ),
            });
          })
          .catch(() => {
            /* Fail closed: without acknowledgment the cover remains. */
          });
      };
      const subscription = AppState.addEventListener("change", (state) => sync(state === "active"));
      sync(AppState.currentState === "active");
      return () => {
        ++sequence.current;
        subscription.remove();
      };
    }, [navigation]),
  );
  return layout ? (
    <View
      key={layout.key}
      collapsable={false}
      onLayout={layout.handoff.onLayout}
      style={{ position: "absolute", width: 1, height: 1 }}
    />
  ) : null;
}
