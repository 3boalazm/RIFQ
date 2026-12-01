import { ConsentsGate } from "@/components/ConsentsGate";
import { PARTICIPANT_HOME } from "@/lib/account";

/** The participant privacy notice (D35): the API gates every participant operation until accepted. */
export default function ParticipantConsentsScreen() {
  return <ConsentsGate homeHref={PARTICIPANT_HOME} />;
}
