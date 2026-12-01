import { useRouter } from "expo-router";
import { useContext, useState } from "react";
import { t } from "@/lib/copy";
import { ThemeContext } from "@/lib/theme";
import { deviceLock } from "@/lib/lock";
import { api, endAccount } from "@/lib/api";
import { useStore } from "@/lib/use-store";
import { isParticipantAccount } from "@/lib/account";
import {
  Body,
  Button,
  Card,
  Caption,
  Heading,
  ReviewBanner,
  Screen,
  Choice,
  ProblemNotice,
} from "@/components/kit";

/**
 * Settings: the stealth lock, the neutral app identity, and sign-out.
 * Nothing here uploads anything — the lock is device-local (ticket 007 wires the secure store).
 *
 * One screen for both surfaces; only the home it returns to differs.
 */
export function AccountSettings({ homeHref }: { homeHref: string }) {
  const { mode, setMode } = useContext(ThemeContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const router = useRouter();
  const { me } = useStore();

  return (
    <Screen testID="settings-screen">
      <ReviewBanner />
      <Heading>{t("mobile.tab.settings")}</Heading>
      {me ? <Body>{me.name}</Body> : null}

      <Card>
        <Heading level={2}>{t("mobile.theme.title")}</Heading>
        {(["light", "dark", "oled"] as const).map((option) => (
          <Choice
            key={option}
            label={
              (
                {
                  light: t("mobile.theme.light"),
                  dark: t("mobile.theme.dark"),
                  oled: t("mobile.theme.oled"),
                } satisfies Record<typeof option, string>
              )[option]
            }
            selected={mode === option}
            onPress={() => setMode(option)}
          />
        ))}
      </Card>
      <Card>
        <Heading level={2}>{t("mobile.stealth.title")}</Heading>
        <Body>{t("mobile.stealth.intro")}</Body>
        <Caption>{t("mobile.stealth.neutralName")}</Caption>
        {isParticipantAccount(me) ? (
          <Caption>{t("mobile.participant.lock.optional")}</Caption>
        ) : null}
        <Button
          label={t("mobile.stealth.enable")}
          testID="lock-now"
          onPress={() => {
            deviceLock.lock();
            router.replace("/lock");
          }}
        />
      </Card>

      <Button
        label={t("nav.logout")}
        variant="secondary"
        testID="logout"
        disabled={busy}
        onPress={() => {
          setBusy(true);
          setError(false);
          void api.auth
            .logout()
            .then(() => {
              endAccount();
              router.replace("/login");
            })
            .catch(() => setError(true))
            .finally(() => setBusy(false));
        }}
      />
      {error ? <ProblemNotice title={t("common.error.generic")} /> : null}
      <Button
        label={t("mobile.tab.home")}
        variant="secondary"
        onPress={() => router.replace(homeHref)}
      />
    </Screen>
  );
}
