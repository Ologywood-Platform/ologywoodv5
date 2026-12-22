import type { CookieOptions, Request } from "express";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function isIpAddress(host: string) {
  // Basic IPv4 check and IPv6 presence detection.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  return host.includes(":");
}

function isSecureRequest(req: Request) {
  if (req.protocol === "https") return true;

  const forwardedProto = req.headers["x-forwarded-proto"];
  if (!forwardedProto) return false;

  const protoList = Array.isArray(forwardedProto)
    ? forwardedProto
    : forwardedProto.split(",");

  return protoList.some(proto => proto.trim().toLowerCase() === "https");
}

export function getSessionCookieOptions(
  req: Request
): Pick<CookieOptions, "domain" | "httpOnly" | "path" | "sameSite" | "secure"> {
  // const hostname = req.hostname;
  // const shouldSetDomain =
  //   hostname &&
  //   !LOCAL_HOSTS.has(hostname) &&
  //   !isIpAddress(hostname) &&
  //   hostname !== "127.0.0.1" &&
  //   hostname !== "::1";

  // const domain =
  //   shouldSetDomain && !hostname.startsWith(".")
  //     ? `.${hostname}`
  //     : shouldSetDomain
  //       ? hostname
  //       : undefined;

  const isSecure = isSecureRequest(req);

  const publicHost = req.headers['x-original-host'] ?? req.headers['x-forwarded-host'] ?? req.headers.host;
  const isEmbeddedPreview = typeof publicHost === 'string' && !publicHost.includes(',') &&
    /\.(?:manus\.computer|manus\.space)(?::443)?$/i.test(publicHost);
  if (isSecure && isEmbeddedPreview) {
    return { httpOnly: true, path: '/', sameSite: 'none', secure: true };
  }

  return {
    httpOnly: true,
    path: "/",
    // Use "lax" for first-party session cookies.
    // "none" was causing mobile browsers (especially iOS Safari with ITP)
    // to block or ignore the session cookie, preventing login on mobile.
    // "lax" is correct for same-site navigation and top-level requests.
    sameSite: "lax",
    secure: isSecure,
  };
}

/**
 * OAuth callbacks return from a different site (Google/Spotify). On HTTPS,
 * SameSite=None is required for the browser to retain the session cookie
 * across that authorization redirect. Ordinary first-party sessions remain
 * SameSite=Lax through getSessionCookieOptions above.
 */
export function getOAuthSessionCookieOptions(
  req: Request
): Pick<CookieOptions, "domain" | "httpOnly" | "path" | "sameSite" | "secure"> {
  const options = getSessionCookieOptions(req);
  return {
    ...options,
    sameSite: options.secure ? "none" : "lax",
  };
}
