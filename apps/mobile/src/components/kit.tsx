import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextInputProps,
  View,
} from "react-native";
import { t } from "@/lib/copy";
import { NUMERAL_FONT, TOUCH_TARGET, useColors, radius, spacing, type } from "@/lib/theme";

/** Shared primitives. Every screen uses these so RTL, tokens and touch targets stay consistent. */

/**
 * A screen: the safe area, the scroll and, on every screen except the disguised lock, the RIFQ
 * bar (orb and name), so signed-in and signed-out screens carry one identity (D58).
 */
export function Screen({
  children,
  testID,
  brand = true,
  scrollKey,
}: {
  children: ReactNode;
  testID?: string;
  brand?: boolean;
  /** A new value starts the scroll at the top again (a new questionnaire step). */
  scrollKey?: string | number;
}) {
  const colors = useColors();
  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.bg }]} testID={testID}>
      <ScrollView
        key={scrollKey}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        {brand ? <BrandBar /> : null}
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * The lit sphere of the logo (Pulsetto / Wadood references). React Native has no radial gradient
 * without another dependency, so the highlight is a softer disc set toward the top start.
 */
export function Orb({ size = 32, accent = false }: { size?: number; accent?: boolean }) {
  const colors = useColors();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: accent ? colors.accentFill : colors.primary,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          position: "absolute",
          top: size * 0.12,
          start: size * 0.14,
          width: size * 0.5,
          height: size * 0.5,
          borderRadius: size * 0.25,
          backgroundColor: colors.onPrimary,
          opacity: 0.28,
        }}
      />
    </View>
  );
}

/** The app's bar: the orb and the name, the same on every screen that may show the identity. */
export function BrandBar() {
  const colors = useColors();
  return (
    <View style={[styles.row, styles.brand]} testID="brand-bar">
      <Orb size={30} />
      <Text style={[type.h3, styles.rtl, { color: colors.ink }]}>{t("app.title")}</Text>
    </View>
  );
}

/** A count in the dotted face over its label (Activity reference): only numbers the user owns. */
export function Tile({ label, value }: { label: string; value: string | number }) {
  const colors = useColors();
  return (
    <View style={[styles.tile, { backgroundColor: colors.surface2 }]}>
      <Text style={{ fontFamily: NUMERAL_FONT, fontSize: 36, lineHeight: 40, color: colors.primary }}>
        {value}
      </Text>
      <Text style={[type.caption, styles.rtl, { color: colors.ink2 }]}>{label}</Text>
    </View>
  );
}

/** «تجريبي» — unapproved content is labelled on every build of the app. */
export function ReviewBanner() {
  const colors = useColors();
  return (
    <View
      style={[styles.banner, { backgroundColor: colors.surface2 }]}
      testID="review-banner"
      accessibilityRole="text"
    >
      <Text style={[styles.bannerText, { color: colors.warning }]}>{t("mobile.mock")}</Text>
    </View>
  );
}

export function Heading({ children, level = 1 }: { children: ReactNode; level?: 1 | 2 | 3 }) {
  const colors = useColors();
  const style = level === 1 ? type.h1 : level === 2 ? type.h2 : type.h3;
  return (
    <Text accessibilityRole="header" style={[style, styles.rtl, { color: colors.ink }]}>
      {children}
    </Text>
  );
}

export function Body({ children }: { children: ReactNode }) {
  const colors = useColors();
  return <Text style={[type.body, styles.rtl, { color: colors.ink2 }]}>{children}</Text>;
}

export function Caption({ children, testID }: { children: ReactNode; testID?: string }) {
  const colors = useColors();
  return (
    <Text testID={testID} style={[type.caption, styles.rtl, { color: colors.ink3 }]}>
      {children}
    </Text>
  );
}

