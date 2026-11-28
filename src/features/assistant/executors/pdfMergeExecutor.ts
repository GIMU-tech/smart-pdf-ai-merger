import { PDFDocument } from 'pdf-lib';
import {
  assertPdfWebFileSize,
  createPdfBlobArtifact,
  extensionOfPdfSource,
  hasPdfSignature,
  PDF_WEB_LIMITS,
  type PdfBlobArtifact,
  type PdfSourceFile,
} from './pdfExecutorTypes';

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg']);

type RasterizedImage = {
  bytes: Uint8Array;
  width: number;
  height: number;
};

export type PdfMergeInput = {
  files: readonly PdfSourceFile[];
  outputName?: string;
};

export type PdfMergeMetadata = {
  operation: 'pdf.merge';
  pageCount: number;
  sourceCount: number;
  sourceFiles: string[];
};

export type PdfMergeResult = {
  artifact: PdfBlobArtifact<PdfMergeMetadata>;
};

export type PdfMergeDependencies = {
  rasterizeImage: (file: PdfSourceFile) => Promise<RasterizedImage>;
};

async function rasterizeImageInBrowser(file: PdfSourceFile): Promise<RasterizedImage> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('이미지를 읽을 수 없습니다.'));
      image.src = url;
    });

    const width = image.naturalWidth || image.width || 1000;
    const height = image.naturalHeight || image.height || 1000;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('이미지 변환 캔버스를 만들 수 없습니다.');

    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(result => {
        if (result) resolve(result);
        else reject(new Error('이미지를 PDF 페이지로 변환하지 못했습니다.'));
      }, 'image/png');
    });

    return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function loadPdfCompatibleSource(file: PdfSourceFile) {
  const extension = extensionOfPdfSource(file);
  if (extension !== 'pdf' && extension !== 'ai') {
    throw new Error(`${file.name} 형식은 PDF 병합에서 지원하지 않습니다.`);
  }
  const pdfCompatible = await hasPdfSignature(file);
  if (!pdfCompatible) {
    if (extension === 'ai') {
      throw new Error(
        `${file.name}은(는) PDF 호환 AI 파일이 아닙니다. Illustrator에서 PDF 호환 파일 만들기 옵션으로 다시 저장해주세요.`,
      );
    }
    throw new Error(`${file.name}은(는) 유효한 PDF 파일이 아닙니다.`);
  }
  try {
    return await PDFDocument.load(await file.arrayBuffer(), { ignoreEncryption: true });
  } catch (error) {
    throw new Error(`${file.name} PDF 내용을 읽을 수 없습니다. 파일이 손상되었거나 지원하지 않는 PDF 구조입니다.`, {
      cause: error,
    });
  }
}

export async function executePdfMerge(
  input: PdfMergeInput,
  dependencies: PdfMergeDependencies = { rasterizeImage: rasterizeImageInBrowser },
): Promise<PdfMergeResult> {
  if (input.files.length < 2) throw new Error('파일을 2개 이상 추가해주세요.');
  for (const file of input.files) assertPdfWebFileSize(file);
  const totalBytes = input.files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > PDF_WEB_LIMITS.maxMergeTotalBytes) {
    throw new Error('병합할 파일의 전체 크기가 웹 PDF 병합 한도(200MB)를 초과합니다.');
  }

  const merged = await PDFDocument.create();
  for (const file of input.files) {
    if (IMAGE_EXTENSIONS.has(extensionOfPdfSource(file))) {
      if (merged.getPageCount() >= PDF_WEB_LIMITS.maxMergedPages) {
        throw new Error(`병합 결과가 웹 PDF 병합 한도(${PDF_WEB_LIMITS.maxMergedPages}페이지)를 초과합니다.`);
      }
      const image = await dependencies.rasterizeImage(file);
      const embedded = await merged.embedPng(image.bytes);
      const page = merged.addPage([image.width, image.height]);
      page.drawImage(embedded, { x: 0, y: 0, width: image.width, height: image.height });
      continue;
    }

    const source = await loadPdfCompatibleSource(file);
    const sourcePageCount = source.getPageCount();
    if (sourcePageCount > PDF_WEB_LIMITS.maxPagesPerMergeSource) {
      throw new Error(
        `${file.name} 페이지 수가 파일별 웹 PDF 병합 한도(${PDF_WEB_LIMITS.maxPagesPerMergeSource}페이지)를 초과합니다.`,
      );
    }
    if (merged.getPageCount() + sourcePageCount > PDF_WEB_LIMITS.maxMergedPages) {
      throw new Error(`병합 결과가 웹 PDF 병합 한도(${PDF_WEB_LIMITS.maxMergedPages}페이지)를 초과합니다.`);
    }
    const pages = await merged.copyPages(source, source.getPageIndices());
    pages.forEach(page => merged.addPage(page));
  }

  const blob = new Blob([await merged.save()], { type: 'application/pdf' });
  const fileName = `${input.outputName?.trim() || '병합_문서'}.pdf`;
  const artifact = createPdfBlobArtifact<PdfMergeMetadata>(fileName, blob, {
    operation: 'pdf.merge',
    pageCount: merged.getPageCount(),
    sourceCount: input.files.length,
    sourceFiles: input.files.map(file => file.name),
  });

  return { artifact };
}
