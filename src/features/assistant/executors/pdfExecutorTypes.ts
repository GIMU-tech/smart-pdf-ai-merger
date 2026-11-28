export type PdfSourceFile = Blob & { name: string };

const MEBIBYTE = 1024 * 1024;

export const PDF_WEB_LIMITS = Object.freeze({
  maxFileBytes: 100 * MEBIBYTE,
  maxMergeTotalBytes: 200 * MEBIBYTE,
  maxPagesPerMergeSource: 500,
  maxMergedPages: 1_000,
  maxSplitPages: 300,
});

export function extensionOfPdfSource(file: PdfSourceFile): string {
  const extension = file.name.split('.').pop()?.toLowerCase();
  return extension === file.name.toLowerCase() ? '' : extension || '';
}

export function assertPdfWebFileSize(file: PdfSourceFile): void {
  if (file.size > PDF_WEB_LIMITS.maxFileBytes) {
    throw new Error(`${file.name} 파일이 웹 PDF 작업 한도(100MB)를 초과합니다.`);
  }
}

export async function hasPdfSignature(file: PdfSourceFile): Promise<boolean> {
  if (file.size < 5) return false;
  const header = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  return header.length === 5
    && header[0] === 0x25
    && header[1] === 0x50
    && header[2] === 0x44
    && header[3] === 0x46
    && header[4] === 0x2d;
}

export type PdfArtifactMetadata = Record<string, string | number | boolean | string[]>;

export type PdfBlobArtifact<Metadata extends PdfArtifactMetadata = PdfArtifactMetadata> = {
  id: string;
  kind: 'file';
  name: string;
  fileName: string;
  mimeType: 'application/pdf';
  size: number;
  blob: Blob;
  metadata: Metadata;
  createdAt: number;
};

export function createPdfBlobArtifact<Metadata extends PdfArtifactMetadata>(
  fileName: string,
  blob: Blob,
  metadata: Metadata,
): PdfBlobArtifact<Metadata> {
  return {
    id: crypto.randomUUID(),
    kind: 'file',
    name: fileName,
    fileName,
    mimeType: 'application/pdf',
    size: blob.size,
    blob,
    metadata,
    createdAt: Date.now(),
  };
}
