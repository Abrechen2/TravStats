/**
 * The account read model (forgejo#392, `GET /settings/external-services`):
 * what THIS account may connect or bring, where each request would be served
 * from, and which cloud AI providers it has consented to. Nothing here calls out.
 */
import {
  GLOBAL_PHOTO_LIBRARY_SERVICE_IDS,
  mayUseGlobalPhotoLibrary,
} from "../photoSource/globalLibraryGrant";
import { prisma } from "../../db";
import { resolveRouting, type RoutingResolution } from "../tour/routing/resolveProvider";
import { isLocalLlmHost } from "../llm/llmEndpoint";
import { AI_SERVICES, CONNECTION_IDS, SERVICES, getService } from "./catalogue";
import { isEnabled, loadAdminState, type AdminState } from "./adminView";
import { hasValue, viewField, type FieldSource, type FieldView } from "./fields";
import { parsePrefs } from "./policy";
import { currentConsentDestination } from "./consentBinding";
import { quotaFor, type QuotaView } from "./quota";
import { loadAllTests, type LastTest } from "./tests";
import type { Recommended, ServiceDef } from "./types";

export type EffectiveSource = "account" | "instance" | "none" | "off";

export interface AccountServiceView {
  id: string;
  recommended: Recommended;
  /** Where to get a key; null when there is nothing to get. Same value the admin view carries. */
  getKeyUrl: string | null;
  effectiveSource: EffectiveSource;
  accountDisabled: boolean;
  configured: boolean;
  lastTest: LastTest | null;
  quota: QuotaView | null;
  fields: FieldView[];
}

const FIXED_DESTINATION: Record<string, string> = {
  openai: "api.openai.com",
  anthropic: "api.anthropic.com",
  google: "generativelanguage.googleapis.com",
};

