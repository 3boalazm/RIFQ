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
import { TOUCH_TARGET, useColors, radius, spacing, type } from "@/lib/theme";

/** Shared primitives. Every screen uses these so RTL, tokens and touch targets stay consistent. */

export function Screen({ children, testID }: { children: ReactNode; testID?: string }) {
  const colors = useColors();
  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.bg }]} testID={testID}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
    </SafeAreaView>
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

export function Card({ children, urgent }: { children: ReactNode; urgent?: boolean }) {
  const colors = useColors();
  return (
    <View
      style={[
        styles.card,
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
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      testID={testID}
      style={[
        styles.choice,
        {
          borderColor: selected ? colors.primary : colors.line,
          backgroundColor: selected ? colors.primarySoft : colors.surface,
        },
      ]}
    >
      <Text style={[type.body, styles.rtl, { color: colors.ink }]}>{label}</Text>
    </Pressable>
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
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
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
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: spacing[4],
    paddingVertical: spacing[3],
    justifyContent: "center",
  },
  center: { alignItems: "center", gap: spacing[2], paddingVertical: spacing[8] },
  row: { flexDirection: "row", gap: spacing[2], alignItems: "center" },
});

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const colors = useColors();
  return (
    <View>
      <Body>{label}</Body>
      <TextInput
        {...props}
        accessibilityLabel={label}
        style={[
          type.body,
          styles.rtl,
          {
            minHeight: TOUCH_TARGET,
            padding: spacing[3],
            borderRadius: radius.md,
            backgroundColor: colors.surface2,
            color: colors.ink,
            borderColor: colors.line,
            borderWidth: 1,
          },
        ]}
      />
    </View>
  );
}
