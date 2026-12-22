/**
 * Video Upload Route
 * Handles multipart file upload for performance videos, bypassing tRPC JSON body limits.
 * The file is received via multer and forwarded to S3 via storagePut.
 */

import express, { Router, Request, Response } from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { storagePut } from '../storage';
import * as db from '../db';
import { sdk } from '../_core/sdk';
import { admittedUpload, admittedDiskStorage, readAdmittedUploadFile, uploadRequestSignal } from '../middleware/uploadAdmission';
import { requirePerformanceUploadAccess } from '../services/uploadCreatorEntitlement';
import { VIDEO_PORTFOLIO_CATEGORIES, type VideoPortfolioCategory } from '../../shared/videoPortfolio';
import {
  PORTFOLIO_UPLOAD_CHUNK_BYTES,
  PortfolioUploadValidationError,
  assertUploadSessionOwner,
  createPortfolioUploadSession,
  getExpectedChunkLength,
  getUploadChunkKey,
  publicStorageUrl,
  readPortfolioUploadInput,
  signPortfolioUploadSession,
  validateAssembledMedia,
  validateAssembledVideoSource,
  verifyPortfolioUploadSession,
} from '../services/videoPortfolioDirectUpload';
import { convertPerformanceVideo, convertPortfolioVideo } from '../services/videoPortfolioConversion';
import { assembleAdmittedUpload } from '../services/admittedUploadAssembly';
import {
  assertPerformanceUploadOwner,
  createPerformanceUploadSession,
  getExpectedPerformanceChunkLength,
  getPerformanceChunkKey,
  readPerformanceUploadInput,
  signPerformanceUploadSession,
  verifyPerformanceUploadSession,
} from '../services/performanceVideoDirectUpload';

const router = Router();

function strictChunkIndex(value: string | undefined): number {
  if (!value || !/^(?:0|[1-9][0-9]*)$/.test(value)) {
    throw new PortfolioUploadValidationError('Invalid upload chunk index');
  }
  const index = Number(value);
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new PortfolioUploadValidationError('Invalid upload chunk index');
  }
  return index;
}

function strictBodyUploadToken(req: Request): string {
  const token = req.body?.token;
  if (typeof token !== 'string' || token.length === 0 || token.length > 8_192) {
    throw new PortfolioUploadValidationError('Invalid upload confirmation');
  }
  return token;
}

const VIDEO_EXTENSION_BY_MIME: Record<string, 'mp4' | 'mov' | 'webm'> = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
};

async function getPortfolioUploadContext(req: Request) {
  let user;
  try {
    user = await sdk.authenticateRequest(req as any);
  } catch {
    throw new PortfolioUploadValidationError('Unauthorized', 401);
  }
  const profile = await db.getArtistProfileByUserId(user.id);
  if (!profile) throw new PortfolioUploadValidationError('Artist profile not found', 404);
  const pool = db.getPool();
  if (!pool) throw new PortfolioUploadValidationError('Database unavailable', 503);
  // Required tables/columns are a deployment prerequisite, never request-time DDL.
  return { user, profile, pool };
}

async function getPerformanceUploadContext(req: Request) {
  let user;
  try {
    user = await sdk.authenticateRequest(req as any);
  } catch {
    throw new PortfolioUploadValidationError('Unauthorized', 401);
  }
  const profile = await db.getArtistProfileByUserId(user.id);
  if (!profile) throw new PortfolioUploadValidationError('Artist profile not found', 404);
  await requirePerformanceUploadAccess(user.id);
  return { user, profile };
}

async function assertPortfolioCapacity(pool: NonNullable<ReturnType<typeof db.getPool>>, profileId: number) {
  const [existing] = await pool.execute(
    'SELECT COUNT(*) AS cnt FROM video_portfolio WHERE artistProfileId = ? AND status = ?',
    [profileId, 'active'],
  );
  const count = Number((existing as any[])[0]?.cnt || 0);
  if (count >= 10) throw new PortfolioUploadValidationError('Maximum 10 videos allowed. Remove one to add another.');
  return count;
}

