export type PlatformOwnerIdentity = {
  id?: number;
  openId?: string | null;
  email?: string | null;
  emailVerified?: boolean | null;
};

export type PlatformOwnerConfiguration = {
  openId?: string;
  legacyOpenId?: string;
  email?: string;
  userId?: number;
};

const DEFAULT_PLATFORM_OWNER_EMAIL = 'garychisolm30@gmail.com';
// Enrolled existing OlogyWood account, verified against the production identity
// during the security review. An email match must never enroll another account.
const PROVISIONED_PLATFORM_OWNER_USER_ID = 7;

function normalize(value: string | null | undefined) {
  return value?.trim().toLowerCase() ?? '';
}

function ownerUserId(configuration: PlatformOwnerConfiguration): number | null {
  const candidate = configuration.userId ?? process.env.OWNER_USER_ID ?? PROVISIONED_PLATFORM_OWNER_USER_ID;
  const value = typeof candidate === 'number' ? candidate : /^\d+$/.test(candidate) ? Number(candidate) : NaN;
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function isPlatformOwner(
  user: PlatformOwnerIdentity,
  configuration: PlatformOwnerConfiguration = {},
): boolean {
  const ownerOpenId = configuration.openId ?? process.env.OWNER_OPEN_ID ?? '';
  const legacyOwnerOpenId = configuration.legacyOpenId ?? process.env.OWNER_NAME ?? '';
  const ownerEmail = configuration.email
    ?? process.env.OWNER_EMAIL
    ?? DEFAULT_PLATFORM_OWNER_EMAIL;

  // These identifiers come from trusted server configuration, never form input.
  if (ownerOpenId && user.openId === ownerOpenId) return true;
  if (legacyOwnerOpenId && user.openId === legacyOwnerOpenId) return true;
  // Preserve the enrolled creator-owner's linked login without granting privilege
  // to any other account that registers or later changes to the same email.
  const enrolledId = ownerUserId(configuration);
  return enrolledId !== null
    && user.id === enrolledId
    && user.emailVerified === true
    && normalize(ownerEmail).length > 0
    && normalize(user.email) === normalize(ownerEmail);
}
