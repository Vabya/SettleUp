export interface PreparedImage {
  blob: Blob;
  dataUrl: string;
  base64: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
}

/**
 * Client-side image prep (§13):
 * 1. Convert HEIC/HEIF -> JPEG if needed
 * 2. Fix EXIF orientation & downscale to <= 1600px long edge
 * 3. Export JPEG at quality ~0.8 (~200-400 KB)
 */
export async function prepareReceiptImage(file: File): Promise<PreparedImage> {
  let sourceBlob: Blob = file;
  const lowerName = file.name.toLowerCase();
  if (
    file.type === 'image/heic' ||
    file.type === 'image/heif' ||
    lowerName.endsWith('.heic') ||
    lowerName.endsWith('.heif')
  ) {
    const heic2any = (await import('heic2any')).default;
    const converted = await heic2any({
      blob: file,
      toType: 'image/jpeg',
      quality: 0.85,
    });
    sourceBlob = Array.isArray(converted) ? converted[0] : converted;
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(sourceBlob, {
      imageOrientation: 'from-image',
    });
  } catch {
    bitmap = await createImageBitmap(sourceBlob);
  }

  const maxEdge = 1600;
  let targetW = bitmap.width;
  let targetH = bitmap.height;
  if (Math.max(targetW, targetH) > maxEdge) {
    if (targetW >= targetH) {
      targetH = Math.round((targetH * maxEdge) / targetW);
      targetW = maxEdge;
    } else {
      targetW = Math.round((targetW * maxEdge) / targetH);
      targetH = maxEdge;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.drawImage(bitmap, 0, 0, targetW, targetH);
  bitmap.close();

  const outBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode JPEG'))),
      'image/jpeg',
      0.8
    );
  });

  const dataUrl = await blobToDataUrl(outBlob);
  const base64 = dataUrl.split(',')[1] ?? '';

  return {
    blob: outBlob,
    dataUrl,
    base64,
    mimeType: 'image/jpeg',
    width: targetW,
    height: targetH,
  };
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
