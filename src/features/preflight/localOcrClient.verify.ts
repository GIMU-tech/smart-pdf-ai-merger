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

function textPdfJs(text: string): PdfJsModule {
  return {
    GlobalWorkerOptions: { workerSrc: '' },
    getDocument: () => ({
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          getViewport: () => ({ width: 1000, height: 700 }),
          getTextContent: async () => ({
            items: [{ str: text, transform: [12, 0, 0, 12, 100, 500], width: 260, height: 12, hasEOL: true }],
          }),
        }),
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
    assert.equal(String(init.body.get('mode')), 'default');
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

let selectivePages: number[] = [];
const selective = await extractPdfTextWithLocalOcr(new Blob(['%PDF-1.7']), {
  pdfjs: emptyPdfJs(2),
  baseUrl: 'http://127.0.0.1:8080',
  mode: 'print-comparison',
  pages: [2],
  fetch: async (_input, init) => {
    selectivePages = JSON.parse(String((init?.body as FormData).get('pages'))) as number[];
    return new Response(JSON.stringify({
      success: true,
      engine: 'tesseract-local',
      languages: ['kor', 'eng'],
      pages: [{
        page: 2,
        text: 'ONLY PAGE TWO',
        confidence: 91,
        dpi: 300,
        lines: [{ id: 'ocr_p2_l1', text: 'ONLY PAGE TWO', confidence: 91, dpi: 300, bbox: { x: 0.1, y: 0.1, width: 0.2, height: 0.03 } }],
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  },
});
assert.deepEqual(selectivePages, [2]);
assert.equal(selective.pages[0].text, '');
assert.match(selective.pages[1].text, /ONLY PAGE TWO/);
assert.deepEqual(selective.ocr?.pages, [2]);

let printModeRequested = false;
const printMode = await extractPdfTextWithLocalOcr(new Blob(['%PDF-1.7']), {
  pdfjs: textPdfJs('LE10210600(C004) 645x35x455MM'),
  baseUrl: 'http://127.0.0.1:8080',
  mode: 'print-comparison',
  fetch: async (_input, init) => {
    const form = init?.body as FormData;
    assert.equal(String(form.get('mode')), 'print-comparison');
    assert.deepEqual(JSON.parse(String(form.get('pages'))), [1]);
    printModeRequested = true;
    return new Response(JSON.stringify({
      success: true,
      engine: 'tesseract-local',
      languages: ['kor', 'eng'],
      pages: [{
        page: 1,
        text: 'LE10210612(C004)',
        confidence: 48,
        dpi: 450,
        lines: [{
          id: 'ocr_low_conf_print',
          text: 'LE10210612(C004)',
          confidence: 48,
          dpi: 450,
          bbox: { x: 0.12, y: 0.18, width: 0.16, height: 0.03 },
        }],
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  },
});
assert.equal(printModeRequested, true);
assert.equal(printMode.ocr?.status, 'completed');
assert.ok(printMode.pages[0].evidence.regions?.some(region => region.id === 'ocr_low_conf_print'));
assert.ok(printMode.pages[0].evidence.regions?.some(region => region.source === 'native-text'));
assert.equal(printMode.pages[0].evidence.regions?.find(region => region.id === 'ocr_low_conf_print')?.confidence, 0.48);

let tailscaleRequestUrl = '';
const tailscaleDirect = await extractPdfTextWithLocalOcr(new Blob(['%PDF-1.7']), {
  pdfjs: emptyPdfJs(1),
  baseUrl: 'http://koohawn.tail8458b1.ts.net:8080',
  fetch: async input => {
    tailscaleRequestUrl = String(input);
    return new Response(JSON.stringify({
      success: true,
      engine: 'tesseract-local',
      languages: ['kor', 'eng'],
      pages: [{ page: 1, text: '', confidence: 0, dpi: 450, lines: [] }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  },
});
assert.equal(tailscaleRequestUrl, 'http://koohawn.tail8458b1.ts.net:8080/preflight-ocr');
assert.equal(tailscaleDirect.ocr?.status, 'completed');

const rejectedRemote = await extractPdfTextWithLocalOcr(new Blob(['%PDF-1.7']), {
  pdfjs: emptyPdfJs(1),
  baseUrl: 'https://example.com',
  fetch: async () => { throw new Error('remote fetch must not run'); },
});
assert.equal(rejectedRemote.ocr?.status, 'failed');
assert.match(rejectedRemote.ocr?.warnings[0] ?? '', /localhost|Tailscale/);

for (const baseUrl of [
  'http://100.100.50.25:3000',
  'http://koohawn.tail8458b1.ts.net:3000',
  'http://[fd7a:115c:a1e0::1234]:3000',
]) {
  let requestedUrl = '';
  const tailscaleResult = await extractPdfTextWithLocalOcr(new Blob(['%PDF-1.7']), {
    pdfjs: emptyPdfJs(1),
    baseUrl,
    fetch: async input => {
      requestedUrl = String(input);
      return new Response(JSON.stringify({
        success: true,
        engine: 'tesseract-local',
        languages: ['kor', 'eng'],
        pages: [{ page: 1, text: 'TAILSCALE OCR', confidence: 95, dpi: 300, lines: [] }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  assert.equal(tailscaleResult.ocr?.status, 'completed');
  assert.equal(requestedUrl, `${baseUrl}/preflight-ocr`);
}

console.log('localOcrClient verification passed');
