import { PrivacyReady } from "@/components/PrivacyReady";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Text } from "react-native";
import { ApiError } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { api } from "@/lib/api";
import { transitionAccount } from "@/lib/store";
import { deviceLock } from "@/lib/lock";
import { useColors, type } from "@/lib/theme";
import {
  Body,
  Button,
  Card,
  Caption,
  Heading,
  Field,
  Loading,
  ProblemNotice,
  ReviewBanner,
  Screen,
  styles,
} from "@/components/kit";

/**
 * Invite acceptance (same contract as the web). The invite is checked before any form is shown, so
 * an expired or used token is a 410 state, not a failed submit.
 */
export default function InviteScreen() {
  const colors = useColors();
  const router = useRouter();
  const params = useLocalSearchParams<{ token?: string }>();
  const [enteredToken, setEnteredToken] = useState("");
  const [token, setToken] = useState(params.token ?? "");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const [state, setLocal] = useState<"loading" | "valid" | "expired" | "error">("loading");

  useEffect(() => {
    if (!token) return;
    setLocal("loading");
    let cancelled = false;
    (async () => {
      try {
        const invite = await api.auth.invite(token);
        if (invite.role !== "reviewer") {
          if (!cancelled) setLocal("error");
          return;
        }
        if (!cancelled) setLocal("valid");
      } catch (error) {
        if (cancelled) return;
        setLocal(error instanceof ApiError && error.status === 410 ? "expired" : "error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const accept = async () => {
    setBusy(true);
    setMismatch(false);
    try {
      const me = await api.auth.acceptInvite(token, {
        name: name.trim(),
        email: email.trim(),
        password,
      });
      deviceLock.reset();
      transitionAccount(me);
      router.replace(me.pendingConsents.length ? "/consents" : "/home");
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) setMismatch(true);
      else setLocal(error instanceof ApiError && error.status === 410 ? "expired" : "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="invite-screen">
      <PrivacyReady />
      <ReviewBanner />
      <Heading>{t("invite.accept.title")}</Heading>
      {!token ? (
        <Card>
          <Field
            label={t("mobile.invite.token")}
            value={enteredToken}
            onChangeText={setEnteredToken}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Button
            label={t("invite.accept.title")}
            disabled={!enteredToken.trim()}
            onPress={() => setToken(enteredToken.trim())}
          />
        </Card>
      ) : null}
      {token && state === "loading" ? <Loading /> : null}
      {state === "expired" ? (
        <ProblemNotice title={t("invite.expired.title")} detail={t("invite.expired.body")} />
      ) : null}
      {mismatch ? (
        <ProblemNotice
          title={t("error.PERMISSION_DENIED")}
          detail={t("invite.accept.emailMismatch")}
        />
      ) : null}
      {state === "error" ? (
        <ProblemNotice title={t("state.error.title")} detail={t("common.error.generic")} />
      ) : null}
      {state === "valid" ? (
        <Card>
          <Body>{t("invite.title")}</Body>
          <Field
            testID="invite-name"
            label={t("invite.accept.name")}
            value={name}
            onChangeText={setName}
          />
          <Field
            testID="invite-email"
            label={t("invite.accept.email")}
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            keyboardType="email-address"
          />
          <Field
            testID="invite-password"
            label={t("invite.accept.password")}
            value={password}
            onChangeText={setPassword}
            secureTextEntry
          />
          <Caption>{t("invite.accept.passwordHint")}</Caption>
          <Button
            disabled={busy || !name.trim() || !email.trim() || password.length < 12}
            label={t("invite.accept.submit")}
            testID="accept-invite"
            onPress={() => void accept()}
          />
        </Card>
      ) : null}
      {token && (state === "expired" || state === "error") ? (
        <Button
          label={t("common.retry")}
          onPress={() => {
            setToken("");
            setLocal("loading");
          }}
        />
      ) : null}
      <Text style={[type.caption, styles.rtl, { color: colors.ink3 }]}>{t("mobile.mock")}</Text>
    </Screen>
  );
}