function hostOf(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function instanceHas(service: ServiceDef, src: FieldSource): boolean {
  return (
    service.requiredFields.length > 0 &&
    service.requiredFields.every((key) => {
      const f = service.fields.find((x) => x.key === key);
      return f ? hasValue(f, src) : false;
    })
  );
}

/** Whether the instance itself holds a complete configuration for this service. */
export function instanceProvides(service: ServiceDef, state: AdminState): boolean {
  return instanceHas(service, { admin: state.admin, smtp: state.smtp });
}

/** Where a request of this account would be served from, account → instance → none. */
export function effectiveSourceFor(
  service: ServiceDef,
  state: AdminState,
  prefs: ReturnType<typeof parsePrefs>,
  accountHas: boolean,
  /** False when the instance tier is not this account's to use (the admin's photo library, M4). */
  instanceAllowed = true
): EffectiveSource {
  if (state.policy.disabled.includes(service.id) || prefs.disabled.includes(service.id)) {
    return "off";
  }
  const accountMayBring = service.connection
    ? !state.policy.connectionsForbidden.includes(service.id)
    : !state.policy.accountKeysForbidden.includes(service.id);
  if (accountHas && accountMayBring) return "account";
  if (instanceAllowed && instanceHas(service, { admin: state.admin, smtp: state.smtp })) {
    return "instance";
  }
  return "none";
}

export async function accountHasCredential(
  service: ServiceDef,
  userRow: Record<string, unknown> | null,
  userId: string
): Promise<boolean> {
  if (service.id === "strava") return !!userRow?.stravaAccessToken;
  if (service.id === "webdav") {
    const sync = await prisma.userWebdavSync.findUnique({
      where: { userId },
      select: { url: true, passwordEncrypted: true },
    });
    return !!sync?.url && !!sync.passwordEncrypted;
  }
  return (
    service.requiredFields.length > 0 &&
    service.requiredFields.every((key) => {
      const f = service.accountFields.find((x) => x.key === key);
      return f ? hasValue(f, { user: userRow }) : false;
    })
  );
}

/**
 * What routing does for THIS account — the same resolution the route handlers
 * run, so the card text and the actual request cannot disagree.
 */
export interface RoutingView {
  mode: RoutingResolution["mode"];
  selected: RoutingResolution["selected"];
  /** The provider that would answer this account's request; null when none. */
  providerId: "openrouteservice" | "graphhopper" | "custom" | null;
  keySource: RoutingResolution["keySource"];
  hint: RoutingResolution["hint"];
}

export async function routingViewFor(userId: string): Promise<RoutingView> {
  const r = await resolveRouting(userId);
  return {
    mode: r.mode,
    selected: r.selected,
    providerId: r.provider?.id ?? null,
    keySource: r.keySource,
    hint: r.hint,
  };
}

export async function buildAccountView(userId: string): Promise<{
  connections: AccountServiceView[];
  ownKeys: AccountServiceView[];
  aiConsents: Array<{
    id: string;
    provider: string;
    destination: string;
    consentedAt: string | null;
  }>;
  instanceProvided: Array<{ id: string; enabled: boolean; recommended: Recommended }>;
  blocked: Array<{ id: string; reason: "disabled" | "keysForbidden" | "connectionForbidden" }>;
  routing: RoutingView;
}> {
  const state = await loadAdminState();
  const userRow = (await prisma.userSettings.findUnique({ where: { userId } })) as Record<
    string,
    unknown
  > | null;
  const prefs = parsePrefs(userRow?.externalServicePrefs);
  const tests = await loadAllTests(userId);
  const photoLibraryLent = await mayUseGlobalPhotoLibrary(userId);

  const view = async (service: ServiceDef): Promise<AccountServiceView> => {
    const has = await accountHasCredential(service, userRow, userId);
    return {
      id: service.id,
      recommended: service.recommended,
      getKeyUrl: service.getKeyUrl,
      effectiveSource: effectiveSourceFor(
        service,
        state,
        prefs,
        has,
        photoLibraryLent || !GLOBAL_PHOTO_LIBRARY_SERVICE_IDS.includes(service.id)
      ),
      accountDisabled: prefs.disabled.includes(service.id),
      configured: has,
      lastTest: tests.get(service.id) ?? null,
      quota: has ? await quotaFor(service, userId) : null,
      fields: service.accountFields.map((f) => viewField(f, { user: userRow })),
    };
  };

  const connections: AccountServiceView[] = [];
  for (const id of CONNECTION_IDS) {
    const service = getService(id);
    if (service && !state.policy.connectionsForbidden.includes(id)) {
      connections.push(await view(service));
    }
  }

  const ownKeys: AccountServiceView[] = [];
  for (const service of SERVICES) {
    const bringsKey =
      service.level === "instanceAndAccount" &&
      !service.connection &&
      !state.policy.accountKeysForbidden.includes(service.id) &&
      !state.policy.disabled.includes(service.id);
    if (bringsKey) ownKeys.push(await view(service));
  }

  const ownAiKeys = new Set<string>();
  for (const service of AI_SERVICES) {
    if (service.accountFields.length === 0) continue;
    if (await accountHasCredential(service, userRow, userId)) ownAiKeys.add(service.id);
  }
  const aiConsents = AI_SERVICES.flatMap((service) => {
    const kind = service.ai!.kind;
    if (!isEnabledForConsent(service, state, ownAiKeys.has(service.id))) return [];
    const destination =
      kind === "custom"
        ? hostOf(state.admin?.openaiCompatBaseUrl)
        : kind === "ollama"
          ? hostOf(state.admin?.ollamaUrl)
          : FIXED_DESTINATION[kind];
    // A local endpoint is not "cloud": nothing leaves the network, so nothing to consent to.
    if (!destination || ((kind === "custom" || kind === "ollama") && isLocalLlmHost(destination))) {
      return [];
    }
    // Consent counts only for the address it was given for (invariant 2).
    const stored = prefs.aiConsent[kind];
    const bound = currentConsentDestination(state.admin, kind);
    const consentedAt = stored && bound !== null && stored.destination === bound ? stored.at : null;
    return [{ id: service.id, provider: kind, destination, consentedAt }];
  });

  const instanceProvided = SERVICES.filter(
    (s) =>
      s.level === "instance" &&
      (s.category === "flight" || s.category === "mapsRoutes" || s.category === "openData") &&
      (s.keyless || instanceHas(s, { admin: state.admin, smtp: state.smtp }))
  ).map((s) => ({ id: s.id, enabled: isEnabled(s, state), recommended: s.recommended }));

  const blocked = SERVICES.flatMap((s): Awaited<ReturnType<typeof buildAccountView>>["blocked"] => {
    if (state.policy.disabled.includes(s.id)) return [{ id: s.id, reason: "disabled" as const }];
    if (s.level !== "instanceAndAccount") return [];
    if (s.connection && state.policy.connectionsForbidden.includes(s.id)) {
      return [{ id: s.id, reason: "connectionForbidden" as const }];
    }
    if (!s.connection && state.policy.accountKeysForbidden.includes(s.id)) {
      return [{ id: s.id, reason: "keysForbidden" as const }];
    }
    return [];
  });

  const routing = await routingViewFor(userId);
  return { connections, ownKeys, aiConsents, instanceProvided, blocked, routing };
}

/** A cloud provider the admin has allowed (opt-in) — or a remote Ollama with its opt-in. */
export function isEnabledForConsent(
  service: ServiceDef,
  state: AdminState,
  accountHasOwnKey = false
): boolean {
  // An account's own key (settings v3) is allowed unless the admin switched the service off
  // or forbade account keys for it; the instance's slot and key do not matter then.
  if (
    accountHasOwnKey &&
    !state.policy.disabled.includes(service.id) &&
    !state.policy.accountKeysForbidden.includes(service.id)
  ) {
    return true;
  }
  if (service.ai?.kind === "ollama") {
    return state.admin?.llmOllamaOptIn === true && !state.policy.disabled.includes("ollama");
  }
  return isEnabled(service, state) && instanceHas(service, { admin: state.admin });
}
