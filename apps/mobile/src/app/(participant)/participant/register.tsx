import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Text } from "react-native";
import type { EmailVerificationPending } from "@masaha/contracts";
import { t } from "@/lib/copy";
import { participantApi, ParticipantRequestError } from "@/lib/participant";
import { PARTICIPANT_HOME } from "@/lib/account";
import { accountGuard, setState } from "@/lib/store";
import { useColors, type } from "@/lib/theme";
import {
  Body,
  Button,
  Caption,
  Card,
  Field,
  Heading,
  Notice,
  ReviewBanner,
  Screen,
  styles,
} from "@/components/kit";

type Operation = "register" | "verify" | "resend";

/** Western, Arabic-Indic and Persian digits to the six ASCII digits the API takes. */
function digitsOnly(value: string): string {
  return value
    .replace(/[٠-٩۰-۹]/g, (digit) =>
      String(digit.charCodeAt(0) - (digit.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)),
    )
    .replace(/\D/g, "")
    .slice(0, 6);
}

/**
 * The D37 email gate (same behaviour as the web): email and password, then the six-digit code sent
 * to that email; a guest must verify the email to see the result. Only this live form holds the
 * full email and the code — neither is kept anywhere, and the API returns only a masked address.
 * Every wait shown is the server's own (`Retry-After`, `resendAfter`).
 */
