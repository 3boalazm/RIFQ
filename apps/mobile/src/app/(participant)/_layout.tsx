import { Redirect, Stack, usePathname } from "expo-router";
import { isParticipantAccount, PARTICIPANT_CONSENTS } from "@/lib/account";
import { useColors } from "@/lib/theme";
import { useStore } from "@/lib/use-store";
import { useLock } from "@/lib/lock";

/**
 * The participant surface: signed in (a guest session counts), not a staff account, unlocked when
 * a PIN is set (optional for participants, D62; reviewers must set one), and the privacy notice
 * accepted. A staff account never reaches a participant screen — it is sent to
 * the reviewer surface, which applies its own gate. The stack is keyed by the account epoch, so a
 * different identity never inherits a mounted screen or its state.
 */
export default function ParticipantLayout() {
  const pathname = usePathname();
  const { me, epoch, consentRecovery } = useStore();
  const { locked, configured } = useLock();
  const colors = useColors();
  if (!me) return <Redirect href="/login" />;
  if (!isParticipantAccount(me)) return <Redirect href="/home" />;
  // The PIN is optional for a participant (D62): the lock applies once one has been set.
  if (locked && configured) return <Redirect href="/lock" />;
  if ((consentRecovery || me.pendingConsents.length) && pathname !== PARTICIPANT_CONSENTS)
    return <Redirect href={PARTICIPANT_CONSENTS} />;
  return (
    <Stack
      key={epoch}
      screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}
    />
  );
}
