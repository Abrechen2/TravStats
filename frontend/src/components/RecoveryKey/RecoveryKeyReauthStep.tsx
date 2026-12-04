import type { JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { recoveryKeyApi, type RevealedRecoveryKey } from "../../lib/api/recoveryKey";
import ReauthForm from "../Reauth/ReauthForm";

/**
 * Step 1 of the recovery-key flow: prove it is still you. Only then does the
 * server answer with the key.
 */
export default function RecoveryKeyReauthStep({
  notice,
  onRevealed,
}: {
  /** Shown above the form, e.g. after the half-hour confirm window ran out. */
  notice?: string | null;
  onRevealed: (revealed: RevealedRecoveryKey) => void;
}): JSX.Element {
  const { t } = useTranslation(["settings"]);
  return (
    <ReauthForm
      notice={notice}
      intro={t("settings:recoveryKey.reauth.intro")}
      submitLabel={t("settings:recoveryKey.reauth.submit")}
      onSubmit={async (proof) => onRevealed(await recoveryKeyApi.reveal(proof))}
    />
  );
}
