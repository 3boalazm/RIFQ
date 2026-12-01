import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { ApiError, type ConsentText } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { api } from "@/lib/api";
import { setState } from "@/lib/store";
import { useStore } from "@/lib/use-store";
import { useColors, type } from "@/lib/theme";
import {
  Body,
  Button,
  Caption,
  Card,
  EmptyState,
  Heading,
  Loading,
  ProblemNotice,
  ReviewBanner,
  Screen,
  styles,
} from "@/components/kit";

/**
 * Consents. The API gates every other route with 409 CONSENT_VERSION_STALE until each required
 * text of the current version is accepted for this role (ARENA-001), so this screen re-reads the
 * texts and shows their version rather than trusting a cached copy.
 *
 * One screen for both surfaces: the reviewer terms and the participant privacy notice are both
 * served by `/consents/current` for the caller; only the screen that follows differs.
 */
export function ConsentsGate({ homeHref }: { homeHref: string }) {
  const colors = useColors();
  const router = useRouter();
  const { me } = useStore();
  const [texts, setTexts] = useState<ConsentText[] | null>(null);
  const [accepted, setAccepted] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setTexts(await api.consents.current());
    } catch {
      setError(t("common.error.generic"));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const accept = async (consent: ConsentText) => {
    setBusy(consent.consentKey);
    setError(null);
    try {
      await api.consents.accept({
        consentKey: consent.consentKey,
        textVersion: consent.textVersion,
        accepted: true,
      });
      setAccepted((current) => ({
        ...current,
        [`${consent.consentKey}:${consent.textVersion}`]: true,
      }));
    } catch (cause) {
      if (cause instanceof ApiError && cause.isProblemCode("CONSENT_VERSION_STALE")) {
        await load();
        setError(t("error.CONSENT_VERSION_STALE"));
      } else setError(t("common.error.generic"));
    } finally {
      setBusy(null);
    }
  };

  const pending = (texts ?? []).filter(
    (text) => text.required && !accepted[`${text.consentKey}:${text.textVersion}`],
  );

  return (
    <Screen testID="consents-screen">
      <ReviewBanner />
      <Heading>{t("consents.title")}</Heading>
      {me ? <Caption>{me.name}</Caption> : null}
      <Body>{t("consents.intro")}</Body>

      {error ? (
        <ProblemNotice title={t("state.error.title")} detail={error} onRetry={() => void load()} />
      ) : null}
      {texts === null && !error ? <Loading /> : null}
      {texts?.length === 0 ? (
        <EmptyState title={t("state.noConsents.title")} body={t("state.noConsents.body")} />
      ) : null}

      {(texts ?? []).map((consent) => (
        <Card key={consent.consentKey}>
          <Text style={[type.h3, styles.rtl, { color: colors.ink }]}>{consent.title}</Text>
          <Caption>{`${t("consents.version")}: ${consent.textVersion}`}</Caption>
          <Body>{consent.body}</Body>
          {accepted[`${consent.consentKey}:${consent.textVersion}`] ? (
            <Text style={[type.small, styles.rtl, { color: colors.success }]}>
              {t("consents.accepted")}
            </Text>
          ) : (
            <Button
              label={t("consents.accept")}
              testID={`accept-${consent.consentKey}`}
              disabled={busy !== null}
              onPress={() => void accept(consent)}
            />
          )}
        </Card>
      ))}

      <View style={{ gap: 8 }}>
        <Button
          label={t("consents.continue")}
          testID="consents-continue"
          disabled={texts === null || pending.length > 0 || busy !== null}
          onPress={() => {
            setBusy("continue");
            void api.auth
              .me()
              .then((account) => {
                setState({ me: account, consentRecovery: account.pendingConsents.length > 0 });
                if (account.pendingConsents.length === 0) router.replace(homeHref);
                else {
                  setAccepted({});
                  void load();
                }
              })
              .catch(() => setError(t("common.error.generic")))
              .finally(() => setBusy(null));
          }}
        />
      </View>
    </Screen>
  );
}
