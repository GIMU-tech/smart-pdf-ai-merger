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
    const runs = [...xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/gi)]
      .map(match => xmlText(match[1]).trim())
      .filter(Boolean);
    const slideNumber = Number(slide.name.match(/slide(\d+)\.xml/i)?.[1] ?? sections.length + 1);
    sections.push({ sourceName: file.name, location: `${slideNumber}슬라이드`, text: runs.join('\n').slice(0, MAX_SECTION_TEXT) });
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

