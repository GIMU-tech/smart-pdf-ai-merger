import {
  FileCheck2,
  FileImage,
  FileOutput,
  Files,
  Film,
  Images,
  Printer,
  Search,
  type LucideIcon,
} from 'lucide-react';

export type AppTab =
  | 'home'
  | 'merge'
  | 'split'
  | 'outline'
  | 'compare'
  | 'preflight'
  | 'illustrator'
  | 'images'
  | 'gif';

export type ToolGroupId = 'document' | 'review' | 'media';
export type ImageSubToolMode = 'resize' | 'stitch' | 'split' | 'html';

export type ToolCatalogItem = {
  id: string;
  capabilityId?: string;
  tab: Exclude<AppTab, 'home'>;
  label: string;
  title: string;
  description: string;
  group: ToolGroupId;
  order: number;
  icon: LucideIcon;
  beta?: boolean;
  quickStart?: boolean;
};

export type ImageSubTool = {
  mode: ImageSubToolMode;
  capabilityId: 'image.resize' | 'image.stitch' | 'image.split' | 'html.collect';
  label: string;
  description: string;
  order: number;
};

export const TOOL_GROUPS: ReadonlyArray<{ id: ToolGroupId; label: string; order: number }> = [
  { id: 'document', label: '문서', order: 10 },
  { id: 'review', label: '검수', order: 20 },
  { id: 'media', label: '미디어', order: 30 },
];

export const TOOL_CATALOG: readonly ToolCatalogItem[] = [
  { id: 'merge', capabilityId: 'pdf.merge', tab: 'merge', label: 'PDF 병합', title: 'PDF 병합', description: '여러 파일을 하나의 PDF로 합칩니다.', group: 'document', order: 10, icon: Files, quickStart: true },
  { id: 'split', capabilityId: 'pdf.split', tab: 'split', label: 'PDF 분리', title: 'PDF 분리', description: 'PDF를 페이지별 파일로 나눕니다.', group: 'document', order: 20, icon: FileOutput },
  { id: 'outline', capabilityId: 'pdf.outline', tab: 'outline', label: '인쇄용 변환', title: '인쇄용 변환', description: '출력 전달용 파일을 생성합니다.', group: 'document', order: 30, icon: Printer },
  { id: 'compare', capabilityId: 'pdf.compare', tab: 'compare', label: 'PDF 비교', title: 'PDF 비교', description: '수정 전후 변경점을 확인합니다.', group: 'review', order: 10, icon: Search, quickStart: true },
  { id: 'preflight', capabilityId: 'print.preflight.review', tab: 'preflight', label: '사전검수', title: '인쇄물 제작 검수', description: '필수 정보와 제작 기준을 검사합니다.', group: 'review', order: 20, icon: FileCheck2 },
  { id: 'illustrator', capabilityId: 'file.inspect', tab: 'illustrator', label: '파일 뷰어', title: '파일 뷰어', description: 'AI, PDF, PSD 등 디자인 파일을 확인합니다.', group: 'review', order: 30, icon: FileImage },
  { id: 'images', tab: 'images', label: '이미지 툴킷', title: '이미지 툴킷', description: '리사이즈, 이어붙이기, 분할, HTML 수집을 처리합니다.', group: 'media', order: 10, icon: Images, quickStart: true },
  { id: 'gif', capabilityId: 'gif.create', tab: 'gif', label: 'GIF 생성', title: 'GIF 생성', description: '이미지와 영상을 GIF 작업으로 연결합니다.', group: 'media', order: 20, icon: Film, beta: true },
] as const;

export const IMAGE_SUB_TOOLS: readonly ImageSubTool[] = [
  { mode: 'resize', capabilityId: 'image.resize', label: '크기 변경', description: '지정 폭으로 일괄 변환합니다.', order: 10 },
  { mode: 'stitch', capabilityId: 'image.stitch', label: '이어붙이기', description: '이미지를 세로 또는 가로로 연결합니다.', order: 20 },
  { mode: 'split', capabilityId: 'image.split', label: '분할', description: '긴 이미지를 원하는 기준으로 나눕니다.', order: 30 },
  { mode: 'html', capabilityId: 'html.collect', label: 'HTML 수집', description: 'HTML에서 이미지 리소스를 수집합니다.', order: 40 },
] as const;

export function toolsForGroup(group: ToolGroupId) {
  return TOOL_CATALOG.filter(tool => tool.group === group).sort((a, b) => a.order - b.order);
}

export function quickStartTools() {
  return TOOL_CATALOG.filter(tool => tool.quickStart).sort((a, b) => a.order - b.order).slice(0, 4);
}

export function toolForTab(tab: AppTab) {
  return tab === 'home' ? undefined : TOOL_CATALOG.find(tool => tool.tab === tab);
}
