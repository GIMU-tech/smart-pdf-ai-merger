import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { PDF_WEB_LIMITS, type PdfSourceFile } from './pdfExecutorTypes';
import { executePdfMerge } from './pdfMergeExecutor';
import { executePdfSplit } from './pdfSplitExecutor';

async function makePdfFile(name: string, pageCount: number) {
  const document = await PDFDocument.create();
  for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
    document.addPage([400 + pageIndex, 600]);
  }
  return new File([await document.save()], name, { type: 'application/pdf' });
}

const first = await makePdfFile('first.pdf', 2);
const second = await makePdfFile('second.ai', 1);
const merged = await executePdfMerge({ files: [first, second], outputName: '결과' });
assert.equal(merged.artifact.fileName, '결과.pdf');
assert.equal(merged.artifact.mimeType, 'application/pdf');
assert.equal(merged.artifact.size, merged.artifact.blob.size);
assert.deepEqual(merged.artifact.metadata.sourceFiles, ['first.pdf', 'second.ai']);
assert.equal(merged.artifact.metadata.pageCount, 3);
assert.equal(
  (await PDFDocument.load(await merged.artifact.blob.arrayBuffer())).getPageCount(),
  3,
  'merged artifact must preserve all source pages',
);

await assert.rejects(
  executePdfMerge({ files: [first] }),
  /파일을 2개 이상 추가해주세요/,
);

await assert.rejects(
  executePdfMerge({
    files: [first, new File(['Adobe Illustrator data'], 'vector.ai', { type: 'application/postscript' })],
  }),
  /PDF 호환 AI 파일이 아닙니다.*PDF 호환 파일 만들기/,
);

await assert.rejects(
  executePdfMerge({
    files: [first, new File(['%PDF-broken'], 'broken.pdf', { type: 'application/pdf' })],
  }),
  /broken\.pdf PDF 내용을 읽을 수 없습니다/,
);

const oversized = {
  name: 'oversized.pdf',
  size: PDF_WEB_LIMITS.maxFileBytes + 1,
} as unknown as PdfSourceFile;
await assert.rejects(
  executePdfMerge({ files: [first, oversized] }),
  /웹 PDF 작업 한도\(100MB\)/,
);

const tooManyPages = await makePdfFile(
  'too-many-pages.pdf',
  PDF_WEB_LIMITS.maxPagesPerMergeSource + 1,
);
await assert.rejects(
  executePdfMerge({ files: [first, tooManyPages] }),
  new RegExp(`파일별 웹 PDF 병합 한도\\(${PDF_WEB_LIMITS.maxPagesPerMergeSource}페이지\\)`),
);

const split = await executePdfSplit({
  file: new File([merged.artifact.blob], 'merged.pdf', { type: 'application/pdf' }),
  outputName: '납품/문서',
  nameRule: '{name}_{page0}_of_{total}',
});
assert.equal(split.pageCount, 3);
assert.equal(split.baseName, '납품_문서');
assert.deepEqual(
  split.artifacts.map(artifact => artifact.fileName),
  ['납품_문서_01_of_3.pdf', '납품_문서_02_of_3.pdf', '납품_문서_03_of_3.pdf'],
);
for (const [index, artifact] of split.artifacts.entries()) {
  assert.equal(artifact.metadata.operation, 'pdf.split');
  assert.equal(artifact.metadata.pageNumber, index + 1);
  assert.equal(artifact.metadata.totalPages, 3);
  assert.equal((await PDFDocument.load(await artifact.blob.arrayBuffer())).getPageCount(), 1);
}

await assert.rejects(
  executePdfSplit({ file: tooManyPages }),
  new RegExp(`PDF 분리는 웹 작업에서 ${PDF_WEB_LIMITS.maxSplitPages}페이지까지`),
);
await assert.rejects(
  executePdfSplit({ file: new File(['%PDF-broken'], 'broken.pdf', { type: 'application/pdf' }) }),
  /broken\.pdf PDF 내용을 읽을 수 없습니다/,
);
await assert.rejects(
  executePdfSplit({ file: oversized }),
  /웹 PDF 작업 한도\(100MB\)/,
);

for (const moduleName of ['pdfMergeExecutor.ts', 'pdfSplitExecutor.ts']) {
  const source = readFileSync(new URL(moduleName, import.meta.url), 'utf8');
  assert.doesNotMatch(source, /showSaveFilePicker|createElement\(['"]a['"]\)|\.click\(/, `${moduleName} must not download artifacts`);
}

console.log('pdfExecutors.verify: merge, split, AI signature, web limits, parse errors, and no-download contract ok');
