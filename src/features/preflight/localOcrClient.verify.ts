import assert from 'node:assert/strict';
import { extractPdfTextWithLocalOcr } from './localOcrClient';
import type { PdfJsModule } from './pdfTextExtraction';

function emptyPdfJs(pageCount = 2): PdfJsModule {
  return {
    GlobalWorkerOptions: { workerSrc: '' },
    getDocument: () => ({
      promise: Promise.resolve({
        numPages: pageCount,
        getPage: async () => ({ getTextContent: async () => ({ items: [] }) }),
      }),
    }),
  };
}

const requestedPages: number[] = [];
const successful = await extractPdfTextWithLocalOcr(new Blob(['%PDF-1.7']), {
  pdfjs: emptyPdfJs(),
  baseUrl: 'http://127.0.0.1:8080',
  fetch: async (_input, init) => {
    assert.ok(init?.body instanceof FormData);
    requestedPages.push(...JSON.parse(String(init.body.get('pages'))) as number[]);
    return new Response(JSON.stringify({
      success: true,
      engine: 'tesseract-local',
      languages: ['kor', 'eng', 'chi_sim'],
      pages: [
        {
          page: 1,
          text: 'MEAS 645 x 35 x 455 mm',
          confidence: 92,
          dpi: 300,
          lines: [{
            id: 'ocr_p1_l1',
            text: 'MEAS 645 x 35 x 455 mm',
            confidence: 92,
            dpi: 300,
            bbox: { x: 0.1, y: 0.2, width: 0.3, height: 0.04 },
          }],
        },
        { page: 2, text: '', confidence: 0, dpi: 240, lines: [] },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  },
});

assert.deepEqual(requestedPages, [1, 2]);
assert.equal(successful.ocr?.status, 'completed');
assert.deepEqual(successful.ocr?.pages, [1]);
assert.match(successful.pages[0].text, /645 x 35 x 455/);
assert.equal(successful.pages[0].evidence.kind, 'ocr-text');
assert.equal(successful.pages[0].evidence.regions?.[0].confidence, 0.92);
assert.equal(successful.ocr?.warnings.length, 1);

const rejectedRemote = await extractPdfTextWithLocalOcr(new Blob(['%PDF-1.7']), {
  pdfjs: emptyPdfJs(1),
  baseUrl: 'https://example.com',
  fetch: async () => { throw new Error('remote fetch must not run'); },
});
assert.equal(rejectedRemote.ocr?.status, 'failed');
assert.match(rejectedRemote.ocr?.warnings[0] ?? '', /localhost/);

console.log('localOcrClient verification passed');
