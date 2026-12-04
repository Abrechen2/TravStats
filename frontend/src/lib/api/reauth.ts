/**
 * The body of a fresh re-authentication (recovery-key reveal, account export):
 * the password plus the second factor where the account has one, or a passkey
 * assertion to a challenge from `POST /auth/passkeys/reauth/options`.
 */
export type ReauthProof =
  { password: string; code?: string; recoveryCode?: string } | { passkeyResponse: unknown };
