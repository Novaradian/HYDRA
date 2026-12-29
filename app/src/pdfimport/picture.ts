// Pictures for Import › Circuit from screenshot or picture: decoding a PNG/JPG (or a screenshot pasted with Ctrl+V)
// into pixels in the page, and finding a picture on the clipboard. The pixels go to raster.ts; nothing leaves this PC.
import type { Img } from './raster';

export const isPicture = (f: { type?: string; name?: string }) => /^image\//.test(f.type || '') || /\.(png|jpe?g|bmp|gif|webp)$/i.test(f.name || '');

export async function decodePicture(blob: Blob): Promise<Img> {
  let bmp: ImageBitmap | HTMLImageElement;
  try { bmp = await createImageBitmap(blob); }
  catch { bmp = await new Promise<HTMLImageElement>((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('This picture could not be opened (PNG, JPG, BMP, GIF or WebP)')); im.src = URL.createObjectURL(blob); }); }
  const W = (bmp as any).width, H = (bmp as any).height; if (!W || !H) throw new Error('The picture is empty');
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true } as any) as CanvasRenderingContext2D;
  g.drawImage(bmp as any, 0, 0); const d = g.getImageData(0, 0, W, H); (bmp as any).close?.();
  return { width: W, height: H, data: d.data };
}

// the picture in a paste event (Ctrl+V), if there is one
export function pictureOfPaste(e: ClipboardEvent): File | null {
  const items = e.clipboardData?.items; if (!items) return null;
  for (const it of Array.from(items)) if (it.kind === 'file' && /^image\//.test(it.type)) { const f = it.getAsFile(); if (f) return new File([f], f.name && f.name !== 'image.png' ? f.name : 'Screenshot.png', { type: f.type }); }
  return null;
}

// read a picture from the clipboard from a menu (the browser may ask once for permission); null when there is none
export async function readClipboardPicture(): Promise<File | null> {
  const cb: any = (navigator as any).clipboard; if (!cb?.read) return null;
  try { const items = await cb.read(); for (const it of items) { const ty = (it.types as string[]).find(x => /^image\//.test(x)); if (ty) { const b = await it.getType(ty); return new File([b], 'Screenshot.png', { type: ty }); } } }
  catch { /* no permission or nothing there */ }
  return null;
}
