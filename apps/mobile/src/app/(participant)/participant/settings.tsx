import { AccountSettings } from "@/components/AccountSettings";
import { PARTICIPANT_HOME } from "@/lib/account";

/** Theme, the PIN lock and sign-out, the same as on the reviewer surface. */
export default function ParticipantSettingsScreen() {
  return <AccountSettings homeHref={PARTICIPANT_HOME} />;
}
