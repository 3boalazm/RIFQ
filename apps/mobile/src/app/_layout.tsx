import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { AppState, I18nManager, StyleSheet, View } from "react-native";
import { useFonts } from "expo-font";
import { VisibleRouteContext } from "@/lib/privacy-handshake";
import { deviceLock, useLock } from "@/lib/lock";
import { paletteFor, ThemeContext, type ThemeMode } from "@/lib/theme";

I18nManager.allowRTL(true);
I18nManager.forceRTL(true);

// Metro needs static requires for packaged font assets (not JS modules).
/* eslint-disable @typescript-eslint/no-require-imports */
const fonts = {
  // D58: display = Noto Naskh Arabic, large Latin numerals = Doto (same faces as the web).
  NotoNaskhArabic_600SemiBold: require("@expo-google-fonts/noto-naskh-arabic/600SemiBold/NotoNaskhArabic_600SemiBold.ttf"),
  NotoNaskhArabic_700Bold: require("@expo-google-fonts/noto-naskh-arabic/700Bold/NotoNaskhArabic_700Bold.ttf"),
  Doto_900Black: require("@expo-google-fonts/doto/900Black/Doto_900Black.ttf"),
  IBMPlexSansArabic_400Regular: require("@expo-google-fonts/ibm-plex-sans-arabic/400Regular/IBMPlexSansArabic_400Regular.ttf"),
  IBMPlexSansArabic_500Medium: require("@expo-google-fonts/ibm-plex-sans-arabic/500Medium/IBMPlexSansArabic_500Medium.ttf"),
  IBMPlexSansArabic_600SemiBold: require("@expo-google-fonts/ibm-plex-sans-arabic/600SemiBold/IBMPlexSansArabic_600SemiBold.ttf"),
};
/* eslint-enable @typescript-eslint/no-require-imports */

export default function RootLayout() {
  const [visibleRoute, setVisibleRoute] = useState<string | null>(null);
  const [mode, setMode] = useState<ThemeMode>("light");
  const [loaded, fontError] = useFonts(fonts);
  const { obscured } = useLock();
  const colors = paletteFor(mode);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      // Also lock on resume if native was backgrounded before JS could observe the change.
      deviceLock.lock();
      deviceLock.setAppActive(state === "active");
    });
    if (AppState.currentState) deviceLock.setAppActive(AppState.currentState === "active");
    return () => subscription.remove();
  }, []);
  return (
    <ThemeContext.Provider value={{ mode, setMode }}>
      <View style={{ flex: 1, direction: "rtl", backgroundColor: colors.bg }}>
        {loaded || fontError ? (
          <VisibleRouteContext.Provider value={visibleRoute}>
            <Stack
              screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}
              screenListeners={({ navigation, route }) => {
                const invalidate = () => setVisibleRoute((key) => (key === route.key ? null : key));
                return {
                  blur: invalidate,
                  transitionStart: invalidate,
                  // In native-stack this is emitted from the native screen's onAppear.
                  transitionEnd: (event) => {
                    if (!event.data.closing && navigation.isFocused()) setVisibleRoute(route.key);
                    else invalidate();
                  },
                };
              }}
            />
          </VisibleRouteContext.Provider>
        ) : null}
        {obscured ? (
          <View
            testID="privacy-cover"
            style={[StyleSheet.absoluteFill, { backgroundColor: colors.bg }]}
          />
        ) : null}
      </View>
    </ThemeContext.Provider>
  );
}
