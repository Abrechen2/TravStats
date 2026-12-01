import type { JSX } from "react";

import { useTranslation } from "../../hooks/useTranslation";
import { useRatingCategories } from "../../hooks/useRatingCategories";
import { storedRatingsOf } from "../../shared/ratingDerivation";
import { useSettingsStore } from "../../store/settingsStore";
import { formatRatingText, formatStayPriceDisplay } from "../../lib/lodgingFormat";
import { hasUnknownLength, stayNights } from "../../lib/lodgingDateDisplay";
import type { StayMembershipSource } from "../../shared/membershipDerivation";
import type { LodgingStay } from "../../types/lodging";
import { deadlineFacts } from "../../lib/deadlines";
import { dateLocaleForLanguage } from "../../lib/units";
import Chip from "../ui/Chip";
import { Icon } from "../ui/Icon";
import Toggletip from "../ui/Toggletip";
import DocumentsSection from "../documents/DocumentsSection";
import EntryPhotos from "../common/EntryPhotos";
import ProvenanceLine from "../provenance/ProvenanceLine";
import PurposeChip from "../purpose/PurposeChip";
import { PackageBookingCard } from "../bookings/PackageBookingCard";
import type { usePackageSplit } from "../bookings/usePackageSplit";
import { StayStatusPill } from "./StayStatusPill";
import { StayNightPriceLine } from "./StayNightPriceLine";

interface Props {
  stay: LodgingStay;
  tripName?: string;
  membershipName?: string;
  membershipSource?: StayMembershipSource;
  packageController: ReturnType<typeof usePackageSplit>["controller"];
  /** The photo strip is in manage mode (switched on by the row's ⋯). */
  managingPhotos: boolean;
  onManagingPhotosChange: (managing: boolean) => void;
}

/**
 * What a stay row opens to: purpose, trip, loyalty, board, the FX readout, the room rate, the
 * booking number, the category ratings, notes, the photo strip and the documents. Mounted only
 * while the row is open, so a house with a hundred stays does not fetch a hundred photo lists.
 *
 * The price readout is the distinctive part: a stay is billed in the hotel's own currency and the
 * server snapshots the conversion at check-in. The snapshot's four fields are null TOGETHER when
 * the rate lookup failed, and then only the plain original price is shown (`formatStayPriceDisplay`).
 */
