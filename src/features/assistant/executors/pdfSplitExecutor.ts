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

export const DEFAULT_SPLIT_NAME_RULE = '{name}_page_{page0}';

export type PdfSplitInput = {
  file: PdfSourceFile;
  outputName?: string;
  nameRule?: string;
};

export type PdfSplitMetadata = {
  operation: 'pdf.split';
  pageNumber: number;
  totalPages: number;
  sourceFile: string;
};

export type PdfSplitResult = {
  artifacts: PdfBlobArtifact<PdfSplitMetadata>[];
  pageCount: number;
  baseName: string;
};

export function baseNameOfFile(name: string) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export function safeOutputBaseName(name: string, fallback: string) {
  const trimmed = name.trim();
  return (trimmed || fallback).replace(/[\\/:*?"<>|]/g, '_');
}

function padPageNumber(pageNumber: number, totalPages: number) {
  return String(pageNumber).padStart(Math.max(2, String(totalPages).length), '0');
}

export function formatSplitRuleName(rule: string, baseName: string, pageNumber: number, totalPages: number) {
  const safeBaseName = safeOutputBaseName(baseName, '분리_문서');
  const page = String(pageNumber);
  const page0 = padPageNumber(pageNumber, totalPages);
  const total = String(totalPages);
  const rendered = (rule.trim() || DEFAULT_SPLIT_NAME_RULE)
    .replace(/\{name\}/g, safeBaseName)
    .replace(/\{page0\}/g, page0)
    .replace(/\{page\}/g, page)
    .replace(/\{total\}/g, total);

  return safeOutputBaseName(rendered, `${safeBaseName}_page_${page0}`);
}

export async function executePdfSplit(input: PdfSplitInput): Promise<PdfSplitResult> {
  assertPdfWebFileSize(input.file);
  const extension = extensionOfPdfSource(input.file);
  if (extension !== 'pdf' && extension !== 'ai') {
    throw new Error(`${input.file.name} 형식은 PDF 분리에서 지원하지 않습니다.`);
  }
  if (!await hasPdfSignature(input.file)) {
    throw new Error(extension === 'ai'
      ? `${input.file.name}은(는) PDF 호환 AI 파일이 아닙니다.`
      : `${input.file.name}은(는) 유효한 PDF 파일이 아닙니다.`);
  }
  let source: PDFDocument;
  try {
    source = await PDFDocument.load(await input.file.arrayBuffer(), { ignoreEncryption: true });
  } catch (error) {
    throw new Error(`${input.file.name} PDF 내용을 읽을 수 없습니다. 파일이 손상되었거나 지원하지 않는 PDF 구조입니다.`, {
      cause: error,
    });
  }
  const pageCount = source.getPageCount();
  if (pageCount < 1) throw new Error('PDF 페이지를 찾을 수 없습니다.');
  if (pageCount > PDF_WEB_LIMITS.maxSplitPages) {
    throw new Error(`PDF 분리는 웹 작업에서 ${PDF_WEB_LIMITS.maxSplitPages}페이지까지 지원합니다.`);
  }

  const baseName = safeOutputBaseName(input.outputName || baseNameOfFile(input.file.name), '분리_문서');
  const nameRule = input.nameRule ?? DEFAULT_SPLIT_NAME_RULE;
  const artifacts: PdfBlobArtifact<PdfSplitMetadata>[] = [];

  for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
    const singlePageDocument = await PDFDocument.create();
    const [page] = await singlePageDocument.copyPages(source, [pageIndex]);
    singlePageDocument.addPage(page);
    const pageNumber = pageIndex + 1;
    const editableName = formatSplitRuleName(nameRule, baseName, pageNumber, pageCount);
    const blob = new Blob(
      [await singlePageDocument.save({ useObjectStreams: true })],
      { type: 'application/pdf' },
    );
    artifacts.push(createPdfBlobArtifact(`${editableName}.pdf`, blob, {
      operation: 'pdf.split',
      pageNumber,
      totalPages: pageCount,
      sourceFile: input.file.name,
    }));
  }

  return { artifacts, pageCount, baseName };
}