async function getAdmittedPortfolioContext(req: Request) {
  const context = await getPortfolioUploadContext(req);
  await assertPortfolioCapacity(context.pool, context.profile.id);
  return context;
}

// Retain the legacy multipart protocol, but spool only admitted requests to disk.
const upload = multer({
  storage: admittedDiskStorage(),
  limits: {
    fileSize: 500 * 1024 * 1024, // 500MB max
    files: 1, fields: 1, parts: 3, fieldSize: 1024, fieldNameSize: 100,
  },
  fileFilter: (_req, file, cb) => {
    const allowedTypes = ['video/mp4', 'video/quicktime', 'video/webm'];
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only MP4, MOV, and WebM videos are allowed'));
    }
  },
});

const portfolioUpload = multer({
  storage: admittedDiskStorage(),
  limits: { fileSize: 100 * 1024 * 1024, files: 2, fields: 3, parts: 6, fieldSize: 1024, fieldNameSize: 100 },
  fileFilter: (_req, file, cb) => {
    const allowedVideoTypes = ['video/mp4', 'video/quicktime', 'video/webm'];
    const allowedThumbnailTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (file.fieldname === 'video' && allowedVideoTypes.includes(file.mimetype)) {
      cb(null, true);
    } else if (file.fieldname === 'thumbnail' && allowedThumbnailTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only MP4, MOV, and WebM videos with JPEG, PNG, or WebP thumbnails are allowed'));
    }
  },
});

// POST /api/video/upload
router.post('/upload', admittedUpload({
  authorize: getPerformanceUploadContext, maxBodyBytes: 500 * 1024 * 1024 + 16 * 1024, heavy: true, disk: true,
}, upload.single('video'), async (req: Request, res: Response, { user, profile }) => {
  try {
    // Check file
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'No video file provided' });
    }

    // Get duration from form data
    const rawDuration = req.body?.durationSeconds;
    const durationSeconds = rawDuration === undefined || rawDuration === '' ? 0 : Number(rawDuration);
    if (!Number.isFinite(durationSeconds) || durationSeconds < 0 || durationSeconds > 300) {
      return res.status(400).json({ error: 'Video duration must be a finite number between 0 and 300 seconds' });
    }

    // Upload to S3
    const timestamp = Date.now();
    const ext = VIDEO_EXTENSION_BY_MIME[file.mimetype];
    if (!ext) {
      return res.status(400).json({ error: 'Unsupported video format' });
    }
    const fileKey = `performance-videos/${user.id}/${timestamp}.${ext}`;
    file.buffer = await readAdmittedUploadFile(req, file);
    validateAssembledMedia(file.buffer, 'video');
    const { url } = await storagePut(fileKey, file.buffer, file.mimetype, { signal: uploadRequestSignal(req) });
    uploadRequestSignal(req).throwIfAborted();

    // Update artist profile — auto-approve (community flagging model)
    await db.updateArtistProfile(profile.id, {
      performanceVideoUrl: url,
      performanceVideoStatus: 'approved',
      performanceVideoDuration: durationSeconds,
      performanceVideoUploadedAt: new Date(),
      performanceVideoFlagCount: 0,
    } as any);

    return res.json({ success: true, url, status: 'approved' });
  } catch (err: any) {
    console.error('[Video Upload Error]', { kind: err instanceof Error ? err.name : 'UnknownError' });
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Video file must be under 500MB' });
    }
    return res.status(500).json({ error: 'Video upload failed' });
  }
}));

