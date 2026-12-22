import type { Express } from "express";
import { ENV } from "./env";
import { posix } from 'node:path';
import { BoundedStorageAssetCache, readBoundedStorageBody, StorageBodyLimitError } from '../services/boundedStorageProxy';

export function isPrivateMediaUploadKey(key: string): boolean {
  let decoded = key;
  try { for (let i = 0; i < 3; i++) { const next = decodeURIComponent(decoded); if (next === decoded) break; decoded = next; } }
  catch { return true; }
  const normalized = posix.normalize('/' + decoded.replace(/\\/g, '/')).replace(/^\/+/, '');
  return normalized === 'media-uploads/private' || normalized.startsWith('media-uploads/private/');
}

// In-memory cache for small assets (badges, icons) to avoid repeated fetches
const assetCache = new BoundedStorageAssetCache();
const MAX_PROXY_BYTES = 64 * 1024 * 1024;
let activeFetches = 0;

export function registerStorageProxy(app: Express) {
  app.get("/manus-storage/*", async (req, res) => {
    const key = (req.params as any)[0] as string;
    if (!key || key.length > 2048) {
      res.status(400).send("Missing storage key");
      return;
    }
    // Original upload chunks are never public assets, including for signed-in owners.
    if (isPrivateMediaUploadKey(key)) {
      res.set('Cache-Control', 'no-store').status(404).json({ error: 'Not found' });
      return;
    }
    if (!ENV.forgeApiUrl || !ENV.forgeApiKey) {
      res.status(500).send("Storage proxy not configured");
      return;
    }

    // Replacement keys are mutable: never retain an earlier profile image.
    const mutableProfileImage = /^(?:artist|venue|avatar)-profile-photos\/[1-9]\d*\/current\.webp$/.test(key);
    // Check in-memory cache first
    const cached = mutableProfileImage ? undefined : assetCache.get(key);
    if (cached) {
      res.set("Content-Type", cached.contentType);
      res.set("Cache-Control", "public, max-age=3600");
      res.send(cached.buffer);
      return;
    }

    if (activeFetches >= 4) {
      res.set('Retry-After', '5').status(429).send('Storage proxy busy');
      return;
    }
    activeFetches++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    timer.unref?.();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', onClose);
    try {
      const forgeUrl = new URL(
        "v1/storage/presign/get",
        ENV.forgeApiUrl.replace(/\/+$/, "") + "/",
      );
      forgeUrl.searchParams.set("path", key);
      const forgeResp = await fetch(forgeUrl, {
        headers: { Authorization: `Bearer ${ENV.forgeApiKey}` },
        signal: controller.signal,
        redirect: 'error',
      });
      if (!forgeResp.ok) {
        await forgeResp.body?.cancel().catch(() => {});
        console.error(`[StorageProxy] forge error: ${forgeResp.status}`);
        res.status(502).send("Storage backend error");
        return;
      }
      const { url } = JSON.parse((await readBoundedStorageBody(forgeResp, 32 * 1024, controller.signal)).toString('utf8')) as { url: string };
      if (!url) {
        res.status(502).send("Empty signed URL from backend");
        return;
      }

      // Fetch the actual file bytes and pipe them directly to the client
      const fileResp = await fetch(url, { signal: controller.signal, redirect: 'error' });
      if (!fileResp.ok) {
        await fileResp.body?.cancel().catch(() => {});
        console.error(`[StorageProxy] file fetch error: ${fileResp.status}`);
        res.status(502).send("Failed to fetch file from storage");
        return;
      }

      const contentType = fileResp.headers.get("content-type") || "application/octet-stream";
      const buffer = await readBoundedStorageBody(fileResp, MAX_PROXY_BYTES, controller.signal);

      // Cache small files (< 500KB) in memory
      if (!mutableProfileImage) assetCache.set(key, buffer, contentType);

      res.set("Content-Type", contentType);
      res.set("Cache-Control", mutableProfileImage ? 'no-store' : 'public, max-age=3600');
      res.send(buffer);
    } catch (err) {
      console.error("[StorageProxy] failed", { code: (err as { code?: unknown })?.code });
      if (!res.destroyed) res.status(err instanceof StorageBodyLimitError ? 413 : controller.signal.aborted ? 504 : 502).send('Storage proxy error');
    } finally {
      clearTimeout(timer);
      res.off('close', onClose);
      activeFetches--;
    }
  });
}
