import { auth } from './firebase';
import { memberRequest } from './memberApi';

const MAX_WIDTH_PX = 1200;
const JPEG_QUALITY = 0.82;

export function isCloudinaryConfigured(): boolean {
  return process.env.NEXT_PUBLIC_MEMBER_PHOTO_UPLOADS !== 'disabled';
}

// Downscale to <= MAX_WIDTH_PX wide and re-encode as JPEG, mirroring Android's
// single compression pass (expo-image-manipulator resize+compress).
async function compressImage(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_WIDTH_PX / bitmap.width, 1600 / bitmap.height);
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    return file; // fall back to the original if canvas is unavailable
  }
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  return new Promise<Blob>((resolve) => {
    canvas.toBlob(
      (blob) => resolve(blob ?? file),
      'image/jpeg',
      JPEG_QUALITY,
    );
  });
}

export async function uploadUserPhoto(file: File, uid: string): Promise<string> {
  await auth.authStateReady();
  if (auth.currentUser?.uid !== uid) throw new Error('Sign in to continue.');
  if (file.size > 12 * 1024 * 1024) throw new Error('Choose a photo under 12 MB.');
  const compressed = await compressImage(file);
  if (compressed.size > 3 * 1024 * 1024) throw new Error('Photo must be smaller than 3 MB.');
  const { secure_url } = await memberRequest<{ secure_url: string }>('photo', compressed, 'image/jpeg');
  return secure_url;
}