export function LodgingStayDetails({
  stay,
  tripName,
  membershipName,
  membershipSource,
  packageController,
  managingPhotos,
  onManagingPhotosChange,
}: Props): JSX.Element {
  const { t, i18n } = useTranslation(["lodging", "common", "provenance"]);
  const { labelOf } = useRatingCategories();
  const baseCurrency = useSettingsStore((st) => st.baseCurrency);
  const nights = stayNights(stay);
  const deadlineLocale = dateLocaleForLanguage(i18n.language);
  const { original, fxReadout, marker } = formatStayPriceDisplay(
    {
      totalPrice: stay.totalPrice,
      currency: stay.currency,
      totalPriceBase: stay.totalPriceBase,
      fxRate: stay.fxRate,
      fxRateDate: stay.fxRateDate,
      fxBaseCurrency: stay.fxBaseCurrency,
      // Without the source the formatter labels an ECB rate, a CDN rate and a typed one all "EZB".
      fxSource: stay.fxSource,
    },
    i18n.language,
    {
      ecb: t("lodging:fx.source"),
      market: t("lodging:fx.sourceMarket"),
      manual: t("lodging:fx.markerManual"),
      none: t("lodging:fx.markerNone"),
    },
    baseCurrency
  );
  // The hover text names the same source the readout does — one derivation.
  const readoutTitle =
    stay.fxSource === "manual"
      ? t("lodging:fx.tooltipManual", { rate: stay.fxRate ?? "" })
      : stay.fxSource === "cdn"
        ? t("lodging:fx.tooltipMarket")
        : t("lodging:fx.tooltip");

  return (
    <div
      className="flex flex-col gap-2 border-t border-[var(--color-border)] px-3 pb-3 pt-2"
      data-testid={`stay-details-${stay.id}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <StayStatusPill status={stay.status} testId={`stay-status-${stay.id}`} />
        <PurposeChip entry={stay} />
        {stay.isAwardStay && (
          <Chip size="sm" tone="accent">
            {t("lodging:field.awardStay")}
          </Chip>
        )}
        {stay.tripId && tripName && (
          <Chip size="sm" tone="accent" testId={`stay-trip-pill-${stay.id}`} icon="luggage">
            {t("lodging:field.trip")}: {tripName}
          </Chip>
        )}
        {membershipName !== undefined && (
          <span
            data-testid={`stay-membership-chip-${stay.id}`}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border)] bg-[var(--bg-surface-2,transparent)] px-2 py-0.5 text-xs text-[var(--text-muted)]"
          >
            <Icon name="award" size={14} /> {membershipName}
            {membershipSource && membershipSource !== "none" && (
              <span className="text-[var(--text-faint,#5c6878)]">
                ({t(`lodging:field.membershipSource.${membershipSource}`)})
              </span>
            )}
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-muted)]">
        {stay.board && (
          <span>
            {t("lodging:field.board")}:{" "}
            <b className="text-[var(--text-primary)]">{t(`lodging:board.${stay.board}`)}</b>
          </span>
        )}
        {stay.bookingReference && (
          <span>
            {t("lodging:field.bookingReference")}: {stay.bookingReference}
          </span>
        )}
        {Object.entries(storedRatingsOf(stay)).map(([key, value]) => (
          <span key={key} data-testid={`stay-rating-${stay.id}-${key}`}>
            {labelOf(key)}: <b className="text-[var(--text-primary)]">{formatRatingText(value)}</b>
          </span>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span
          data-testid={`stay-price-${stay.id}`}
          className="font-semibold text-[var(--text-primary)]"
        >
          {original}
        </span>
        {fxReadout !== null && (
          <Toggletip
            data-testid={`stay-fx-readout-${stay.id}`}
            triggerClassName="text-[var(--fx,#6ab7d8)]"
            content={readoutTitle}
          >
            {fxReadout}
          </Toggletip>
        )}
        {marker !== null && (
          <Toggletip
            data-testid={`stay-fx-marker-${stay.id}`}
            triggerClassName="rounded border border-[var(--border)] px-1 py-px text-[10px] text-[var(--text-muted)]"
            content={
              stay.fxSource === "manual"
                ? t("lodging:fx.tooltipManual", { rate: stay.fxRate ?? "" })
                : t("lodging:fx.tooltipNone")
            }
          >
            {marker}
          </Toggletip>
        )}
      </div>

      <StayNightPriceLine stay={stay} nights={hasUnknownLength(stay) ? null : nights} />

      {deadlineFacts(stay.times, t, deadlineLocale)
        .filter((fact) => fact.value !== null)
        .map((fact) => (
          <p key={fact.label} className="text-xs text-[var(--text-muted)]">
            {fact.label}: {fact.value}
          </p>
        ))}
      {stay.bookingId && (
        <PackageBookingCard
          bookingId={stay.bookingId}
          highlight={{ kind: "stay", id: stay.id }}
          controller={packageController}
        />
      )}
      {stay.notes && (
        <p className="whitespace-pre-wrap text-xs text-[var(--text-muted)]">{stay.notes}</p>
      )}
      <ProvenanceLine entry={stay} className="t-caption" />
      {/* Photos and documents hang off the STAY, never the house (owner, 2026-11-22). */}
      <EntryPhotos
        kind="stay"
        entryId={stay.id}
        compact
        managing={managingPhotos}
        onManagingChange={onManagingPhotosChange}
      />
      <DocumentsSection layout="inline" entry={{ type: "lodgingStay", id: stay.id }} />
    </div>
  );
}
