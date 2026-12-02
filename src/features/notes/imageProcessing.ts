/**
 * Photos are downscaled and re-encoded before they are stored, so a 12-megapixel camera
 * picture does not fill the browser storage: the longer edge is at most 2000 px, JPEG ~0.85.
 * Small PNG/WebP/JPEG files and GIFs (animation) are kept as they are.
 */
import { extForMime, fitWithin } from '../../domain/attachments';
import { addAttachment } from '../../db/services/attachments';
import type { NoteAttachment } from '../../db/types';

export const MAX_EDGE = 2000;
export const JPEG_QUALITY = 0.85;
const KEEP_BELOW_BYTES = 600 * 1024;
export const MAX_INPUT_BYTES = 40 * 1024 * 1024;

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
}

async function decode(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch {
      /* fall back to <img> (older Safari) */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Bild konnte nicht umgewandelt werden.'))), type, quality));
}

const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

export async function processImage(file: Blob): Promise<{ data: Uint8Array; mime: string; width: number; height: number }> {
  if (file.size > MAX_INPUT_BYTES) throw new Error('Das Bild ist zu groß (über 40 MB).');
  const img = await decode(file).catch(() => {
    throw new Error('Dieses Bildformat kann der Browser nicht lesen.');
  });
  try {
    const target = fitWithin(img.width, img.height, MAX_EDGE);
    const keepable = ['image/jpeg', 'image/png', 'image/webp'].includes(file.type) && file.size <= KEEP_BELOW_BYTES;
    if (file.type === 'image/gif' || (!target.scaled && keepable)) return { data: await bytesOf(file), mime: file.type, width: img.width, height: img.height };
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Bildbearbeitung wird in diesem Browser nicht unterstützt.');
    // JPEG has no transparency: paint white below transparent PNGs.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img.source, 0, 0, target.width, target.height);
    const blob = await canvasBlob(canvas, 'image/jpeg', JPEG_QUALITY);
    return { data: await bytesOf(blob), mime: 'image/jpeg', width: target.width, height: target.height };
  } finally {
    img.close();
  }
}

/** Processes and stores an image file; returns the new attachment. */
export async function importImageFile(file: Blob): Promise<NoteAttachment> {
  const p = await processImage(file);
  return addAttachment({ ...p, ext: extForMime(p.mime), prefix: 'bild' });
}

/** Stores a canvas drawing as PNG (sketches keep sharp lines and transparency). */
export async function saveCanvasAsAttachment(canvas: HTMLCanvasElement): Promise<NoteAttachment> {
  const blob = await canvasBlob(canvas, 'image/png');
  return addAttachment({ data: await bytesOf(blob), mime: 'image/png', ext: 'png', prefix: 'skizze', width: canvas.width, height: canvas.height });
}