export function Button({
  label,
  onPress,
  variant = "primary",
  disabled,
  testID,
}: {
  label: string;
  onPress: () => void;
  variant?: "primary" | "secondary";
  disabled?: boolean;
  testID?: string;
}) {
  const colors = useColors();
  const primary = variant === "primary";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        primary && styles.lifted,
        {
          backgroundColor: primary ? colors.primary : colors.surface,
          borderColor: primary ? colors.primary : colors.line,
          opacity: disabled ? 0.55 : pressed ? 0.85 : 1,
        },
      ]}
    >
      <Text
        style={[type.body, styles.buttonLabel, { color: primary ? colors.onPrimary : colors.ink }]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function Card({
  children,
  urgent,
  testID,
}: {
  children: ReactNode;
  urgent?: boolean;
  testID?: string;
}) {
  const colors = useColors();
  return (
    <View
      testID={testID}
      style={[
        styles.card,
        styles.lifted,
        { backgroundColor: colors.surface, borderColor: urgent ? colors.danger : colors.line },
        urgent && { borderStartWidth: 4 },
      ]}
    >
      {children}
    </View>
  );
}

export function Loading({ label }: { label?: string }) {
  const colors = useColors();
  return (
    <View
      style={styles.center}
      accessibilityRole="progressbar"
      accessibilityLabel={label ?? t("common.loading")}
    >
      <ActivityIndicator color={colors.primary} />
      <Caption>{label ?? t("common.loading")}</Caption>
    </View>
  );
}

/** A Problem from the API is shown as its title plus one actionable retry — never a stack trace. */
export function ProblemNotice({
  title,
  detail,
  onRetry,
}: {
  title: string;
  detail?: string;
  onRetry?: () => void;
}) {
  const colors = useColors();
  return (
    <Card>
      <Text accessibilityRole="alert" style={[type.h3, styles.rtl, { color: colors.ink }]}>
        {title}
      </Text>
      {detail ? <Body>{detail}</Body> : null}
      {onRetry ? <Button label={t("common.retry")} variant="secondary" onPress={onRetry} /> : null}
    </Card>
  );
}

export function EmptyState({ title, body }: { title: string; body: string }) {
  const colors = useColors();
  return (
    <Card>
      <Text style={[type.h3, styles.rtl, { color: colors.ink }]}>{title}</Text>
      <Body>{body}</Body>
    </Card>
  );
}

export function Choice({
  label,
  selected,
  onPress,
  testID,
  role = "radio",
  disabled,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID?: string;
  /** "checkbox" when several choices of the group may be selected together. */
  role?: "radio" | "checkbox";
  disabled?: boolean;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={
        role === "checkbox"
          ? { checked: selected, disabled: Boolean(disabled) }
          : { selected, disabled: Boolean(disabled) }
      }
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={[
        styles.choice,
        {
          borderColor: selected ? colors.primary : "transparent",
          backgroundColor: selected ? colors.primarySoft : colors.surface2,
        },
      ]}
    >
      <Text style={[type.body, styles.rtl, { color: colors.ink }]}>{label}</Text>
    </Pressable>
  );
}

/**
 * A whole-number scale as round targets (questionnaire scale items, craving 0–10, mood 1–5). The
 * points carry their number only: any wording for the ends comes from the caller, i.e. the API.
 */
export function NumberScale({
  label,
  min,
  max,
  value,
  onChange,
  testID,
}: {
  label: string;
  min: number;
  max: number;
  value: number | null;
  onChange: (value: number) => void;
  testID: string;
}) {
  const colors = useColors();
  const points: number[] = [];
  for (let point = min; point <= max; point += 1) points.push(point);
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.scale}>
      {points.map((point) => {
        const selected = value === point;
        return (
          <Pressable
            key={point}
            accessibilityRole="radio"
            accessibilityLabel={String(point)}
            accessibilityState={{ selected }}
            onPress={() => onChange(point)}
            testID={`${testID}-${point}`}
            style={[
              styles.scalePoint,
              {
                borderColor: selected ? colors.primary : colors.line,
                backgroundColor: selected ? colors.primary : colors.surface2,
              },
            ]}
          >
            <Text
              style={[
                type.body,
                styles.buttonLabel,
                { color: selected ? colors.onPrimary : colors.ink2 },
              ]}
            >
              {point}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A status line in a quiet box. Never red: red is kept for an urgent referral only. */
export function Notice({
  children,
  tone = "info",
  testID,
}: {
  children: ReactNode;
  tone?: "info" | "attention" | "success";
  testID?: string;
}) {
  const colors = useColors();
  const color =
    tone === "attention" ? colors.warning : tone === "success" ? colors.success : colors.ink2;
  return (
    <View
      accessibilityRole={tone === "attention" ? "alert" : "text"}
      accessibilityLiveRegion="polite"
      style={[styles.notice, { backgroundColor: colors.surface2 }]}
      testID={testID}
    >
      <Text style={[type.small, styles.rtl, { color }]}>{children}</Text>
    </View>
  );
}

/** «تجريبي» beside one unapproved item (AGENTS §4). */
export function ExperimentalBadge({ testID }: { testID?: string }) {
  const colors = useColors();
  return (
    <View style={[styles.badge, { borderColor: colors.warning }]} testID={testID}>
      <Text style={[type.caption, { color: colors.warning }]}>{t("common.experimental")}</Text>
    </View>
  );
}

export const styles = StyleSheet.create({
  safe: { flex: 1, direction: "rtl" },
  content: { padding: spacing[4], gap: spacing[4], paddingBottom: spacing[8] },
  rtl: { textAlign: "right", writingDirection: "rtl" },
  banner: {
    borderRadius: radius.pill,
    paddingVertical: spacing[2],
    paddingHorizontal: spacing[4],
  },
  bannerText: { ...type.caption, textAlign: "center" },
  card: {
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing[5],
    gap: spacing[3],
  },
  // The soft shadow of the web's cards (tokens shadow-1), in the platforms' own terms.
  lifted: {
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
  brand: { paddingVertical: spacing[1] },
  tile: {
    flex: 1,
    minWidth: 140,
    borderRadius: radius.lg,
    padding: spacing[4],
    gap: spacing[2],
  },
  button: {
    minHeight: TOUCH_TARGET,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing[6],
  },
  buttonLabel: { fontFamily: "IBMPlexSansArabic_600SemiBold" },
  choice: {
    minHeight: TOUCH_TARGET,
    borderRadius: radius.lg,
    borderWidth: 2,
    paddingHorizontal: spacing[4],
    paddingVertical: spacing[3],
    justifyContent: "center",
  },
  scale: { flexDirection: "row", flexWrap: "wrap", gap: spacing[2] },
  scalePoint: {
    minWidth: TOUCH_TARGET,
    minHeight: TOUCH_TARGET,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing[2],
  },
  notice: { borderRadius: radius.md, padding: spacing[3] },
  badge: {
    alignSelf: "flex-start",
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[1],
  },
  center: { alignItems: "center", gap: spacing[2], paddingVertical: spacing[8] },
  row: { flexDirection: "row", gap: spacing[2], alignItems: "center" },
});

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const colors = useColors();
  return (
    <View style={{ gap: spacing[2] }}>
      <Text style={[type.small, styles.rtl, { color: colors.ink }]}>{label}</Text>
      <TextInput
        {...props}
        accessibilityLabel={label}
        style={[
          type.body,
          styles.rtl,
          {
            minHeight: 52,
            paddingHorizontal: spacing[5],
            paddingVertical: spacing[3],
            borderRadius: radius.lg,
            backgroundColor: colors.surface2,
            color: colors.ink,
            borderColor: "transparent",
            borderWidth: 1,
          },
        ]}
      />
    </View>
  );
}
