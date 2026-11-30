import { ApiError } from '../../services/http';

export const bulletinPhotoAccept = '.jpg,.jpeg,.png,.gif,.bmp,.tif,.tiff';
export const bulletinPhotoLimit = 10 * 1024 * 1024;

export async function checkBulletinPhoto(file: File): Promise<void> {
  if (!file.size) throw new Error('اختر صورة غير فارغة.');
  if (file.size > bulletinPhotoLimit) throw new Error('حجم الصورة أكبر من الحد المسموح وهو 10 ميغابايت.');
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const startsWith = (...bytes: number[]) => bytes.every((byte, index) => header[index] === byte);
  const supported = (
    ((extension === 'jpg' || extension === 'jpeg') && startsWith(255, 216, 255))
    || (extension === 'png' && startsWith(137, 80, 78, 71, 13, 10, 26, 10))
    || (extension === 'gif' && (startsWith(71, 73, 70, 56, 55, 97) || startsWith(71, 73, 70, 56, 57, 97)))
    || (extension === 'bmp' && startsWith(66, 77))
    || ((extension === 'tif' || extension === 'tiff') && (startsWith(73, 73, 42, 0) || startsWith(77, 77, 0, 42)))
  );
  if (!supported) throw new Error('صيغة الصورة غير صالحة. اختر ملف JPG أو PNG أو GIF أو BMP أو TIFF.');
}

export function bulletinMediaError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 413 || error.code === 'bulletin_photo_size') return 'حجم الصورة أكبر من الحد الذي يسمح به الجسر.';
    if (error.code === 'bulletin_photo_invalid') return 'رفض الجسر صيغة الصورة أو بياناتها. اختر صورة صالحة وحاول مجددًا.';
    if (error.code === 'bulletin_photo_unavailable') return 'رفع الصور غير متاح لحقل الصورة في هذا التصميم.';
    if (error.code === 'bulletin_stale') return 'تغيّرت نسخة الموجز. راجع أحدث نسخة قبل تطبيق التعديل.';
    if (error.code === 'bulletin_scene_image_stale') return 'تغيّرت قائمة صور المشهد. حدّث القائمة وأعد الاختيار.';
  }
  return error instanceof Error ? error.message : 'تعذّر حفظ صورة الموجز.';
}
