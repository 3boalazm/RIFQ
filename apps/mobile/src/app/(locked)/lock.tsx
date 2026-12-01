import { PrivacyReady } from "@/components/PrivacyReady";
import { Redirect, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { t } from "@/lib/copy";
import { deviceLock, useLock } from "@/lib/lock";
import { useStore } from "@/lib/use-store";
import { Button, Field, Heading, Screen, ProblemNotice } from "@/components/kit";
import { endAccount, api } from "@/lib/api";
import { entryRoute } from "@/lib/account";

export default function LockScreen() {
  const { configured, obscured } = useLock();
  const { me } = useStore();
  const router = useRouter();
  const [pin, setPin] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [failed, setFailed] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  useEffect(() => {
    if (obscured) {
      setPin("");
      setConfirmation("");
      setFailed(false);
    }
  }, [obscured]);
  if (!me) return <Redirect href="/login" />;
  return (
    <Screen testID="lock-screen" brand={false}>
      <PrivacyReady />
      <Heading>{configured ? t("mobile.stealth.locked") : t("mobile.stealth.setup")}</Heading>
      <Field
        label={t("mobile.stealth.pin")}
        value={pin}
        onChangeText={setPin}
        secureTextEntry
        keyboardType="number-pad"
        maxLength={6}
      />
      {!configured ? (
        <Field
          label={t("mobile.stealth.confirm")}
          value={confirmation}
          onChangeText={setConfirmation}
          secureTextEntry
          keyboardType="number-pad"
          maxLength={6}
        />
      ) : null}
      {failed ? <ProblemNotice title={t("mobile.stealth.invalid")} /> : null}
      <Button
        label={configured ? t("mobile.stealth.unlock") : t("mobile.stealth.save")}
        onPress={() => {
          const ok = configured ? deviceLock.unlock(pin) : deviceLock.configure(pin, confirmation);
          setPin("");
          setConfirmation("");
          setFailed(!ok);
          if (ok) router.replace(entryRoute(me));
        }}
      />
      <Button
        label={t("nav.logout")}
        disabled={signingOut}
        variant="secondary"
        onPress={() => {
          setSigningOut(true);
          setSignOutFailed(false);
          void api.auth
            .logout()
            .then(() => {
              endAccount();
              router.replace("/login");
            })
            .catch(() => setSignOutFailed(true))
            .finally(() => setSigningOut(false));
        }}
      />
      {signOutFailed ? <ProblemNotice title={t("common.error.generic")} /> : null}
    </Screen>
  );
}
