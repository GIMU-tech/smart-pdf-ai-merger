import type { Rect } from '../model/types';

export interface RuntimeSceneAsset {
  width: number;
  height: number;
  sourceRect?: Rect;
  drawable?: CanvasImageSource;
  blob?: Blob;
  fallbackAssetId?: string;
}

interface StoredRuntimeSceneAsset extends RuntimeSceneAsset {
  drawablePromise?: Promise<CanvasImageSource>;
  objectUrl?: string;
}

function loadHtmlImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('런타임 장면 이미지를 해석하지 못했습니다.'));
    image.src = url;
  });
}

async function decodeBlob(blob: Blob, objectUrl: string) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob);
    } catch {
      // SVG and foreignObject support varies; HTMLImageElement is the safe browser fallback.
    }
  }
  return loadHtmlImage(objectUrl);
}

/**
 * Owns all non-JSON scene resources. Project state stores only matching asset ids
 * and metadata; canvases, image bitmaps, blobs, and object URLs stay here.
 */
export class RuntimeSceneAssetStore {
  private readonly assets = new Map<string, StoredRuntimeSceneAsset>();
  private sceneFallbackAssetId: string | null = null;

  register(assetId: string, asset: RuntimeSceneAsset) {
    this.delete(assetId);
    this.assets.set(assetId, { ...asset });
    return assetId;
  }

  registerBlob(assetId: string, blob: Blob, width: number, height: number, options: Omit<RuntimeSceneAsset, 'blob' | 'width' | 'height'> = {}) {
    return this.register(assetId, { ...options, blob, width, height });
  }

  setSceneFallback(assetId: string | null) {
    if (assetId !== null && !this.assets.has(assetId)) throw new Error(`런타임 장면 폴백 자산을 찾을 수 없습니다: ${assetId}.`);
    this.sceneFallbackAssetId = assetId;
  }

  getSceneFallbackAssetId() {
    return this.sceneFallbackAssetId;
  }

  has(assetId: string) {
    return this.assets.has(assetId);
  }

  getMetadata(assetId: string) {
    const asset = this.assets.get(assetId);
    return asset ? { width: asset.width, height: asset.height, sourceRect: asset.sourceRect } : null;
  }

  async resolve(assetId: string, visited = new Set<string>()): Promise<{ drawable: CanvasImageSource; width: number; height: number; sourceRect?: Rect } | null> {
    if (visited.has(assetId)) throw new Error(`런타임 장면 자산 폴백에서 순환 참조가 감지되었습니다: ${assetId}.`);
    visited.add(assetId);
    const asset = this.assets.get(assetId);
    if (!asset) return null;
    try {
      if (!asset.drawable) {
        if (!asset.blob) throw new Error('런타임 장면 자산에 그릴 수 있는 원본이 없습니다.');
        if (!asset.objectUrl) asset.objectUrl = URL.createObjectURL(asset.blob);
        asset.drawablePromise ??= decodeBlob(asset.blob, asset.objectUrl);
        asset.drawable = await asset.drawablePromise;
      }
      return { drawable: asset.drawable, width: asset.width, height: asset.height, sourceRect: asset.sourceRect };
    } catch (error) {
      if (asset.fallbackAssetId) return this.resolve(asset.fallbackAssetId, visited);
      throw error;
    }
  }

  delete(assetId: string) {
    const asset = this.assets.get(assetId);
    if (!asset) return;
    if (asset.objectUrl) URL.revokeObjectURL(asset.objectUrl);
    if (typeof ImageBitmap !== 'undefined' && asset.drawable instanceof ImageBitmap) asset.drawable.close();
    this.assets.delete(assetId);
    if (this.sceneFallbackAssetId === assetId) this.sceneFallbackAssetId = null;
  }

  clear() {
    for (const assetId of [...this.assets.keys()]) this.delete(assetId);
  }
}
