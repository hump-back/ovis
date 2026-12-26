import { useState } from "react";

import { useT } from "../lib/i18n.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { SettingsRow } from "./SettingsControls.tsx";

export function SignOutRow({ onSignOut, label }: { onSignOut: () => Promise<void>; /** the row's and its button's name, beside another Sign out on the page */ label?: string }) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <SettingsRow label={label ?? t("Sign out")} description={t("Forget this browser's sign-in. Getting back in takes the access token or a pairing code.")}>
        <button type="button" className="btn" onClick={() => setConfirming(true)}>{label ?? t("Sign out")}</button>
      </SettingsRow>
      {confirming && <ConfirmDialog title={t("Sign out of this browser?")} body={t("Getting back in takes the access token, or a pairing code from the PC: Settings → PCs & devices there, or the pair command in its terminal.")} confirmLabel={t("Sign out")} onClose={() => setConfirming(false)} onConfirm={onSignOut} />}
    </>
  );
}
