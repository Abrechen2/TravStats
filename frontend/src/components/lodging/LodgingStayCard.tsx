import { useState } from "react";
import type { JSX } from "react";
import OverflowMenu from "../ui/OverflowMenu";
import { useChangeHistoryMenu } from "../changeHistory/useChangeHistoryMenu";
import ProvenanceDialog from "../provenance/ProvenanceDialog";
import { usePackageSplit } from "../bookings/usePackageSplit";
import { useTranslation } from "../../hooks/useTranslation";
import { useSettingsStore } from "../../store/settingsStore";
import { formatRatingText } from "../../lib/lodgingFormat";
import { formatStayPeriod, hasUnknownLength, stayNights } from "../../lib/lodgingDateDisplay";
import { stayBasePrice } from "../../lib/lodging/staysListModel";
import { formatCurrency } from "../../lib/units";
import type { StayMembershipSource } from "../../shared/membershipDerivation";
import type { LodgingStay } from "../../types/lodging";
import { LodgingStayDetails } from "./LodgingStayDetails";

interface LodgingStayCardProps {
  stay: LodgingStay;
  onEdit?: (stay: LodgingStay) => void;
  /**
   * Asks the CALLER to start the deletion — it owns the confirmation, so a
   * stay is never removed by the click that mentions it. Omitted where the
   * card is read-only.
   */
  onDelete?: (stay: LodgingStay) => void;
  /** A restore from the stay's history wrote a value: the page reloads. */
  onHistoryRestored?: () => void;
  /** Resolved from `stay.tripId` by the caller (a stay only stores the id).
   * Undefined when unresolved/not linked — the pill is skipped either way. */
  tripName?: string;
  /**
   * The programme name resolved by the caller via `deriveStayMembership` —
   * NOT read from `stay.membershipId` directly. That column is an override
   * only; the migration nulled it for every stay whose stored card already
   * matched what derivation now produces, so a raw read would make the chip
   * vanish for the normal case. Undefined (no chip) when derivation resolves
   * to "none".
   */
  membershipName?: string;
  /** How `membershipName` was resolved — shown as a small qualifier next to the chip. */
  membershipSource?: StayMembershipSource;
  /**
   * Re-read the stay after its origin was saved. The origin ("aus der Erinnerung") is edited from
   * this card's ⋯; leave it out where the card is read-only.
   */
  onProvenanceSaved?: () => void;
  /** Starts open (the stay a package link points at). */
  defaultExpanded?: boolean;
}

/**
 * One stay as a row of the compact list (owner-approved design "A · Kompakte Liste"): date range,
 * nights, room and trip in short, the price in the base currency and the stay's rating, then ONE
 * ⋯ in a fixed right column. Tapping the row opens {@link LodgingStayDetails}. Nothing wraps under
 * chips: the middle column truncates.
 */
