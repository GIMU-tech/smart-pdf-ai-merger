import { commitEditHistory, createEditHistory, undoEditHistory } from './editHistory';
import { clampClipTiming, createLayerAnimationClip, duplicateAnimationClip, sceneHasDrawableRuntimeNode, selectGifFrameRenderMode, updateNodeSelection } from './motionEditor';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const order = ['a', 'b', 'c', 'd'];
const single = updateNodeSelection(order, [], 'b', null, { toggle: false, range: false });
assert(single.selectedNodeIds.join() === 'b', '단일 선택이 대상 하나만 선택해야 합니다.');
const toggled = updateNodeSelection(order, single.selectedNodeIds, 'd', single.anchorNodeId, { toggle: true, range: false });
assert(toggled.selectedNodeIds.join() === 'b,d', 'Ctrl/Cmd 토글 선택이 기존 선택을 보존해야 합니다.');
const range = updateNodeSelection(order, [], 'd', 'b', { toggle: false, range: true });
assert(range.selectedNodeIds.join() === 'b,c,d', 'Shift 범위 선택이 앵커와 대상을 포함해야 합니다.');

const timing = clampClipTiming(950, 400, 1000);
assert(timing.startMs === 600 && timing.durationMs === 400, '클립이 프로젝트 끝을 벗어나지 않아야 합니다.');
const clip = createLayerAnimationClip('slide-in', ['a', 'a', 'b'], 900, 700, 1200, 'clip:one');
assert(clip.targetNodeIds.join() === 'a,b' && clip.startMs === 500, '효과 추가 시 target 중복과 timing을 정규화해야 합니다.');
const copy = duplicateAnimationClip(clip, 1200, 'clip:copy');
assert(copy.id !== clip.id && copy.params !== clip.params, '클립 복제는 새 id와 params 복사본을 가져야 합니다.');

let history = createEditHistory({ selected: ['a'], clips: [clip] });
history = commitEditHistory(history, { selected: ['a', 'b'], clips: [clip, copy] });
history = undoEditHistory(history);
assert(history.present.selected.join() === 'a' && history.present.clips.length === 1, 'selection과 clip 변경을 한 history 상태로 복원해야 합니다.');

assert(
  selectGifFrameRenderMode({ layerMode: true, sceneReady: true, regionReady: false }) === 'scene',
  '레이어 모드 export는 영역 선택 없이 scene 경로를 선택해야 합니다.',
);
assert(
  selectGifFrameRenderMode({ layerMode: false, sceneReady: true, regionReady: false }) === null,
  '간편 영역 모드는 유효한 영역 선택 없이는 export할 수 없어야 합니다.',
);
assert(sceneHasDrawableRuntimeNode({
  assets: [{ id: 'asset:a', source: { kind: 'runtime', format: 'html', role: 'element', bounds: { x: 0, y: 0, width: 10, height: 10 }, label: 'a', fallback: false } }],
  nodes: [{ id: 'a', parentId: null, assetId: 'asset:a', zIndex: 0, visible: true, transform: { x: 0, y: 0, anchorX: 0, anchorY: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, opacity: 1 } }],
}, assetId => assetId === 'asset:a'), 'composite fallback 존재 여부와 무관하게 실제 runtime node 자산을 감지해야 합니다.');

console.log('GIF motion multi-selection, clip timing, duplication, and history verified');
