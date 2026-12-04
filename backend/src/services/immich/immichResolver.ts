/**
 * Resolve the Immich connection for a request, mirroring `apiKeyResolver.ts`:
 * **User -> Admin-Global -> ENV**.
 *
 * A tier only counts when it yields BOTH a usable base URL and a decryptable
 * key. A half-configured tier falls through to the next one instead of failing
 * the request — otherwise a stray user URL would shadow a working global setup.
 */
import { connectionGate } from "../externalServices/policy";
import { prisma } from "../../db";
import { decryptApiKey } from "../../utils/encryption";
import { isSharedDemoAccount } from "../../utils/sharedDemo";
import { callerMayUseGlobalPhotoLibrary } from "../photoSource/globalLibraryGrant";
import logger from "../../utils/logger";
import {
  ImmichConnection,
  ImmichConnectionSource,
  ImmichMode,
  normalizeImmichBaseUrl,
} from "./types";

/** Build a connection from one tier, or null if the tier is incomplete/invalid. */
function buildConnection(
  rawUrl: string | null | undefined,
  rawKey: string | null | undefined,
  source: ImmichConnectionSource,
  decrypt: boolean,
  allowPrivate: boolean
): ImmichConnection | null {
  if (!rawUrl || !rawKey) return null;

  const apiKey = decrypt ? decryptApiKey(rawKey) : rawKey;
  if (!apiKey) {
    logger.warn({
      message: "immich_connection_key_undecryptable",
      context: { source },
    });
    return null;
  }

  try {
    // Syntax only here: a stored URL this account may no longer reach (an
    // admin demoted since saving it) stays its connection and is refused on
    // every request — falling through to the global tier instead would hand
    // the account a different server without a word.
    return {
      baseUrl: normalizeImmichBaseUrl(rawUrl, { allowPrivate: true }),
      apiKey,
      source,
      allowPrivate,
    };
  } catch {
    logger.warn({
      message: "immich_connection_invalid_base_url",
      context: { source },
    });
    return null;
  }
}

export async function getImmichConnection(userId?: string): Promise<ImmichConnection | null> {
  try {
    // External-services policy (forgejo#392): off blocks every tier including ENV.
    const gate = await connectionGate("immich", userId);
    if (gate.off) return null;
    if (userId) {
      /**
       * The SHARED demo account resolves nothing (independent review,
       * 2026-09-17, finding A2). The admin-global and ENV tiers below are the
       * operator lending their own server to every account on the instance —
       * fine for the people they invited, a stranger's photo library for the
       * `demo` login whose password is printed on a public login page. `null`
       * rather than a new error on purpose: it is the same answer an account
       * that configured nothing gets, so the album picker, the asset proxy and
       * the importer take their existing `notConfigured` path and the frontend
       * already has words for it.
       *
       * It costs the preview its demo-Immich showcase. The demo also cannot
       * configure a connection of its own — `/settings/immich` refuses it — so
       * this is the whole integration, deliberately.
       */
      // ONE read answers both questions — who the caller is and what they
      // configured. Asking `isSharedDemoUser` first cost every Immich request
      // (each proxied thumbnail included) a second round trip for a fact
      // this row already carries.
      const caller = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          isDemo: true,
          isAdmin: true,
          allowGlobalPhotoLibrary: true,
          username: true,
          settings: { select: { immichBaseUrl: true, immichApiKey: true } },
        },
      });
      if (caller && isSharedDemoAccount(caller)) return null;

      const settings = caller?.settings;
      const user = buildConnection(
        settings?.immichBaseUrl,
        settings?.immichApiKey,
        "user",
        true,
        caller?.isAdmin === true
      );
      // The admin may forbid accounts to bring their own connection (forgejo#392).
      if (user && gate.accountMayConnect) return user;
      // The global tier is the admin's own library: an ordinary account reaches it
      // only when the admin granted it (sources review M4). Same `null` as "nothing
      // configured", so every caller (albums, asset proxy, date search, auto-link)
      // takes its existing notConfigured path.
      if (!callerMayUseGlobalPhotoLibrary(caller)) return null;
    }

    const admin = await prisma.adminSettings.findFirst({ orderBy: { id: "asc" } });
    const global = buildConnection(
      admin?.globalImmichBaseUrl,
      admin?.globalImmichApiKey,
      "global",
      true,
      true
    );
    return global;
  } catch (error) {
    logger.error({
      message: "immich_connection_resolution_error",
      error,
      context: { userId },
    });
    return null;
  }
}

import { IMMICH_DEFAULT_MODE } from "./defaultMode";

export async function getImmichDefaultMode(_userId: string): Promise<ImmichMode> {
  return IMMICH_DEFAULT_MODE;
}
