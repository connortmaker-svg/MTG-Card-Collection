import { api } from '../api';

const MAX_ART_WIDTH = 745;
const MAX_ART_HEIGHT = 1040;

/**
 * Resizes/compresses a user-selected image file to crisp card resolution (max 745x1040)
 * and uploads it to the local server's gitignored data/custom-art/ folder.
 */
export async function uploadCustomCardArtFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a PNG, JPEG, or WebP image file.');
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error('Image file is too large (max 15 MB before compression).');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read image file.'));
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });

  // Load into an Image so we can downscale oversized phone photos cleanly
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Unsupported or corrupted image file.'));
    el.src = dataUrl;
  });

  let finalDataUrl = dataUrl;
  const needsResize =
    img.naturalWidth > MAX_ART_WIDTH ||
    img.naturalHeight > MAX_ART_HEIGHT ||
    !/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(dataUrl) ||
    dataUrl.length > 1_200_000;

  if (needsResize) {
    const scale = Math.min(
      1,
      MAX_ART_WIDTH / Math.max(1, img.naturalWidth),
      MAX_ART_HEIGHT / Math.max(1, img.naturalHeight)
    );
    const targetW = Math.max(1, Math.round(img.naturalWidth * scale));
    const targetH = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, targetW, targetH);
      const webp = canvas.toDataURL('image/webp', 0.88);
      finalDataUrl = webp.startsWith('data:image/webp')
        ? webp
        : canvas.toDataURL('image/jpeg', 0.88);
    }
  }

  const res = await api.uploadCustomArt(finalDataUrl);
  return res.url;
}
