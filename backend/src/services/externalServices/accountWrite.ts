/**
 * Account-side writes (forgejo#392): the account's own key/connection, the
 * "switch it off for me" preference and the per-provider AI consent.
 */
import { prisma } from "../../db";
import { AppError } from "../../middleware/errorHandler";
import type { LlmProviderKind } from "../llm/llmEndpoint";
import { currentConsentDestination } from "./consentBinding";
import { isEnabledForConsent } from "./accountView";
import { loadAdminState } from "./adminView";
import { AI_SERVICES, getService } from "./catalogue";
import { accountMayReachPrivate } from "../egress/privateTargets";
import { collectWrites } from "./fields";
import { assertSecretsFollowEndpoint } from "./credentialBinding";
import { updatePrefs, withMember } from "./policy";
import { testAccountService } from "./testRunner";
import { recordTest } from "./tests";
import logger from "../../utils/logger";

export interface AccountUpdateBody {
  fields?: Record<string, unknown>;
  accountDisabled?: boolean;
}

export async function applyAccountUpdate(
  userId: string,
  id: string,
  body: AccountUpdateBody
): Promise<void> {
  const service = getService(id);
  if (!service || service.level !== "instanceAndAccount") {
    throw new AppError("Unknown external service", 404, "SERVICE_NOT_FOUND");
  }
  const state = await loadAdminState();
  const fieldKeys = Object.keys(body.fields ?? {});

  const clearing =
    fieldKeys.length > 0 && Object.values(body.fields ?? {}).every((v) => v === "" || v === null);
  if (!clearing && service.connection && state.policy.connectionsForbidden.includes(id)) {
    throw new AppError(
      "The administrator does not allow this connection",
      403,
      "CONNECTION_NOT_ALLOWED"
    );
  }
  if (fieldKeys.length > 0 && !clearing) {
    if (!service.connection && state.policy.accountKeysForbidden.includes(id)) {
      throw new AppError(
        "The administrator does not allow your own key for this service",
        403,
        "ACCOUNT_KEYS_NOT_ALLOWED"
      );
    }
    if (state.policy.disabled.includes(id)) {
      throw new AppError(
        "This service is switched off by the administrator",
        409,
        "SERVICE_DISABLED"
      );
    }
    if (service.accountFields.length === 0) {
      // Strava (OAuth) and the account's WebDAV have their own connect flows.
      throw new AppError(
        "This connection is managed on its own page",
        400,
        "VALIDATION_FAILED",
        fieldKeys[0]
      );
    }
  }

  const writes = collectWrites(service, service.accountFields, body.fields ?? {}, {
    // Only an admin account may point its own connection at a LAN host.
    allowPrivate: await accountMayReachPrivate(userId),
  });
  if (Object.keys(writes.user).length > 0) {
    const stored = await prisma.userSettings.findUnique({ where: { userId } });
    assertSecretsFollowEndpoint(
      service.accountFields,
      writes.user,
      stored as Record<string, unknown> | null
    );
    await prisma.userSettings.upsert({
      where: { userId },
      create: { userId, data: {}, ...writes.user },
      update: writes.user,
    });
  }
  if (body.accountDisabled !== undefined) {
    const off = body.accountDisabled;
    await updatePrefs(userId, (prefs) => ({
      ...prefs,
      disabled: withMember(prefs.disabled, id, off),
    }));
  }
  await refreshTestAfterSave(userId, id, body.fields ?? {}, service.tester !== undefined);
}

/**
 * There is no account test route: saving a credential tests it and persists
 * the verdict, so the page shows the result of what was just typed. Removing
 * the credential (every field "") drops the stale verdict instead. A failed
 * test never fails the save — the credential is stored either way.
 */
async function refreshTestAfterSave(
  userId: string,
  id: string,
  fields: Record<string, unknown>,
  testable: boolean
): Promise<void> {
  const values = Object.values(fields);
  if (values.length === 0) return;
  const cleared = values.every((v) => v === "" || v === null);
  if (cleared) {
    await prisma.externalServiceTest.deleteMany({ where: { userId, serviceId: id } });
    return;
  }
  if (!testable) return;
  try {
    await testAccountService(id, userId);
  } catch (error) {
    logger.warn(
      { serviceId: id, error: error instanceof Error ? error.message : "unknown" },
      "account service test after save failed"
    );
    // Never leave the previous verdict standing next to a credential it did not test.
    await recordTest(userId, id, false, "unknown");
  }
}

/**
 * Grant or withdraw the account's consent to send documents to one cloud AI
 * provider. A grant is bound to the endpoint the provider resolves to when it
 * is written (invariant 2): if the admin moves the address afterwards, the
 * consent no longer counts. `shownDestination` is the host the account saw; a
 * grant for an address that has since changed is refused instead of bound.
 */
export async function setAiConsent(
  userId: string,
  provider: LlmProviderKind,
  consent: boolean,
  shownDestination?: string
): Promise<{ provider: string; consentedAt: string | null }> {
  let destination: string | null = null;
  if (consent) {
    // Only a provider the admin allowed can be consented to — otherwise the
    // consent would be a promise about a destination nobody confirmed.
    const state = await loadAdminState();
    const service = AI_SERVICES.find((s) => s.ai?.kind === provider);
    const userRow = await prisma.userSettings.findUnique({ where: { userId } });
    const ownKey =
      !!service &&
      service.accountFields.length > 0 &&
      service.accountFields.every((f) => !!(userRow as Record<string, unknown> | null)?.[f.column]);
    if (!service || !isEnabledForConsent(service, state, ownKey)) {
      throw new AppError(
        "This AI provider is not allowed on this instance",
        409,
        "SERVICE_DISABLED"
      );
    }
    destination = currentConsentDestination(state.admin, provider);
    if (destination === null) {
      throw new AppError("This AI provider has no endpoint configured", 409, "NOT_CONFIGURED");
    }
    if (shownDestination !== undefined && hostOfDestination(destination) !== shownDestination) {
      throw new AppError(
        "The provider's address changed — review it and consent again",
        409,
        "DESTINATION_CHANGED"
      );
    }
  }
  const consentedAt = consent ? new Date().toISOString() : null;
  await updatePrefs(userId, (prefs) => {
    const { [provider]: _removed, ...rest } = prefs.aiConsent;
    void _removed;
    return {
      ...prefs,
      aiConsent:
        consentedAt && destination
          ? { ...rest, [provider]: { at: consentedAt, destination } }
          : rest,
    };
  });
  return { provider, consentedAt };
}

function hostOfDestination(destination: string): string {
  try {
    return new URL(destination).hostname;
  } catch {
    return destination;
  }
}
