import type { JSX } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "../../hooks/useTranslation";

/**
 * "Keine Foto-Bibliothek verbunden" — the calm state of an account that has no
 * photo library: neither its own Immich/PhotoPrism connection nor the admin's
 * instance library lent to it (sources review M4). Not an error: nothing
 * failed, so it says what is missing and where the account's own connection
 * is set up.
 */
export default function NoPhotoLibraryNote(): JSX.Element {
  const { t } = useTranslation(["immich"]);
  return (
    <p className="t-caption" data-testid="no-photo-library">
      {t("immich:noLibrary.text")}{" "}
      <Link
        to="/settings/dienstek?service=immich"
        className="underline"
        style={{ color: "var(--ts-accent)" }}
      >
        {t("immich:noLibrary.link")}
      </Link>
    </p>
  );
}
