import TravTrackRecordingSection from "../../components/Settings/travtrack/TravTrackRecordingSection";
import TravTrackPlacesSection from "../../components/Settings/travtrack/TravTrackPlacesSection";
import TravTrackZonesSection from "../../components/Settings/travtrack/TravTrackZonesSection";
import TravTrackQualitySection from "../../components/Settings/travtrack/TravTrackQualitySection";
import TravTrackDetectSection from "../../components/Settings/travtrack/TravTrackDetectSection";
import CalendarSourcesSection from "../../components/Settings/suggestionSources/CalendarSourcesSection";
import PluginsSection from "../../components/Settings/suggestionSources/PluginsSection";
import TravTrackSourcesSection from "../../components/Settings/travtrack/TravTrackSourcesSection";
import TravTrackExportSection from "../../components/Settings/travtrack/TravTrackExportSection";
import TravTrackDeleteSection from "../../components/Settings/travtrack/TravTrackDeleteSection";
import TravTrackDiagSection from "../../components/Settings/travtrack/TravTrackDiagSection";
import type { SettingsSectionId } from "./settingsModel";
import type { useSettingsPage } from "../../components/Settings/useSettingsPage";

import ProfileSection from "../../components/Settings/ProfileSection";
import HomeSection from "../../components/Settings/HomeSection";
import DeleteAccountSection from "../../components/Settings/DeleteAccountSection";
import HomeAirportSection from "../../components/Settings/HomeAirportSection";
import DisplaySection from "../../components/Settings/DisplaySection";
import UnitsSection from "../../components/Settings/UnitsSection";
import CountryCountingCard from "../../components/Settings/CountryCountingCard";
import DefaultsSection from "../../components/Settings/DefaultsSection";
import NotificationsSection from "../../components/Settings/NotificationsSection";
import BackupSection from "../../components/Settings/BackupSection";
import AutoUpdateSection from "../../components/Settings/AutoUpdateSection";
import EnrichmentSection from "../../components/Settings/EnrichmentSection";
import ApiTokensSection from "../../components/Settings/ApiTokensSection";
import SecuritySection from "../../components/Settings/SecuritySection";
import DevicesSection from "../../components/Settings/DevicesSection";
import ImportSection from "../../components/Settings/ImportSection";
import TripsSection from "../../components/Settings/TripsSection";
import InboxSuggestionsSection from "../../components/Settings/InboxSuggestionsSection";
import ShareLinksSection from "../../components/Settings/ShareLinksSection";
import CalendarFeedSection from "../../components/Settings/CalendarFeedSection";
import PeopleSection from "../../components/Settings/people/PeopleSection";
import { ShareChangesModeCard } from "../../components/Settings/ShareChangesModeRow";
import FeaturesSection from "../../components/Settings/FeaturesSection";
import CruisePreferencesSection from "../../components/Settings/CruisePreferencesSection";
import LodgingRatingsSection from "../../components/Settings/LodgingRatingsSection";
import LoyaltySection from "../../components/Settings/LoyaltySection";
import DomainsSection from "../../components/Settings/DomainsSection";
import PlanningSection from "../../components/Settings/PlanningSection";
import VisibilitySection from "../../components/Settings/VisibilitySection";
import ServicesPage from "../../components/Services/ServicesPage";
import LegacyServiceSummary from "../../components/ExternalServices/LegacyServiceSummary";

type SettingsPageState = ReturnType<typeof useSettingsPage>;

interface SettingsSectionSwitchProps {
  section: SettingsSectionId;
  page: SettingsPageState;
}

/**
 * Renders one section. Kept apart from the page so the page is about
 * navigation — which group, which sections, which are gated — and this file is
 * about wiring, which is the part that grows with every new setting.
 */