// POST /api/video/performance/start — create an owner-bound main-video upload session.
router.post('/performance/start', admittedUpload({ authorize: getPerformanceUploadContext, maxBodyBytes: 16 * 1024 }, null, async (req: Request, res: Response, { user, profile }) => {
  try {
    const input = readPerformanceUploadInput(req.body);
    const session = createPerformanceUploadSession(input, {
      userId: user.id,
      profileId: profile.id,
      sessionId: randomUUID(),
    });
    return res.json({
      token: signPerformanceUploadSession(session),
      expiresAt: session.expiresAt,
      chunkBytes: PORTFOLIO_UPLOAD_CHUNK_BYTES,
      videoChunkCount: session.videoChunkCount,
      thumbnailChunkCount: session.thumbnailChunkCount,
      requiresConversion: session.requiresConversion,
    });
  } catch (err: any) {
    console.error('[Performance Video Start Error]', { kind: err instanceof Error ? err.name : 'UnknownError' });
    const status = err instanceof PortfolioUploadValidationError ? err.status : 500;
    return res.status(status).json({ error: err instanceof PortfolioUploadValidationError ? err.message : 'Could not start the Performance Video upload' });
  }
}));

async function getPerformanceChunkContext(req: Request) {
  const context = await getPerformanceUploadContext(req);
  const payload = verifyPerformanceUploadSession(String(req.header('x-performance-upload-token') || ''));
  assertPerformanceUploadOwner(payload, { userId: context.user.id, profileId: context.profile.id });
  const kindHeader = String(req.header('x-performance-upload-kind') || '');
  if (kindHeader !== 'video' && kindHeader !== 'thumbnail') throw new PortfolioUploadValidationError('Invalid upload chunk type');
  const index = strictChunkIndex(req.header('x-performance-upload-index') || undefined);
  getExpectedPerformanceChunkLength(payload, kindHeader, index);
  return context;
}

async function getPerformanceFinalizeContext(req: Request) {
  const context = await getPerformanceUploadContext(req);
  const payload = verifyPerformanceUploadSession(strictBodyUploadToken(req));
  assertPerformanceUploadOwner(payload, { userId: context.user.id, profileId: context.profile.id });
  return { ...context, payload };
}

function assemblePerformanceAsset(payload: ReturnType<typeof verifyPerformanceUploadSession>, kind: 'video' | 'thumbnail', req: Request) {
  return assembleAdmittedUpload({
    totalBytes: kind === 'video' ? payload.videoSize : payload.thumbnailSize,
    chunkCount: kind === 'video' ? payload.videoChunkCount : payload.thumbnailChunkCount,
    chunkKey: (index) => getPerformanceChunkKey(payload, kind, index),
    chunkBytes: (index) => getExpectedPerformanceChunkLength(payload, kind, index),
    signal: uploadRequestSignal(req),
  });
}

function assembleUploadedAsset(payload: ReturnType<typeof verifyPortfolioUploadSession>, kind: 'video' | 'thumbnail', req: Request) {
  return assembleAdmittedUpload({
    totalBytes: kind === 'video' ? payload.videoSize : payload.thumbnailSize,
    chunkCount: kind === 'video' ? payload.videoChunkCount : payload.thumbnailChunkCount,
    chunkKey: (index) => getUploadChunkKey(payload, kind, index),
    chunkBytes: (index) => getExpectedChunkLength(payload, kind, index),
    signal: uploadRequestSignal(req),
  });
}

// POST /api/video/performance/chunk — send one bounded, authenticated chunk.
router.post('/performance/chunk', admittedUpload({ authorize: getPerformanceChunkContext, maxBodyBytes: PORTFOLIO_UPLOAD_CHUNK_BYTES }, express.raw({ type: 'application/octet-stream', limit: PORTFOLIO_UPLOAD_CHUNK_BYTES, inflate: false }), async (req: Request, res: Response, { user, profile }) => {
  try {
    const payload = verifyPerformanceUploadSession(String(req.header('x-performance-upload-token') || ''));
    assertPerformanceUploadOwner(payload, { userId: user.id, profileId: profile.id });
    const kindHeader = String(req.header('x-performance-upload-kind') || '');
    if (kindHeader !== 'video' && kindHeader !== 'thumbnail') throw new PortfolioUploadValidationError('Invalid upload chunk type');
    const kind = kindHeader as 'video' | 'thumbnail';
    const index = strictChunkIndex(req.header('x-performance-upload-index') || undefined);
    const expectedLength = getExpectedPerformanceChunkLength(payload, kind, index);
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (body.length !== expectedLength) throw new PortfolioUploadValidationError('Upload chunk size did not match the signed session');
    await storagePut(getPerformanceChunkKey(payload, kind, index), body, 'application/octet-stream', { signal: uploadRequestSignal(req) });
    return res.json({ success: true, kind, index });
  } catch (err: any) {
    console.error('[Performance Video Chunk Error]', { kind: err instanceof Error ? err.name : 'UnknownError' });
    const status = err instanceof PortfolioUploadValidationError ? err.status : 500;
    return res.status(status).json({ error: err instanceof PortfolioUploadValidationError ? err.message : 'Could not upload the Performance Video chunk' });
  }
}));

