import JSZip from 'jszip';
import { extractPdfNativeText, type PdfJsModule } from './pdfTextExtraction';

export type LocalReferenceSection = {
  sourceName: string;
  location: string;
  text: string;
};

export type LocalReferenceExtraction = {
  sections: LocalReferenceSection[];
  warnings: string[];
};

const MAX_REFERENCE_FILES = 10;
const MAX_TOTAL_BYTES = 40 * 1024 * 1024;
const MAX_SECTION_TEXT = 200_000;

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('기준 자료 추출이 취소되었습니다.', 'AbortError');
}

function xmlText(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function pptxInlineText(xml: string): string {
  return [...xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br(?:\s[^>]*)?\s*\/?>|<a:tab(?:\s[^>]*)?\s*\/?>/gi)]
    .map(match => {
      if (match[1] !== undefined) return xmlText(match[1]);
      return /^<a:tab/i.test(match[0]) ? '\t' : '\n';
    })
    .join('');
}

function pptxParagraphLines(xml: string): string[] {
  return [...xml.matchAll(/<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/gi)]
    .flatMap(match => pptxInlineText(match[1])
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean));
}

function pptxTableLines(xml: string): string[] {
  const lines: string[] = [];
  for (const tableMatch of xml.matchAll(/<a:tbl(?:\s[^>]*)?>([\s\S]*?)<\/a:tbl>/gi)) {
    for (const rowMatch of tableMatch[1].matchAll(/<a:tr(?:\s[^>]*)?>([\s\S]*?)<\/a:tr>/gi)) {
      const cells = [...rowMatch[1].matchAll(/<a:tc(?:\s[^>]*)?>([\s\S]*?)<\/a:tc>/gi)]
        .map(cellMatch => pptxParagraphLines(cellMatch[1]).join(' ').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      if (cells.length === 1) lines.push(cells[0]);
      if (cells.length >= 2) lines.push(`${cells[0]}\t${cells.slice(1).join(' | ')}`);
    }
  }
  return lines;
}

function pptxSlideText(xml: string): string {
  const tableLines = pptxTableLines(xml);
  const withoutTables = xml.replace(/<a:tbl(?:\s[^>]*)?>[\s\S]*?<\/a:tbl>/gi, '');
  const paragraphLines = pptxParagraphLines(withoutTables);
  const lines = [...paragraphLines, ...tableLines].filter(Boolean);

  if (lines.length) return lines.join('\n');

  // Minimal/synthetic PPTX can omit paragraph wrappers. Preserve the previous
  // fallback so those files still yield usable text instead of becoming empty.
  return [...xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/gi)]
    .map(match => xmlText(match[1]).trim())
    .filter(Boolean)
    .join('\n');
}

async function extractPptx(file: File, signal?: AbortSignal): Promise<LocalReferenceSection[]> {
  throwIfAborted(signal);
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const slides = Object.values(zip.files)
    .filter(entry => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.name))
    .sort((left, right) => {
      const leftNumber = Number(left.name.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
      const rightNumber = Number(right.name.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
      return leftNumber - rightNumber;
    });
  const sections: LocalReferenceSection[] = [];
  for (const slide of slides) {
    throwIfAborted(signal);
    const xml = await slide.async('text');
    const slideNumber = Number(slide.name.match(/slide(\d+)\.xml/i)?.[1] ?? sections.length + 1);
    sections.push({
      sourceName: file.name,
      location: `${slideNumber}슬라이드`,
      text: pptxSlideText(xml).slice(0, MAX_SECTION_TEXT),
    });
  }
  return sections;
}

export async function extractLocalReferenceSources(options: {
  directText?: string;
  files?: readonly File[];
  pdfjs?: PdfJsModule;
  signal?: AbortSignal;
}): Promise<LocalReferenceExtraction> {
  const files = [...(options.files ?? [])];
  if (files.length > MAX_REFERENCE_FILES) throw new Error(`기준 자료는 최대 ${MAX_REFERENCE_FILES}개까지 첨부할 수 있습니다.`);
  if (files.reduce((total, file) => total + file.size, 0) > MAX_TOTAL_BYTES) {
    throw new Error('기준 자료 전체 크기는 40MB 이하여야 합니다.');
  }
  const sections: LocalReferenceSection[] = [];
  const warnings: string[] = [];
  const directText = options.directText?.trim();
  if (directText) sections.push({ sourceName: '직접 입력', location: '입력 내용', text: directText.slice(0, MAX_SECTION_TEXT) });

  for (const file of files) {
    throwIfAborted(options.signal);
    const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (['txt', 'md', 'csv'].includes(extension) || file.type.startsWith('text/')) {
      sections.push({ sourceName: file.name, location: '전체', text: (await file.text()).slice(0, MAX_SECTION_TEXT) });
      continue;
    }
    if (extension === 'pdf' || file.type === 'application/pdf') {
      const extracted = await extractPdfNativeText(file, { pdfjs: options.pdfjs, signal: options.signal });
      for (const page of extracted.pages) {
        sections.push({ sourceName: file.name, location: `${page.page}페이지`, text: page.text.slice(0, MAX_SECTION_TEXT) });
        if (!page.normalizedText) warnings.push(`${file.name} ${page.page}페이지에서 텍스트를 추출하지 못했습니다.`);
      }
      continue;
    }
    if (extension === 'pptx') {
      sections.push(...await extractPptx(file, options.signal));
      continue;
    }
    if (extension === 'ppt') {
      warnings.push(`${file.name}: 구형 PPT 형식은 로컬 추출을 지원하지 않습니다. PPTX로 저장해 다시 첨부해 주세요.`);
      continue;
    }
    warnings.push(`${file.name}: 지원하지 않는 기준 자료 형식이라 제외했습니다.`);
  }

  if (!sections.some(section => section.text.trim())) throw new Error('비교할 기준 정보를 입력하거나 TXT, PDF, PPTX 파일을 첨부해 주세요.');
  return { sections, warnings };
}