export default function ParticipantRegisterScreen() {
  const colors = useColors();
  const router = useRouter();
  const [stage, setStage] = useState<"register" | "verify">("register");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState<EmailVerificationPending | null>(null);
  const [attemptsLeft, setAttemptsLeft] = useState<number | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [registerLockUntil, setRegisterLockUntil] = useState<number | null>(null);
  const [verifyLockUntil, setVerifyLockUntil] = useState<number | null>(null);
  const [resendLockUntil, setResendLockUntil] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const secondsUntil = (deadline: number | null) =>
    deadline === null ? 0 : Math.max(0, Math.ceil((deadline - clockNow) / 1000));
  const registerSeconds = secondsUntil(registerLockUntil);
  const verifySeconds = secondsUntil(verifyLockUntil);
  const resendSeconds = Math.max(
    secondsUntil(resendLockUntil),
    pending ? Math.max(0, Math.ceil((Date.parse(pending.resendAfter) - clockNow) / 1000)) : 0,
  );

  const handleError = (cause: unknown, operation: Operation) => {
    const failure =
      cause instanceof ParticipantRequestError
        ? {
            code: cause.code,
            status: cause.status,
            attemptsLeft: cause.attemptsLeft,
            retryAfter: cause.retryAfter,
          }
        : { code: undefined, status: 0, attemptsLeft: null, retryAfter: null };
    if (failure.code === "VERIFICATION_CODE_INVALID" && failure.attemptsLeft !== null) {
      setAttemptsLeft(failure.attemptsLeft);
      setError(t("participant.registration.invalidCode", { count: String(failure.attemptsLeft) }));
    } else if (failure.status === 429 || failure.code === "VERIFICATION_LOCKED") {
      const seconds = failure.retryAfter ?? 60;
      const now = Date.now();
      setClockNow(now);
      const deadline = now + seconds * 1000;
      if (operation === "register") setRegisterLockUntil(deadline);
      if (operation === "verify") {
        setVerifyLockUntil(deadline);
        // A verification lock also blocks resend while the server's guess budget is locked.
        setResendLockUntil(deadline);
      }
      if (operation === "resend") setResendLockUntil(deadline);
      setError(t("participant.registration.locked", { count: String(seconds) }));
    } else if (failure.code === "VERIFICATION_CODE_EXPIRED") {
      setError(t("participant.registration.expired"));
    } else if (failure.code === "EMAIL_TAKEN") {
      setError(t("participant.registration.emailTaken"));
    } else if (failure.code === "EMAIL_UNAVAILABLE") {
      setError(t("participant.registration.unavailable"));
    } else if (failure.code === "NOT_GUEST") {
      setError(t("error.NOT_GUEST"));
    } else if (failure.code === "PARTICIPANT_ONLY") {
      setError(t("error.PARTICIPANT_ONLY"));
    } else if (failure.code === "PARTICIPANT_SURFACE_DISABLED") {
      setError(t("error.PARTICIPANT_SURFACE_DISABLED"));
    } else if (failure.code === "PERMISSION_DENIED") {
      setError(t("error.PERMISSION_DENIED"));
    } else if (failure.status === 422) {
      setError(t("participant.registration.invalidForm"));
    } else if (failure.status === 404) {
      setError(t("participant.registration.noPending"));
    } else {
      setError(t("common.error.generic"));
    }
  };

  const submitRegistration = async () => {
    if (busy || registerSeconds > 0) return;
    const live = accountGuard();
    setBusy(true);
    setError("");
    try {
      const data = await participantApi.register({ email: email.trim(), password });
      if (!live()) return;
      setPending(data);
      setEmail("");
      setPassword("");
      setAttemptsLeft(null);
      setRegisterLockUntil(null);
      setStage("verify");
    } catch (cause) {
      if (live()) handleError(cause, "register");
    } finally {
      if (live()) setBusy(false);
    }
  };

  const verify = async () => {
    if (busy || verifySeconds > 0) return;
    if (!/^[0-9]{6}$/.test(code)) {
      setError(t("participant.registration.codeFormat"));
      return;
    }
    const live = accountGuard();
    setBusy(true);
    setError("");
    try {
      // The same account, now verified, on a rotated session: the identity (and the lock) stay.
      const verified = await participantApi.verify(code);
      if (!live()) return;
      setCode("");
      setState({ me: verified });
      router.replace("/participant/result");
    } catch (cause) {
      if (live()) handleError(cause, "verify");
    } finally {
      if (live()) setBusy(false);
    }
  };

  const resend = async () => {
    if (busy || resendSeconds > 0) return;
    const live = accountGuard();
    setBusy(true);
    setError("");
    try {
      const data = await participantApi.resend();
      if (!live()) return;
      setPending(data);
      setCode("");
      setAttemptsLeft(null);
      setVerifyLockUntil(null);
      setResendLockUntil(null);
    } catch (cause) {
      if (live()) handleError(cause, "resend");
    } finally {
      if (live()) setBusy(false);
    }
  };

  return (
    <Screen testID="participant-register">
      <ReviewBanner />
      <Heading>
        {stage === "register"
          ? t("participant.registration.title")
          : t("participant.registration.codeTitle")}
      </Heading>
      <Body>{t("participant.registration.gateCopy")}</Body>
      {error ? (
        <Notice tone="attention" testID="register-error">
          {error}
        </Notice>
      ) : null}

      {stage === "register" ? (
        <Card>
          <Field
            testID="register-email"
            label={t("participant.registration.email")}
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            keyboardType="email-address"
          />
          <Field
            testID="register-password"
            label={t("participant.registration.password")}
            value={password}
            onChangeText={setPassword}
            autoComplete="new-password"
            secureTextEntry
          />
          <Caption>{t("participant.registration.passwordHint")}</Caption>
          <Button
            label={
              busy
                ? t("common.loading")
                : registerSeconds > 0
                  ? t("participant.registration.registerCountdown", {
                      count: String(registerSeconds),
                    })
                  : t("participant.registration.submit")
            }
            testID="register-submit"
            // The password policy is the server's (422): the form only refuses an empty field.
            disabled={busy || registerSeconds > 0 || !email.trim() || !password}
            onPress={() => void submitRegistration()}
          />
        </Card>
      ) : (
        <Card>
          <Text style={[type.small, styles.rtl, { color: colors.ink2 }]}>
            {t("participant.registration.sentTo")}
          </Text>
          {/* The masked address the API returned; the full address is not kept after sending. */}
          <Text
            testID="register-masked"
            style={[type.small, { color: colors.ink, writingDirection: "ltr", textAlign: "left" }]}
          >
            {pending?.emailMasked}
          </Text>
          <Field
            testID="register-code"
            label={t("participant.registration.code")}
            value={code}
            onChangeText={(value) => setCode(digitsOnly(value))}
            keyboardType="number-pad"
            autoComplete="one-time-code"
            maxLength={6}
          />
          {attemptsLeft !== null ? (
            <Caption testID="register-attempts">
              {t("participant.registration.attemptsLeft", { count: String(attemptsLeft) })}
            </Caption>
          ) : null}
          <Button
            label={
              busy
                ? t("common.loading")
                : verifySeconds > 0
                  ? t("participant.registration.verifyCountdown", { count: String(verifySeconds) })
                  : t("participant.registration.verify")
            }
            testID="register-verify"
            disabled={busy || code.length !== 6 || verifySeconds > 0}
            onPress={() => void verify()}
          />
          <Button
            variant="secondary"
            label={
              resendSeconds > 0
                ? t("participant.registration.resendCountdown", { count: String(resendSeconds) })
                : t("participant.registration.resend")
            }
            testID="register-resend"
            disabled={busy || resendSeconds > 0}
            onPress={() => void resend()}
          />
          {pending && Date.parse(pending.expiresAt) <= clockNow ? (
            <Notice>{t("participant.registration.expired")}</Notice>
          ) : null}
        </Card>
      )}

      <Card>
        <Body>{t("participant.registration.haveAccount")}</Body>
        <Button
          variant="secondary"
          label={t("participant.registration.signIn")}
          testID="register-sign-in"
          onPress={() => router.push("/login")}
        />
      </Card>
      <Button
        variant="secondary"
        label={t("mobile.tab.home")}
        onPress={() => router.replace(PARTICIPANT_HOME)}
      />
    </Screen>
  );
}