// POST /api/video/performance/finalize — assemble, validate, store, and replace the main video.
router.post('/performance/finalize', admittedUpload({ authorize: getPerformanceFinalizeContext, maxBodyBytes: 16 * 1024, heavy: true, budgetBytes: ({ payload }) => payload.videoSize + payload.thumbnailSize }, null, async (req: Request, res: Response, { user, profile, payload }) => {
  try {
    const finalVideoUrl = publicStorageUrl(payload.finalVideoKey);
    const currentVideoUrl = String(profile.performanceVideoUrl || '');
    if (currentVideoUrl === finalVideoUrl || currentVideoUrl.endsWith(`/${payload.finalVideoKey}`)) {
      throw new PortfolioUploadValidationError('This Performance Video upload was already completed', 409);
    }

    const sourceBuffer = await assemblePerformanceAsset(payload, 'video', req);
    validateAssembledVideoSource(sourceBuffer, payload.sourceFormat);
    let videoBuffer: Buffer;
    let thumbnailBuffer: Buffer;
    let storedDuration = payload.duration;
    let storedVideoMimeType = payload.videoMimeType;
    let storedThumbnailMimeType = payload.thumbnailMimeType;
    if (payload.requiresConversion) {
      uploadRequestSignal(req).throwIfAborted();
      const converted = await convertPerformanceVideo({ source: sourceBuffer, sourceFormat: payload.sourceFormat });
      videoBuffer = converted.video;
      thumbnailBuffer = converted.thumbnail;
      storedDuration = converted.duration;
      storedVideoMimeType = 'video/mp4';
      storedThumbnailMimeType = 'image/jpeg';
    } else {
      thumbnailBuffer = await assemblePerformanceAsset(payload, 'thumbnail', req);
      validateAssembledMedia(sourceBuffer, 'video');
      validateAssembledMedia(thumbnailBuffer, 'thumbnail');
      videoBuffer = sourceBuffer;
    }

    uploadRequestSignal(req).throwIfAborted();
    const [storedVideo, storedThumbnail] = await Promise.all([
      storagePut(payload.finalVideoKey, videoBuffer, storedVideoMimeType, { signal: uploadRequestSignal(req) }),
      storagePut(payload.finalThumbnailKey, thumbnailBuffer, storedThumbnailMimeType || 'image/jpeg', { signal: uploadRequestSignal(req) }),
    ]);
    uploadRequestSignal(req).throwIfAborted();
    await db.updateArtistProfile(profile.id, {
      performanceVideoUrl: storedVideo.url,
      performanceVideoThumbnail: storedThumbnail.url,
      performanceVideoStatus: 'approved',
      performanceVideoDuration: Math.round(storedDuration),
      performanceVideoUploadedAt: new Date(),
      performanceVideoFlagCount: 0,
    } as any);
    return res.json({ success: true, url: storedVideo.url, thumbnailUrl: storedThumbnail.url, converted: payload.requiresConversion, status: 'approved' });
  } catch (err: any) {
    console.error('[Performance Video Finalize Error]', { kind: err instanceof Error ? err.name : 'UnknownError' });
    const status = err instanceof PortfolioUploadValidationError ? err.status : 500;
    return res.status(status).json({ error: err instanceof PortfolioUploadValidationError ? err.message : 'Could not finish the Performance Video upload' });
  }
}));