export function LodgingStayCard({
  stay,
  onEdit,
  onDelete,
  onHistoryRestored,
  tripName,
  membershipName,
  membershipSource,
  onProvenanceSaved,
  defaultExpanded = false,
}: LodgingStayCardProps): JSX.Element {
  const { t, i18n } = useTranslation(["lodging", "common", "provenance"]);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [managingPhotos, setManagingPhotos] = useState(false);
  const [editingOrigin, setEditingOrigin] = useState(false);
  const packageSplit = usePackageSplit();
  const changeHistory = useChangeHistoryMenu({
    entityType: "lodgingStay",
    entityId: stay.id,
    onRestored: onHistoryRestored,
  });
  const baseCurrency = useSettingsStore((st) => st.baseCurrency);
  const period = formatStayPeriod(stay, i18n.language, t);
  const basePrice = stayBasePrice(stay, baseCurrency);
  // A stay paid in another currency shows what was paid AND the base amount at the payment day's
  // stored snapshot (never today's rate); without a snapshot only the original is stated.
  const foreign = stay.totalPrice !== null && stay.currency !== baseCurrency;
  const priceText = foreign
    ? [
        formatCurrency(stay.totalPrice as number, stay.currency),
        basePrice !== null ? formatCurrency(basePrice, baseCurrency) : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : basePrice !== null
      ? formatCurrency(basePrice, baseCurrency)
      : "";
  const roomAndTrip = [stay.roomCategory, stay.tripId ? tripName : undefined]
    .filter(Boolean)
    .join(" · ");
  const cell = "whitespace-nowrap";

  return (
    <div
      className="rounded-md border border-[var(--color-border)] bg-[var(--bg-surface)]"
      data-testid={`stay-card-${stay.id}`}
    >
      <div className="flex items-stretch">
        <button
          type="button"
          aria-expanded={expanded}
          data-testid={`stay-toggle-${stay.id}`}
          onClick={() => setExpanded((v) => !v)}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left text-sm"
        >
          <span className={`${cell} font-semibold text-[var(--text-primary)]`}>{period.label}</span>
          <span className={`${cell} text-xs text-[var(--text-muted)]`}>
            {/* A stay nobody knows the length of shows that, not "0 nights". */}
            {hasUnknownLength(stay)
              ? t("lodging:period.unknownLength")
              : t("lodging:field.nightsCount", { count: stayNights(stay) })}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-muted)]">
            {roomAndTrip}
          </span>
          <span
            data-testid={`stay-row-price-${stay.id}`}
            className={`${cell} text-xs text-[var(--text-primary)]`}
          >
            {priceText}
          </span>
          <span
            data-testid={`stay-row-rating-${stay.id}`}
            className={`${cell} w-12 text-right text-sm font-semibold`}
            style={{ color: "var(--star)" }}
          >
            {formatRatingText(stay.ratingOverall)}
          </span>
        </button>
        {/* The one menu of the row, in a fixed column. Every former card action, plus the photos'. */}
        <div className="flex w-11 shrink-0 items-center justify-center">
          <OverflowMenu
            label={t("lodging:stay.menuLabel")}
            testId={`stay-menu-${stay.id}`}
            entries={[
              ...(onEdit
                ? [
                    {
                      key: "edit",
                      testId: `stay-edit-${stay.id}`,
                      label: t("common:buttons.edit"),
                      onSelect: () => onEdit(stay),
                    },
                  ]
                : []),
              {
                key: "photos",
                testId: `stay-photos-manage-${stay.id}`,
                label: t("common:entryPhotos.manage"),
                onSelect: () => {
                  setExpanded(true);
                  setManagingPhotos(true);
                },
              },
              ...(onProvenanceSaved
                ? [
                    {
                      key: "provenance",
                      testId: `stay-provenance-${stay.id}`,
                      label: t("provenance:editor.menu"),
                      onSelect: () => setEditingOrigin(true),
                    },
                  ]
                : []),
              ...(packageSplit.entry ? [packageSplit.entry] : []),
              ...(onHistoryRestored ? [changeHistory.entry] : []),
              ...(onDelete
                ? [
                    {
                      key: "delete",
                      testId: `stay-delete-${stay.id}`,
                      label: t("common:buttons.delete"),
                      danger: true,
                      onSelect: () => onDelete(stay),
                    },
                  ]
                : []),
            ]}
          >
            {onHistoryRestored && changeHistory.node}
            {editingOrigin && (
              <ProvenanceDialog
                entryType="lodgingStay"
                entry={stay}
                onClose={() => setEditingOrigin(false)}
                onSaved={() => onProvenanceSaved?.()}
              />
            )}
          </OverflowMenu>
        </div>
      </div>
      {expanded && (
        <LodgingStayDetails
          stay={stay}
          tripName={tripName}
          membershipName={membershipName}
          membershipSource={membershipSource}
          packageController={packageSplit.controller}
          managingPhotos={managingPhotos}
          onManagingPhotosChange={setManagingPhotos}
        />
      )}
    </div>
  );
}
