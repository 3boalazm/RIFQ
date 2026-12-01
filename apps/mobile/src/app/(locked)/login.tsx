import { participantSurfaceEnabled } from "@/lib/participant-flag";
import { PrivacyReady } from "@/components/PrivacyReady";
import { useRouter } from "expo-router";
import { useState } from "react";
import { TextInput, Text } from "react-native";
import { ApiError } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { api } from "@/lib/api";
import { getState, setState, transitionAccount } from "@/lib/store";
import { deviceLock } from "@/lib/lock";
import { entryRoute } from "@/lib/account";
import { participantApi } from "@/lib/participant";
import { useColors, type } from "@/lib/theme";
import {
  Body,
  Button,
  Caption,
  Card,
  Heading,
  ReviewBanner,
  Screen,
  styles,
} from "@/components/kit";

/**
 * Login (same contract as the web). Unknown email and wrong password get the same message, so the
 * screen never reveals whether an account exists.
 *
 * Two ways in, two surfaces: a staff account signs in (or accepts its invite) and lands on the
 * reviewer screens; «ابدأ التجربة» opens a guest participant session (D37) with no email and no
 * password. A registered participant signs in with the same form and lands on the participant
 * screens; a guest who signs in here keeps the answers (the server moves them to the account).
 */
export default function LoginScreen() {
  const colors = useColors();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const me = await api.auth.login(email, password);
      deviceLock.reset();
      transitionAccount(me);
      router.replace(entryRoute(me));
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.status === 401
          ? t("login.failed")
          : t("common.error.generic"),
      );
    } finally {
      setBusy(false);
    }
  };

  const startGuest = async () => {
    setBusy(true);
    setError(null);
    try {
      // Idempotent: a caller who already holds a session gets that session back, nothing created.
      const me = await participantApi.startGuestSession();
      if (getState().me?.accountId === me.accountId) setState({ me });
      else {
        deviceLock.reset();
        transitionAccount(me);
      }
      router.replace(entryRoute(me));
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.isProblemCode("PARTICIPANT_SURFACE_DISABLED")
          ? t("participant.unavailable.body")
          : t("common.error.generic"),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="login-screen">
      <PrivacyReady />
      <ReviewBanner />
      <Heading>{t("login.title")}</Heading>
      <Card>
        <Text style={[type.small, styles.rtl, { color: colors.ink2 }]}>{t("login.email")}</Text>
        <TextInput
          testID="login-email"
          accessibilityLabel={t("login.email")}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          value={email}
          onChangeText={setEmail}
          style={[
            type.body,
            {
              borderColor: colors.line,
              borderWidth: 1,
              borderRadius: 10,
              padding: 12,
              color: colors.ink,
            },
          ]}
        />
        <Text style={[type.small, styles.rtl, { color: colors.ink2 }]}>{t("login.password")}</Text>
        <TextInput
          testID="login-password"
          accessibilityLabel={t("login.password")}
          secureTextEntry
          value={password}
          onChangeText={setPassword}
          style={[
            type.body,
            {
              borderColor: colors.line,
              borderWidth: 1,
              borderRadius: 10,
              padding: 12,
              color: colors.ink,
            },
          ]}
        />
        {error ? <Caption>{error}</Caption> : null}
        <Button
          label={t("login.submit")}
          testID="login-submit"
          disabled={busy}
          onPress={() => void submit()}
        />
      </Card>
      {participantSurfaceEnabled() ? (
        <Card>
          <Body>{t("mobile.participant.start.body")}</Body>
          <Button
            label={t("mobile.participant.start")}
            testID="start-guest"
            disabled={busy}
            onPress={() => void startGuest()}
          />
        </Card>
      ) : null}
      <Button
        label={t("invite.accept.title")}
        variant="secondary"
        onPress={() => router.push("/invite")}
      />
      <Body>{t("mobile.mock")}</Body>
    </Screen>
  );
}