// POST /api/video/portfolio/start — create an owner-bound upload session.
router.post('/portfolio/start', admittedUpload({ authorize: getAdmittedPortfolioContext, maxBodyBytes: 16 * 1024 }, null, async (req: Request, res: Response, { user, profile }) => {
  try {
    const input = readPortfolioUploadInput(req.body);
    const session = createPortfolioUploadSession(input, {
      userId: user.id,
      profileId: profile.id,
      sessionId: randomUUID(),
    });
    return res.json({
      token: signPortfolioUploadSession(session),
      expiresAt: session.expiresAt,
      chunkBytes: PORTFOLIO_UPLOAD_CHUNK_BYTES,
      videoChunkCount: session.videoChunkCount,
      thumbnailChunkCount: session.thumbnailChunkCount,
      requiresConversion: session.requiresConversion,
    });
  } catch (err: any) {
    console.error('[Portfolio Video Start Error]', { kind: err instanceof Error ? err.name : 'UnknownError' });
    const status = err instanceof PortfolioUploadValidationError ? err.status : 500;
    return res.status(status).json({ error: err instanceof PortfolioUploadValidationError ? err.message : 'Could not start the video upload' });
  }
}));

const portfolioChunkBody = express.raw({ type: 'application/octet-stream', limit: PORTFOLIO_UPLOAD_CHUNK_BYTES, inflate: false });

async function getPortfolioChunkContext(req: Request) {
  const context = await getAdmittedPortfolioContext(req);
  const payload = verifyPortfolioUploadSession(String(req.header('x-portfolio-upload-token') || ''));
  assertUploadSessionOwner(payload, { userId: context.user.id, profileId: context.profile.id });
  const kindHeader = String(req.header('x-portfolio-upload-kind') || '');
  if (kindHeader !== 'video' && kindHeader !== 'thumbnail') throw new PortfolioUploadValidationError('Invalid upload chunk type');
  const index = strictChunkIndex(req.header('x-portfolio-upload-index') || undefined);
  getExpectedChunkLength(payload, kindHeader, index);
  return context;
}

async function getPortfolioFinalizeContext(req: Request) {
  const context = await getAdmittedPortfolioContext(req);
  const payload = verifyPortfolioUploadSession(strictBodyUploadToken(req));
  assertUploadSessionOwner(payload, { userId: context.user.id, profileId: context.profile.id });
  return { ...context, payload };
}

// POST /api/video/portfolio/chunk — send one bounded, authenticated chunk.
router.post('/portfolio/chunk', admittedUpload({ authorize: getPortfolioChunkContext, maxBodyBytes: PORTFOLIO_UPLOAD_CHUNK_BYTES }, portfolioChunkBody, async (req: Request, res: Response, { user, profile }) => {
  try {
    const payload = verifyPortfolioUploadSession(String(req.header('x-portfolio-upload-token') || ''));
    assertUploadSessionOwner(payload, { userId: user.id, profileId: profile.id });

    const kindHeader = String(req.header('x-portfolio-upload-kind') || '');
    if (kindHeader !== 'video' && kindHeader !== 'thumbnail') throw new PortfolioUploadValidationError('Invalid upload chunk type');
    const kind = kindHeader as 'video' | 'thumbnail';
    const index = strictChunkIndex(req.header('x-portfolio-upload-index') || undefined);
    const expectedLength = getExpectedChunkLength(payload, kind, index);
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (body.length !== expectedLength) throw new PortfolioUploadValidationError('Upload chunk size did not match the signed session');

    const key = getUploadChunkKey(payload, kind, index);
    await storagePut(key, body, 'application/octet-stream', { signal: uploadRequestSignal(req) });
    return res.json({ success: true, kind, index });
  } catch (err: any) {
    console.error('[Portfolio Video Chunk Error]', { kind: err instanceof Error ? err.name : 'UnknownError' });
    const status = err instanceof PortfolioUploadValidationError ? err.status : 500;
    return res.status(status).json({ error: err instanceof PortfolioUploadValidationError ? err.message : 'Could not upload the video chunk' });
  }
}));

