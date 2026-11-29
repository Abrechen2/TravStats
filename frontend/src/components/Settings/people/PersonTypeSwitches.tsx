import { useEffect, useState, type JSX } from "react";

import { useTranslation } from "../../../hooks/useTranslation";
import { sharingApi, type ShareTypePerson, type ShareTypePrefs } from "../../../lib/api/sharing";
import { logger } from "../../../lib/logger";
import { Switch } from "../../ui/Field";

const NS = "sharing:friends.switches";

/**
 * "Orte teilen" and "Dokumente teilen" for one sharing person (owner, 2026-11-29): on for every
 * connection until switched off; off holds that person's place visits (or documents) back in both
 * directions on this server. A failed load or save says so beside the switches.
 */
export function PersonTypeSwitches({
  person,
  idPrefix,
  disabled,
}: {
  person: ShareTypePerson;
  idPrefix: string;
  disabled: boolean;
}): JSX.Element {
  const { t } = useTranslation(["sharing"]);
  const [prefs, setPrefs] = useState<ShareTypePrefs | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const { kind, id } = person;

  useEffect(() => {
    let live = true;
    const load = async (): Promise<void> => {
      try {
        const read = await sharingApi.typePrefs({ kind, id });
        if (live) setPrefs(read);
      } catch (error) {
        logger.warn("Loading the type-sharing switches failed", error);
        if (live) setFailed(true);
      }
    };
    void load();
    return () => {
      live = false;
    };
  }, [kind, id]);

  const toggle = async (key: keyof ShareTypePrefs, on: boolean): Promise<void> => {
    setSaving(true);
    setFailed(false);
    try {
      setPrefs(await sharingApi.setTypePrefs({ kind, id }, { [key]: on }));
    } catch (error) {
      logger.warn("Saving a type-sharing switch failed", error);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <Switch
        id={`${idPrefix}-places`}
        checked={prefs?.places ?? true}
        disabled={disabled || saving || prefs === null}
        label={t(`${NS}.places.label`)}
        onChange={(on) => void toggle("places", on)}
      />
      <Switch
        id={`${idPrefix}-documents`}
        checked={prefs?.documents ?? true}
        disabled={disabled || saving || prefs === null}
        label={t(`${NS}.documents.label`)}
        onChange={(on) => void toggle("documents", on)}
      />
      <p className="t-caption">{t(`${NS}.typesNote`)}</p>
      {failed && (
        <p role="alert" className="t-caption" style={{ color: "var(--danger)" }}>
          {t(`${NS}.typesError`)}
        </p>
      )}
    </div>
  );
}