export default function SettingsSectionSwitch({
  section,
  page,
}: SettingsSectionSwitchProps): JSX.Element | null {
  const isAdmin = page.user?.isAdmin ?? false;

  switch (section) {
    case "profile":
      return (
        <div className="space-y-4">
          <ProfileSection
            profile={page.profile}
            uploadingProfilePicture={page.uploadingProfilePicture}
            removingProfilePicture={page.removingProfilePicture}
            avatarError={page.avatarError}
            onAvatarUpload={page.handleAvatarUpload}
            onAvatarDelete={page.handleAvatarDelete}
          />
        </div>
      );
    case "home":
      return <HomeSection />;
    case "deletion":
      return <DeleteAccountSection />;
    case "security":
      return <SecuritySection onChangePassword={() => page.setShowPasswordModal(true)} />;
    case "visibility":
      return <VisibilitySection />;
    case "apitokens":
      return <ApiTokensSection />;
    case "devices":
      return <DevicesSection />;
    case "notifications":
      return <NotificationsSection />;
    case "display":
      return <DisplaySection display={page.display} />;
    case "units":
      return <UnitsSection units={page.units} baseCurrency={page.baseCurrency} />;
    case "domains":
      // The module switch and the domain colour, one row per domain
      // (forgejo#321): they were two sections that listed the same domains
      // twice, a screen apart.
      return <DomainsSection />;
    case "planning":
      return <PlanningSection />;
    case "countryCounting":
      return <CountryCountingCard />;
    case "backup":
      // Sicherung and Mitnehmen: the server's last backup for everyone, the
      // account's own copy on WebDAV, and what the account downloads.
      return <BackupSection />;
    case "import":
      return <ImportSection />;
    case "trips":
      return <TripsSection />;
    case "suggestions":
      // Which suggestions the inbox offers at all (forgejo#306).
      return <InboxSuggestionsSection />;
    case "people":
      // One list of people (owner, 2026-11-20): companions, linked accounts, people on other
      // servers, and the per-person consents (trips, leaderboard totals, encrypted hand-over).
      return (
        <>
          <PeopleSection />
          {/* "Änderungen geteilter Reisen" (owner, 2026-11-28). */}
          <ShareChangesModeCard />
        </>
      );
    case "shareLinks":
      // Public share links (forgejo#281): own links and a pointer to administration.
      return <ShareLinksSection isAdmin={isAdmin} />;
    case "calendarFeed":
      // The calendar subscription (forgejo#310), released from beta (forgejo#390).
      return <CalendarFeedSection />;
    case "dawarich":
      // The connection itself is edited under Dienste (settings redesign, package 5).
      return <LegacyServiceSummary serviceId="dawarich" scope="account" />;
    case "ttRecording":
      return <TravTrackRecordingSection />;
    case "ttPlaces":
      return <TravTrackPlacesSection />;
    case "ttZones":
      return <TravTrackZonesSection />;
    case "ttQuality":
      return <TravTrackQualitySection />;
    case "ttDetect":
      return <TravTrackDetectSection />;
    case "ttCalendar":
      return <CalendarSourcesSection />;
    case "ttPlugins":
      return <PluginsSection />;
    case "ttSources":
      return <TravTrackSourcesSection />;
    case "ttExport":
      return <TravTrackExportSection />;
    case "ttDelete":
      return <TravTrackDeleteSection />;
    case "ttDiag":
      return <TravTrackDiagSection />;
    case "externalServices":
      // The account's own page: its half of the catalogue, whoever is looking (an admin has the server's on "Dienste").
      return <ServicesPage isAdmin={false} side="account" />;
    case "homeAirport":
      return <HomeAirportSection view="airports" />;
    case "defaults":
      return <DefaultsSection defaults={page.defaults} />;
    case "features":
      return <FeaturesSection />;
    case "enrichment":
      return (
        <EnrichmentSection
          historicalEnrichmentSettings={page.historicalEnrichmentSettings}
          loadState={page.serverSettingsLoad}
          onRetryLoad={page.reloadServerSettings}
          onSave={page.saveHistoricalEnrichmentSettings}
        />
      );
    case "autoupdate":
      return (
        <AutoUpdateSection
          autoUpdateSettings={page.autoUpdateSettings}
          loadState={page.serverSettingsLoad}
          onRetryLoad={page.reloadServerSettings}
          onSave={page.saveAutoUpdateSettings}
          flightDataAvailable={
            page.apiKeysStatus
              ? Object.values(page.apiKeysStatus).some((provider) => provider.hasAccess)
              : null
          }
        />
      );
    case "cruisePreferences":
      return <CruisePreferencesSection cruise={page.cruise} />;
    case "lodgingRatings":
      return <LodgingRatingsSection />;
    case "loyalty":
      return <LoyaltySection />;
    default:
      return null;
  }
}
