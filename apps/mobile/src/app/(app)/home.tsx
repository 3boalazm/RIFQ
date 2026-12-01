import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { MockCase } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { reviewSource } from "@/lib/review-source";
import { getState, setState } from "@/lib/store";
import { NUMERAL_FONT, useColors, type } from "@/lib/theme";
import {
  Body,
  Button,
  Caption,
  Card,
  Loading,
  ProblemNotice,
  ReviewBanner,
  Screen,
  styles,
} from "@/components/kit";

/**
 * Home: the mock cases of the pinned version. Opening one starts an attempt (the server pins the
 * version) and leads to the result. The screen never mutates on mount.
 */
export default function HomeScreen() {
  const colors = useColors();
  const router = useRouter();
  const [cases, setCases] = useState<MockCase[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setCases(await reviewSource.cases());
    } catch {
      setError(t("common.error.generic"));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const open = async (caseId: string) => {
    const { epoch } = getState();
    setOpening(caseId);
    try {
      const attempt = await reviewSource.start(caseId);
      if (epoch !== getState().epoch || getState().consentRecovery) return;
      const result = await reviewSource.result(attempt.attemptId);
      if (epoch !== getState().epoch || getState().consentRecovery) return;
      setState({
        attempt,
        result,
      });
      router.push("/result");
    } catch {
      setError(t("common.error.generic"));
    } finally {
      setOpening(null);
    }
  };

  return (
    <Screen testID="home-screen">
      <ReviewBanner />
      <Body>{t("review.home.intro")}</Body>
      <View style={[styles.row, { flexWrap: "wrap" }]}>
        <View style={{ flex: 1, minWidth: 140 }}>
          <Button
            variant="secondary"
            label={t("nav.comments")}
            onPress={() => router.push("/comments")}
          />
        </View>
        <View style={{ flex: 1, minWidth: 140 }}>
          <Button
            variant="secondary"
            label={t("mobile.tab.settings")}
            onPress={() => router.push("/settings")}
          />
        </View>
      </View>

      {error ? (
        <ProblemNotice title={t("state.error.title")} detail={error} onRetry={() => void load()} />
      ) : null}
      {cases === null && !error ? <Loading /> : null}

      {(cases ?? []).map((mockCase, index) => (
        <Card key={mockCase.caseId}>
          <View style={[styles.row, { justifyContent: "space-between" }]}>
            <Text style={[type.caption, styles.rtl, { color: colors.ink3 }]}>{mockCase.caseId}</Text>
            <Text style={{ fontFamily: NUMERAL_FONT, fontSize: 28, color: colors.primary }}>
              {String(index + 1).padStart(2, "0")}
            </Text>
          </View>
          <Body>{mockCase.label}</Body>
          <Button
            label={t("review.home.open")}
            testID={`open-${mockCase.caseId}`}
            disabled={opening !== null}
            onPress={() => void open(mockCase.caseId)}
          />
          <Caption>{`${index + 1} / ${(cases ?? []).length}`}</Caption>
        </Card>
      ))}
    </Screen>
  );
}
