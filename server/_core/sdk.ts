import { AXIOS_TIMEOUT_MS, COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { ForbiddenError } from "@shared/_core/errors";
import axios, { type AxiosInstance } from "axios";
import { parse as parseCookieHeader } from "cookie";
import type { Request } from "express";
import { SignJWT, jwtVerify } from "jose";
import { users, type User } from "../../drizzle/schema";
import * as db from "../db";
import { ENV } from "./env";
import { accountSessionVersion } from '../services/authLifecycleService';

const CRON_OPEN_ID_PREFIX = "cron_";

export type AuthenticatedUser = User & {
  taskUid?: string;
  isCron?: boolean;
};

function buildCronUser(userInfo: GetUserInfoWithJwtResponse): AuthenticatedUser {
  const now = new Date();
  return {
    id: -1,
    openId: userInfo.openId,
    name: userInfo.name || "Manus Scheduled Task",
    email: null,
    loginMethod: null,
    role: "user",
    createdAt: now,
    updatedAt: now,
    lastSignedIn: now,
    taskUid: userInfo.taskUid ?? undefined,
    isCron: true,
  } as AuthenticatedUser;
}
import type {
  ExchangeTokenRequest,
  ExchangeTokenResponse,
  GetUserInfoResponse,
  GetUserInfoWithJwtRequest,
  GetUserInfoWithJwtResponse,
} from "./types/manusTypes";
// Utility function
const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

export type SessionPayload = {
  openId: string;
  appId: string;
  name: string;
  sessionVersion?: number;
  issuedAt?: number;
};

const EXCHANGE_TOKEN_PATH = `/webdev.v1.WebDevAuthPublicService/ExchangeToken`;
const GET_USER_INFO_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfo`;
const GET_USER_INFO_WITH_JWT_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfoWithJwt`;

class OAuthService {
  constructor(private client: ReturnType<typeof axios.create>) {
    console.log("[OAuth] Initialized with baseURL:", ENV.oAuthServerUrl);
    if (!ENV.oAuthServerUrl) {
      console.error(
        "[OAuth] ERROR: OAUTH_SERVER_URL is not configured! Set OAUTH_SERVER_URL environment variable."
      );
    }
  }

  /**
   * Decode the state parameter to extract the redirect URI.
   * 
   * Supports two formats:
   * 1. New format: JSON string with { origin, returnPath, redirectUri }
   * 2. Old format: base64-encoded URL string (backward compatibility)
   */
  private decodeState(state: string): string {
    // Try JSON format first (new format from frontend)
    try {
      const parsed = JSON.parse(state);
      if (parsed.redirectUri) {
        return parsed.redirectUri;
      }
    } catch {
      // Not JSON, try base64 (old format)
    }

    // Fall back to base64 decode (old format)
    try {
      const decoded = Buffer.from(state, "base64").toString("utf-8");
      if (decoded.startsWith("http")) {
        return decoded;
      }
    } catch {
      // Fall through
    }

    // Last resort: return the raw state
    return state;
  }

  async getTokenByCode(
    code: string,
    state: string
  ): Promise<ExchangeTokenResponse> {
    const redirectUri = this.decodeState(state);
    console.log(`[OAuth] Exchanging code for token with redirectUri: ${redirectUri}`);

    const payload: ExchangeTokenRequest = {
      clientId: ENV.appId,
      grantType: "authorization_code",
      code,
      redirectUri,
    };

    const { data } = await this.client.post<ExchangeTokenResponse>(
      EXCHANGE_TOKEN_PATH,
      payload
    );

    return data;
  }

  async getUserInfoByToken(
    token: ExchangeTokenResponse
  ): Promise<GetUserInfoResponse> {
    const { data } = await this.client.post<GetUserInfoResponse>(
      GET_USER_INFO_PATH,
      {
        accessToken: token.accessToken,
      }
    );

    return data;
  }
}

const createOAuthHttpClient = (): AxiosInstance =>
  axios.create({
    baseURL: ENV.oAuthServerUrl,
    timeout: AXIOS_TIMEOUT_MS,
  });

class SDKServer {
  private readonly client: AxiosInstance;
  private readonly oauthService: OAuthService;

  constructor(client: AxiosInstance = createOAuthHttpClient()) {
    this.client = client;
    this.oauthService = new OAuthService(this.client);
  }

  private deriveLoginMethod(
    platforms: unknown,
    fallback: string | null | undefined
  ): string | null {
    if (fallback && fallback.length > 0) return fallback;
    if (!Array.isArray(platforms) || platforms.length === 0) return null;
    const set = new Set<string>(
      platforms.filter((p): p is string => typeof p === "string")
    );
    if (set.has("REGISTERED_PLATFORM_EMAIL")) return "email";
    if (set.has("REGISTERED_PLATFORM_GOOGLE")) return "google";
    if (set.has("REGISTERED_PLATFORM_APPLE")) return "apple";
    if (
      set.has("REGISTERED_PLATFORM_MICROSOFT") ||
      set.has("REGISTERED_PLATFORM_AZURE")
    )
      return "microsoft";
    if (set.has("REGISTERED_PLATFORM_GITHUB")) return "github";
    const first = Array.from(set)[0];
    return first ? first.toLowerCase() : null;
  }

  /**
   * Exchange OAuth authorization code for access token
   * @example
   * const tokenResponse = await sdk.exchangeCodeForToken(code, state);
   */
  async exchangeCodeForToken(
    code: string,
    state: string
  ): Promise<ExchangeTokenResponse> {
    return this.oauthService.getTokenByCode(code, state);
  }

  /**
   * Get user information using access token
   * @example
   * const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);
   */
  async getUserInfo(accessToken: string): Promise<GetUserInfoResponse> {
    const data = await this.oauthService.getUserInfoByToken({
      accessToken,
    } as ExchangeTokenResponse);
    const loginMethod = this.deriveLoginMethod(
      (data as any)?.platforms,
      (data as any)?.platform ?? data.platform ?? null
    );
    return {
      ...(data as any),
      platform: loginMethod,
      loginMethod,
    } as GetUserInfoResponse;
  }

  /**
   * Trusted Manus callback integration: caller must first validate OAuth state
   * and the allowed redirect URI. Exchange a fresh one-use authorization CODE,
   * never an old session cookie, then bind the resulting application session to
   * the authenticated account snapshot. Kept separate from authenticateRequest
   * so a revoked human JWT can never re-elevate its own generation.
   */
  async createSessionFromOAuthCode(code: string, state: string): Promise<string> {
    const token = await this.exchangeCodeForToken(code, state);
    const identity = await this.getUserInfo(token.accessToken);
    // ExchangeToken already binds the one-use code to this configured client.
    // Older user-info APIs include projectId; newer contracts may omit it.
    if (!identity.openId || identity.openId.startsWith(CRON_OPEN_ID_PREFIX) ||
        (identity.projectId !== undefined && identity.projectId !== ENV.appId)) throw ForbiddenError('Invalid OAuth identity');
    let user = await db.getUserByOpenId(identity.openId);
    if (!user) {
      const database = await db.getDb();
      if (!database) throw ForbiddenError('Authentication database unavailable');
      await database.insert(users).values({ openId: identity.openId, name: identity.name || null,
        email: identity.email ?? null, loginMethod: identity.loginMethod ?? identity.platform ?? null,
        role: 'user', lastSignedIn: new Date() });
      user = await db.getUserByOpenId(identity.openId);
    }
    if (!user) throw ForbiddenError('User not found');
    return this.createSessionToken(user.openId || '', {
      name: user.name || '', sessionVersion: accountSessionVersion(user),
    });
  }

  private parseCookies(cookieHeader: string | undefined) {
    if (!cookieHeader) {
      return new Map<string, string>();
    }

    const parsed = parseCookieHeader(cookieHeader);
    return new Map(Object.entries(parsed));
  }

  private getSessionSecret() {
    const secret = ENV.cookieSecret;
    return new TextEncoder().encode(secret);
  }

  /**
   * Provider callbacks may omit sessionVersion after independently validating a
   * fresh OAuth assertion. Credential flows MUST pass the exact version whose
   * password/state was authenticated; never upgrade a stale snapshot by lookup.
   */
  async createSessionToken(
    openId: string,
    options: { expiresInMs?: number; name?: string; sessionVersion?: number } = {}
  ): Promise<string> {
    if (!openId || openId.startsWith(CRON_OPEN_ID_PREFIX)) throw ForbiddenError('Invalid human session identity');
    let version = options.sessionVersion;
    if (version === undefined) {
      const user = await db.getUserByOpenId(openId);
      if (!user) throw ForbiddenError('User not found');
      // Backward-compatible only for fresh provider logins. Email callers must
      // explicitly bind to their authenticated snapshot to prevent reset races.
      if (user.loginMethod === 'email' && !user.oauthProvider) throw ForbiddenError('Authenticated session version required');
      version = accountSessionVersion(user);
    }
    if (!Number.isSafeInteger(version) || version < 0) throw ForbiddenError('Invalid session version');
    return this.signSession(
      {
        openId,
        appId: ENV.appId,
        name: options.name || "",
        sessionVersion: version,
      },
      options
    );
  }

  /** Fail closed for credential enrollment using old or long-lived cookies. */
  async requireRecentAuthentication(req: Request, user: User): Promise<void> {
    const session = await this.verifySession(this.parseCookies(req.headers.cookie).get(COOKIE_NAME));
    const now = Math.floor(Date.now() / 1000);
    if (!session || session.openId !== user.openId || !session.issuedAt ||
        session.issuedAt > now || now - session.issuedAt > 10 * 60 ||
        session.sessionVersion !== accountSessionVersion(user)) {
      throw ForbiddenError('Please sign in again before changing account credentials');
    }
  }

  async signSession(
    payload: SessionPayload,
    options: { expiresInMs?: number } = {}
  ): Promise<string> {
    const issuedAt = Date.now();
    const expiresInMs = options.expiresInMs ?? ONE_YEAR_MS;
    const expirationSeconds = Math.floor((issuedAt + expiresInMs) / 1000);
    const secretKey = this.getSessionSecret();

    return new SignJWT({
      openId: payload.openId,
      appId: payload.appId,
      name: payload.name,
      ...(payload.sessionVersion === undefined ? {} : { sessionVersion: payload.sessionVersion }),
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuedAt(Math.floor(issuedAt / 1000))
      .setExpirationTime(expirationSeconds)
      .sign(secretKey);
  }

  async verifySession(
    cookieValue: string | undefined | null
  ): Promise<SessionPayload | null> {
    if (!cookieValue) {
      console.warn("[Auth] Missing session cookie");
      return null;
    }

    try {
      const secretKey = this.getSessionSecret();
      const { payload } = await jwtVerify(cookieValue, secretKey, {
        algorithms: ["HS256"],
      });
      const { openId, appId, name, sessionVersion, iat } = payload as Record<string, unknown>;

      if (
        !isNonEmptyString(openId) ||
        !isNonEmptyString(appId) || appId !== ENV.appId ||
        (sessionVersion !== undefined && (!Number.isSafeInteger(sessionVersion) || (sessionVersion as number) < 0))
      ) {
        console.warn("[Auth] Session payload missing required fields (openId or appId)");
        return null;
      }

      return {
        openId,
        appId,
        name: typeof name === 'string' ? name : '',
        sessionVersion: sessionVersion as number | undefined,
        issuedAt: typeof iat === 'number' && Number.isSafeInteger(iat) ? iat : undefined,
      };
    } catch (error) {
      console.warn("[Auth] Session verification failed", String(error));
      return null;
    }
  }

  async getUserInfoWithJwt(
    jwtToken: string
  ): Promise<GetUserInfoWithJwtResponse> {
    const payload: GetUserInfoWithJwtRequest = {
      jwtToken,
      projectId: ENV.appId,
    };

    const { data } = await this.client.post<GetUserInfoWithJwtResponse>(
      GET_USER_INFO_WITH_JWT_PATH,
      payload
    );

    const loginMethod = this.deriveLoginMethod(
      (data as any)?.platforms,
      (data as any)?.platform ?? data.platform ?? null
    );
    return {
      ...(data as any),
      platform: loginMethod,
      loginMethod,
    } as GetUserInfoWithJwtResponse;
  }

  async authenticateRequest(req: Request): Promise<AuthenticatedUser> {
    // Regular authentication flow
    const cookies = this.parseCookies(req.headers.cookie);
    const sessionCookie = cookies.get(COOKIE_NAME);
    const session = await this.verifySession(sessionCookie);

    if (!session) {
      throw ForbiddenError("Invalid session cookie");
    }

    // Cron short-circuit: if openId starts with cron_ prefix, it's a scheduled task
    if (session.openId.startsWith(CRON_OPEN_ID_PREFIX)) {
      const userInfo = await this.getUserInfoWithJwt(sessionCookie ?? "");
      if (!userInfo.taskUid || userInfo.openId !== session.openId) throw ForbiddenError("Cron session identity invalid");
      return buildCronUser(userInfo);
    }

    const sessionUserId = session.openId;
    const signedInAt = new Date();
    let user = await db.getUserByOpenId(sessionUserId);

    // If user not in DB, sync from OAuth server automatically
    if (!user) {
      try {
        const userInfo = await this.getUserInfoWithJwt(sessionCookie ?? "");
        if (userInfo.openId !== session.openId || userInfo.taskUid) throw ForbiddenError('Platform session identity invalid');
        await db.upsertUser({
          openId: userInfo.openId,
          name: userInfo.name || null,
          email: userInfo.email ?? null,
          loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
          lastSignedIn: signedInAt,
        });
        user = await db.getUserByOpenId(userInfo.openId);
      } catch (error) {
        console.error("[Auth] Failed to sync user from OAuth:", error);
        throw ForbiddenError("Failed to sync user info");
      }
    }

    if (!user) {
      throw ForbiddenError("User not found");
    }

    const version = accountSessionVersion(user);
    // Missing legacy claim is accepted only until the first revocation. Never
    // retry a revoked human cookie through the platform/cron authentication path.
    if ((session.sessionVersion === undefined ? 0 : session.sessionVersion) !== version) {
      throw ForbiddenError('Session revoked. Please sign in again');
    }

    await db.upsertUser({
      openId: user.openId,
      lastSignedIn: signedInAt,
    });

    return user;
  }
}

export const sdk = new SDKServer();