// POST /api/video/portfolio/finalize — assemble, validate, store, and catalog.
router.post('/portfolio/finalize', admittedUpload({ authorize: getPortfolioFinalizeContext, maxBodyBytes: 16 * 1024, heavy: true, budgetBytes: ({ payload }) => payload.videoSize + payload.thumbnailSize }, null, async (req: Request, res: Response, { user, profile, pool, payload }) => {
  try {
    const count = await assertPortfolioCapacity(pool, profile.id);
    const legacyVideoUrl = publicStorageUrl(payload.finalVideoKey);
    const legacyThumbnailUrl = publicStorageUrl(payload.finalThumbnailKey);
    const [duplicates] = await pool.execute(
      'SELECT id FROM video_portfolio WHERE videoUrl = ? OR thumbnailUrl = ? OR videoUrl LIKE ? OR thumbnailUrl LIKE ? LIMIT 1',
      [legacyVideoUrl, legacyThumbnailUrl, `%/${payload.finalVideoKey}`, `%/${payload.finalThumbnailKey}`],
    );
    if ((duplicates as any[]).length > 0) {
      throw new PortfolioUploadValidationError('This upload was already added to your portfolio', 409);
    }

    const sourceBuffer = await assembleUploadedAsset(payload, 'video', req);
    validateAssembledVideoSource(sourceBuffer, payload.sourceFormat);
    let videoBuffer: Buffer;
    let thumbnailBuffer: Buffer;
    let storedDuration = payload.duration;
    let storedVideoMimeType = payload.videoMimeType;
    let storedThumbnailMimeType = payload.thumbnailMimeType;
    if (payload.requiresConversion) {
      uploadRequestSignal(req).throwIfAborted();
      const converted = await convertPortfolioVideo({ source: sourceBuffer, sourceFormat: payload.sourceFormat });
      videoBuffer = converted.video;
      thumbnailBuffer = converted.thumbnail;
      storedDuration = converted.duration;
      storedVideoMimeType = 'video/mp4';
      storedThumbnailMimeType = 'image/jpeg';
    } else {
      thumbnailBuffer = await assembleUploadedAsset(payload, 'thumbnail', req);
      validateAssembledMedia(sourceBuffer, 'video');
      validateAssembledMedia(thumbnailBuffer, 'thumbnail');
      videoBuffer = sourceBuffer;
    }
    uploadRequestSignal(req).throwIfAborted();
    const [storedVideo, storedThumbnail] = await Promise.all([
      storagePut(payload.finalVideoKey, videoBuffer, storedVideoMimeType, { signal: uploadRequestSignal(req) }),
      storagePut(payload.finalThumbnailKey, thumbnailBuffer, storedThumbnailMimeType, { signal: uploadRequestSignal(req) }),
    ]);
    uploadRequestSignal(req).throwIfAborted();
    const videoUrl = storedVideo.url;
    const thumbnailUrl = storedThumbnail.url;

    const [result] = await pool.execute(
      'INSERT INTO video_portfolio (artistProfileId, title, videoUrl, thumbnailUrl, category, duration, sortOrder, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [profile.id, payload.title, videoUrl, thumbnailUrl, payload.category, Math.round(storedDuration) || null, count, 'active'],
    );

    return res.json({ success: true, id: (result as any).insertId, url: videoUrl, thumbnailUrl, converted: payload.requiresConversion });
  } catch (err: any) {
    console.error('[Portfolio Video Finalize Error]', { kind: err instanceof Error ? err.name : 'UnknownError' });
    const status = err instanceof PortfolioUploadValidationError ? err.status : 500;
    return res.status(status).json({ error: err instanceof PortfolioUploadValidationError ? err.message : 'Could not finish the video upload' });
  }
}));

