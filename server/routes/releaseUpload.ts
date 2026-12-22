/**
 * Release Upload Routes — legacy JSON/base64 endpoints for Music Releases.
 * New clients use the chunked `/api/media-uploads` transport instead. These
 * routes remain available for older clients with strict, bounded decoding.
 */

import { Router, type Request, type Response } from "express";
import { storagePut } from "../storage";
import { sdk } from "../_core/sdk";
import { TRPCError } from '@trpc/server';
import { inspectUploadBase64, requireReleaseUploadOwner, reserveUploadResources, withUploadAdmission } from '../services/resourceUploadSecurity';

const router = Router();

const ALLOWED_AUDIO_TYPES = [
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
  "audio/flac",
  "audio/x-flac",
  "audio/aac",
  "audio/mp4",
  "audio/x-m4a",
] as const;
const MAX_AUDIO_SIZE = 50 * 1024 * 1024;

const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
const MAX_IMAGE_SIZE = 10 * 1024 * 1024;

type AllowedAudioType = (typeof ALLOWED_AUDIO_TYPES)[number];
type AllowedImageType = (typeof ALLOWED_IMAGE_TYPES)[number];
type AllowedMimeType = AllowedAudioType | AllowedImageType;

type LegacyUploadBody = {
  fileData?: unknown;
  fileName?: unknown;
  mimeType?: unknown;
};

const extensionByMimeType: Record<AllowedMimeType, string> = {
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/aac": "aac",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function sendError(res: Response, status: number, error: string) {
  // Keep the legacy endpoint's established `{ error }` contract. Messages are
  // chosen locally and never contain proxy, storage, or parser internals.
  return res.status(status).json({ error });
}

function getBody(req: Request): LegacyUploadBody | null {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) return null;
  const allowedKeys = new Set(["fileData", "fileName", "mimeType"]);
  if (Object.keys(req.body).some((key) => !allowedKeys.has(key))) return null;
  return req.body as LegacyUploadBody;
}

function isSafeFileName(value: unknown): value is string {
  return typeof value === "string"
    && value.trim().length > 0
    && value.length <= 255
    && !/[\\/\u0000-\u001f]/.test(value);
}

function isMimeType(value: unknown, allowed: readonly string[]): value is AllowedMimeType {
  return typeof value === "string" && allowed.includes(value);
}

/**
 * Buffer.from silently accepts malformed base64, so validate the representation
 * first and bound encoded input before allocating decoded bytes.
 */
export function decodeReleaseBase64(value: unknown, mimeType: AllowedMimeType, maxBytes: number): Buffer | null {
  if (typeof value !== "string" || !value) return null;

  let encoded = value;
  const dataUri = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  if (dataUri) {
    if (dataUri[1] !== mimeType) return null;
    encoded = dataUri[2] ?? "";
  } else if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    return null;
  }

  // Canonical base64 cannot be empty, must be padded to 4 bytes, and can only
  // contain enough encoded data for the declared byte limit.
  if (!encoded || encoded.length % 4 !== 0 || encoded.length > Math.ceil(maxBytes / 3) * 4) {
    return null;
  }

  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.length > maxBytes || bytes.toString("base64") !== encoded) return null;
  return bytes;
}

async function authenticate(req: Request, res: Response) {
  let user;
  try {
    user = await sdk.authenticateRequest(req);
  } catch {
    sendError(res, 401, "Authentication required");
    return null;
  }
  try {
    await requireReleaseUploadOwner(user);
    return user;
  } catch (error) {
    sendError(res, error instanceof TRPCError && error.code === 'FORBIDDEN' ? 403 : 503,
      error instanceof TRPCError ? error.message : 'Upload admission is temporarily unavailable.');
    return null;
  }
}

function buildKey(kind: "audio" | "covers", userId: number, mimeType: AllowedMimeType): string {
  const timestamp = Date.now();
  const randomSuffix = Math.random().toString(36).slice(2, 9);
  return `releases/${kind}/${userId}/${timestamp}-${randomSuffix}.${extensionByMimeType[mimeType]}`;
}

router.post("/audio", async (req: Request, res: Response) => {
  const user = await authenticate(req, res);
  if (!user) return;

  const body = getBody(req);
  if (!body || !isSafeFileName(body.fileName) || !isMimeType(body.mimeType, ALLOWED_AUDIO_TYPES)) {
    return sendError(res, 400, "Provide a valid audio file name and supported audio format.");
  }

  try {
    if (typeof body.fileData !== 'string') return sendError(res, 400, 'Provide valid base64 audio data.');
    const { encoded, bytes } = inspectUploadBase64(body.fileData, body.mimeType, MAX_AUDIO_SIZE);
    const mimeType = body.mimeType;
    const { url, key } = await withUploadAdmission(user.id, async signal => {
      await reserveUploadResources(user.id, bytes);
      return storagePut(buildKey('audio', user.id, mimeType), Buffer.from(encoded, 'base64'), mimeType, { signal });
    });
    return res.json({
      success: true,
      fileKey: key,
      url,
      fileSizeBytes: bytes,
      fileFormat: extensionByMimeType[body.mimeType].toUpperCase(),
    });
  } catch (error) {
    if (error instanceof TRPCError) {
      const status = error.code === 'TOO_MANY_REQUESTS' ? 429 : error.code === 'SERVICE_UNAVAILABLE' ? 503 : 400;
      if (status === 429) res.set('Retry-After', String((error as any).retryAfterSeconds ?? 60));
      return sendError(res, status, error.message);
    }
    console.error("[Release Upload] Audio upload error", { kind: error instanceof Error ? error.name : "UnknownError" });
    return sendError(res, 500, "Failed to upload audio file");
  }
});

router.post("/cover", async (req: Request, res: Response) => {
  const user = await authenticate(req, res);
  if (!user) return;

  const body = getBody(req);
  if (!body || !isSafeFileName(body.fileName) || !isMimeType(body.mimeType, ALLOWED_IMAGE_TYPES)) {
    return sendError(res, 400, "Provide a valid cover art file name and supported image format.");
  }

  try {
    if (typeof body.fileData !== 'string') return sendError(res, 400, 'Provide valid base64 image data.');
    const { encoded, bytes } = inspectUploadBase64(body.fileData, body.mimeType, MAX_IMAGE_SIZE);
    const mimeType = body.mimeType;
    const { url, key } = await withUploadAdmission(user.id, async signal => {
      await reserveUploadResources(user.id, bytes);
      return storagePut(buildKey('covers', user.id, mimeType), Buffer.from(encoded, 'base64'), mimeType, { signal });
    });
    return res.json({
      success: true,
      fileKey: key,
      url,
      fileSizeBytes: bytes,
      fileFormat: extensionByMimeType[body.mimeType].toUpperCase(),
    });
  } catch (error) {
    if (error instanceof TRPCError) {
      const status = error.code === 'TOO_MANY_REQUESTS' ? 429 : error.code === 'SERVICE_UNAVAILABLE' ? 503 : 400;
      if (status === 429) res.set('Retry-After', String((error as any).retryAfterSeconds ?? 60));
      return sendError(res, status, error.message);
    }
    console.error("[Release Upload] Cover upload error", { kind: error instanceof Error ? error.name : "UnknownError" });
    return sendError(res, 500, "Failed to upload cover art");
  }
});

export default router;
