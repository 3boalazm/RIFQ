import { useRouter } from "expo-router";
import { useState } from "react";
import { t } from "@/lib/copy";
import { api, endAccount } from "@/lib/api";
import {
  Body,
  Button,
  Card,
  EmptyState,
  Heading,
  ProblemNotice,
  ReviewBanner,
  Screen,
} from "@/components/kit";

/**
 * The states that replace a participant screen. Each is reached because the server refused, not
 * because the client guessed: the surface is off (403 PARTICIPANT_SURFACE_DISABLED), the account is
 * staff (403 PARTICIPANT_ONLY), or the age answer was under 18 (403 UNDER_18, nothing stored).
 * Each says only what is true; the one way on from here is to leave the session.
 */
export type ParticipantStop = "unavailable" | "staff" | "under18";

export function ParticipantStopScreen({ stop }: { stop: ParticipantStop }) {
  return (
    <Screen testID={`participant-${stop}`}>
      <ReviewBanner />
      {stop === "under18" ? (
        <Card>
          <Heading level={2}>{t("participant.under18.title")}</Heading>
          <Body>{t("participant.under18.body")}</Body>
        </Card>
      ) : stop === "staff" ? (
        <EmptyState title={t("participant.staff.title")} body={t("participant.staff.body")} />
      ) : (
        <EmptyState
          title={t("participant.unavailable.title")}
          body={t("participant.unavailable.body")}
        />
      )}
      <SignOutButton />
    </Screen>
  );
}

/** Revokes the API session, then drops everything the app holds for the account. */
export function SignOutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <>
      <Button
        label={t("nav.logout")}
        variant="secondary"
        testID="participant-logout"
        disabled={busy}
        onPress={() => {
          setBusy(true);
          setFailed(false);
          void api.auth
            .logout()
            .then(() => {
              endAccount();
              router.replace("/login");
            })
            .catch(() => setFailed(true))
            .finally(() => setBusy(false));
        }}
      />
      {failed ? <ProblemNotice title={t("common.error.generic")} /> : null}
    </>
  );
}

/** A failed read: the title and one retry, never the exception's text. */
export function LoadFailure({ onRetry }: { onRetry: () => void }) {
  return (
    <ProblemNotice
      title={t("state.error.title")}
      detail={t("common.error.generic")}
      onRetry={onRetry}
    />
  );
}