// POST /api/video/portfolio — backward-compatible multipart upload for short clips.
router.post('/portfolio', admittedUpload({
  authorize: getAdmittedPortfolioContext, maxBodyBytes: 103 * 1024 * 1024 + 16 * 1024, heavy: true, disk: true,
}, portfolioUpload.fields([
  { name: 'video', maxCount: 1 },
  { name: 'thumbnail', maxCount: 1 },
]), async (req: Request, res: Response, { user, profile, pool }) => {
  try {
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const file = files?.video?.[0];
    const thumbnail = files?.thumbnail?.[0];
    if (!file) return res.status(400).json({ error: 'Select a video file to upload' });
    if (!thumbnail) return res.status(400).json({ error: 'We could not create the video thumbnail. Please try the upload again.' });
    if (thumbnail.size > 3 * 1024 * 1024) {
      return res.status(400).json({ error: 'Video thumbnail must be under 3MB' });
    }

    const rawTitle = req.body?.title;
    const rawCategory = req.body?.category;
    const rawDuration = req.body?.durationSeconds;
    if ((rawTitle !== undefined && typeof rawTitle !== 'string') ||
        (rawCategory !== undefined && typeof rawCategory !== 'string') ||
        (rawDuration !== undefined && typeof rawDuration !== 'string' && typeof rawDuration !== 'number')) {
      return res.status(400).json({ error: 'Invalid portfolio video fields' });
    }
    const title = String(rawTitle || '').trim();
    const category = String(rawCategory || '') as VideoPortfolioCategory;
    const duration = rawDuration === undefined || rawDuration === '' ? 0 : Number(rawDuration);
    if (!title || title.length > 255) {
      return res.status(400).json({ error: 'Enter a video title between 1 and 255 characters' });
    }
    if (!VIDEO_PORTFOLIO_CATEGORIES.includes(category)) {
      return res.status(400).json({ error: 'Select a valid video category' });
    }
    if (!Number.isFinite(duration) || duration < 0 || duration > 120) {
      return res.status(400).json({ error: 'Portfolio videos must be 2 minutes or less' });
    }

    const count = await assertPortfolioCapacity(pool, profile.id);
    file.buffer = await readAdmittedUploadFile(req, file);
    thumbnail.buffer = await readAdmittedUploadFile(req, thumbnail);
    validateAssembledMedia(file.buffer, 'video');
    validateAssembledMedia(thumbnail.buffer, 'thumbnail');

    const safeExtension = file.mimetype === 'video/quicktime'
      ? 'mov'
      : file.mimetype === 'video/webm' ? 'webm' : 'mp4';
    const timestamp = Date.now();
    const fileKey = `video-portfolio/${user.id}/${timestamp}.${safeExtension}`;
    const { url } = await storagePut(fileKey, file.buffer, file.mimetype, { signal: uploadRequestSignal(req) });
    const thumbnailKey = `video-portfolio/${user.id}/thumbnails/${timestamp}.jpg`;
    const { url: thumbnailUrl } = await storagePut(thumbnailKey, thumbnail.buffer, thumbnail.mimetype, { signal: uploadRequestSignal(req) });
    uploadRequestSignal(req).throwIfAborted();

    const [result] = await pool.execute(
      'INSERT INTO video_portfolio (artistProfileId, title, videoUrl, thumbnailUrl, category, duration, sortOrder, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [profile.id, title, url, thumbnailUrl, category, duration || null, count, 'active'],
    );

    return res.json({ success: true, id: (result as any).insertId, url, thumbnailUrl });
  } catch (err: any) {
    console.error('[Portfolio Video Upload Error]', { kind: err instanceof Error ? err.name : 'UnknownError' });
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Portfolio video must be under 100MB' });
    }
    return res.status(500).json({ error: 'Portfolio video upload failed' });
  }
}));

export default router;
