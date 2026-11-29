import { Redirect, Stack, usePathname } from "expo-router";
import { useColors } from "@/lib/theme";
import { useStore } from "@/lib/use-store";
import { useLock } from "@/lib/lock";

export default function AppLayout() {
  const pathname = usePathname();
  const { me, epoch, consentRecovery } = useStore();
  const { locked } = useLock();
  const colors = useColors();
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
