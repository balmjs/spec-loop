/**
 * Client-Side Adaptive Image Downscaling & Tall-Page Slicing for Multimodal Vision Audit.
 * Keeps lossless originals untouched in StorageAdapter while producing lightweight WebP
 * (<= 1600px wide, quality 0.82) copies when bitmaps are oversized or ultra-tall.
 */

import type { DesignAssetItem } from '@/stores/task-store';

export interface PreparedAuditImage {
  assetId: string;
  mimeType: string;
  base64: string;
}

const MAX_WIDTH = 1600;
const MAX_SINGLE_SLICE_HEIGHT = 2200;
const SLICE_OVERLAP_PX = 120;
const MAX_SLICES_PER_ASSET = 3;
const COMPRESS_TRIGGER_BYTES = 3.5 * 1024 * 1024;
const WEBP_QUALITY = 0.82;

function loadImageElement(blobUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode design image for Vision Audit'));
    img.src = blobUrl;
  });
}

function encodeCanvasRegion(
  source: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dw: number,
  dh: number
): { mimeType: string; base64: string } {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(dw));
  canvas.height = Math.max(1, Math.round(dh));
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

  let dataUrl = canvas.toDataURL('image/webp', WEBP_QUALITY);
  let mimeType = 'image/webp';
  if (!dataUrl.startsWith('data:image/webp;base64,')) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    mimeType = 'image/jpeg';
  }
  const base64 = dataUrl.split(',')[1] || '';
  return { mimeType, base64 };
}

/**
 * Prepares downscaled WebP audit copies ONLY for bitmaps that are oversized (>= 3.5MB),
 * wider than 1600px, or ultra-tall (> 2400px). Small bitmaps can be read directly on the server.
 */
export async function prepareVisionAuditImages(
  assets: DesignAssetItem[],
  allowTallSlicing: boolean
): Promise<PreparedAuditImage[]> {
  const prepared: PreparedAuditImage[] = [];

  for (const asset of assets) {
    if (asset.isSvg || asset.imageUrl.toLowerCase().endsWith('.svg')) continue;

    const resp = await fetch(asset.imageUrl, { credentials: 'include' });
    if (!resp.ok) continue;
    const blob = await resp.blob();
    if (blob.type.toLowerCase().includes('svg')) continue;

    const blobUrl = URL.createObjectURL(blob);
    try {
      const img = await loadImageElement(blobUrl);
      const natW = img.naturalWidth || img.width;
      const natH = img.naturalHeight || img.height;
      if (!natW || !natH) continue;

      const needsResize =
        blob.size >= COMPRESS_TRIGGER_BYTES || natW > MAX_WIDTH || natH > MAX_SINGLE_SLICE_HEIGHT;
      if (!needsResize) continue;

      const scale = natW > MAX_WIDTH ? MAX_WIDTH / natW : 1;
      const targetW = Math.max(1, Math.round(natW * scale));
      const targetH = Math.max(1, Math.round(natH * scale));

      if (allowTallSlicing && targetH > MAX_SINGLE_SLICE_HEIGHT) {
        const sliceCount = Math.min(
          MAX_SLICES_PER_ASSET,
          Math.ceil(targetH / (MAX_SINGLE_SLICE_HEIGHT - SLICE_OVERLAP_PX))
        );
        const srcSliceH = Math.ceil(natH / sliceCount);
        const srcOverlap = Math.round(SLICE_OVERLAP_PX / scale);
        for (let i = 0; i < sliceCount; i++) {
          const sy = Math.max(0, i * srcSliceH - (i > 0 ? srcOverlap : 0));
          const remaining = natH - sy;
          const sh = i === sliceCount - 1 ? remaining : Math.min(remaining, srcSliceH + srcOverlap);
          const dh = Math.max(1, Math.round(sh * scale));
          const encoded = encodeCanvasRegion(img, 0, sy, natW, sh, targetW, dh);
          if (encoded.base64) {
            prepared.push({ assetId: asset.id, mimeType: encoded.mimeType, base64: encoded.base64 });
          }
        }
      } else {
        const clampedScale = Math.min(scale, MAX_SINGLE_SLICE_HEIGHT / natH);
        const dw = Math.max(1, Math.round(natW * clampedScale));
        const dh = Math.max(1, Math.round(natH * clampedScale));
        const encoded = encodeCanvasRegion(img, 0, 0, natW, natH, dw, dh);
        if (encoded.base64) {
          prepared.push({ assetId: asset.id, mimeType: encoded.mimeType, base64: encoded.base64 });
        }
      }
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  return prepared;
}
