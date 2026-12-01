import { Redirect, Stack, usePathname } from "expo-router";
import { useColors } from "@/lib/theme";
import { useStore } from "@/lib/use-store";
import { useLock } from "@/lib/lock";
import { isParticipantAccount, PARTICIPANT_HOME } from "@/lib/account";

/**
 * The reviewer surface. A participant account never reaches a review screen: it is sent to its own
 * surface before anything here mounts (the two surfaces do not cross, D35).
 */
export default function AppLayout() {
  const pathname = usePathname();
  const { me, epoch, consentRecovery } = useStore();
  const { locked } = useLock();
  const colors = useColors();
  if (me && isParticipantAccount(me)) return <Redirect href={PARTICIPANT_HOME} />;
  if (!me?.roles.includes("reviewer") || !me.permissions.includes("review.comment"))
    return <Redirect href="/login" />;
  if (locked) return <Redirect href="/lock" />;
  if ((consentRecovery || me.pendingConsents.length) && pathname !== "/consents")
    return <Redirect href="/consents" />;
  return (
    <Stack
      key={epoch}
      screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}
    />
  );
}
