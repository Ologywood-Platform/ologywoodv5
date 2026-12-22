import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { storagePut } from '../storage';
import { inspectUploadBase64, PROFILE_IMAGE_MAX_BYTES, reserveUploadResources, withUploadAdmission } from './resourceUploadSecurity';

/** The profile must be resolved before calling this helper. One fixed object per owner/type. */
export async function uploadBoundedProfilePhoto(input: { fileData: string; mimeType: string }, userId: number, kind: 'artist' | 'venue' | 'avatar') {
  const { encoded, bytes } = inspectUploadBase64(input.fileData, input.mimeType, PROFILE_IMAGE_MAX_BYTES);
  return withUploadAdmission(userId, async signal => {
    await reserveUploadResources(userId, bytes);
    signal.throwIfAborted();
    let image: Buffer;
    try {
      image = await sharp(Buffer.from(encoded, 'base64'), { limitInputPixels: 16_000_000, animated: false })
        .rotate().resize(2000, 2000, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).timeout({ seconds: 20 }).toBuffer();
    } catch {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid image or image dimensions exceed the limit.' });
    }
    signal.throwIfAborted();
    if (image.length > PROFILE_IMAGE_MAX_BYTES) throw new TRPCError({ code: 'PAYLOAD_TOO_LARGE', message: 'Profile image exceeds 10 MB.' });
    // Fixed key prevents new orphan accumulation even if the subsequent profile write fails.
    // Historical randomly named objects require a separately reviewed provider cleanup.
    const stored = await storagePut(`${kind}-profile-photos/${userId}/current.webp`, image, 'image/webp', { signal });
    // Refresh browser/CDN display caches without allocating a new storage object.
    // Never modify provider-signed URL queries; only our own proxy paths are mutable.
    if (!stored.url.startsWith('/manus-storage/')) return stored;
    const url = new URL(stored.url, 'https://relative-profile.invalid');
    url.searchParams.set('v', randomUUID());
    return { ...stored, url: `${url.pathname}${url.search}${url.hash}` };
  });
}
