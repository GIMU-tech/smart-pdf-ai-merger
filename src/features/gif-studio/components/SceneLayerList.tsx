import { EyeOff, Folder, ImageOff, Layers3 } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { updateNodeSelection } from '../model/motionEditor';
import type { SceneGraph } from '../model/types';

interface SceneLayerListProps {
  scene: SceneGraph;
  selectedNodeIds: readonly string[];
  onSelectionChange: (nodeIds: string[]) => void;
}

export function SceneLayerList({ scene, selectedNodeIds, onSelectionChange }: SceneLayerListProps) {
  const anchorNodeIdRef = useRef<string | null>(selectedNodeIds.at(-1) ?? null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const assetById = useMemo(() => new Map(scene.assets.map(asset => [asset.id, asset])), [scene.assets]);
  const depthById = useMemo(() => {
    const nodeById = new Map(scene.nodes.map(node => [node.id, node]));
    return new Map(scene.nodes.map(node => {
      let depth = 0;
      let parentId = node.parentId;
      const visited = new Set<string>();
      while (parentId && !visited.has(parentId)) {
        visited.add(parentId);
        depth += 1;
        parentId = nodeById.get(parentId)?.parentId ?? null;
      }
      return [node.id, depth] as const;
    }));
  }, [scene.nodes]);
  const orderedNodeIds = scene.nodes.map(node => node.id);

  return (
    <section className="mt-4" aria-labelledby="scene-layer-heading">
      <div className="flex items-end justify-between gap-2">
        <div>
          <h4 id="scene-layer-heading" className="text-xs font-extrabold text-primary">레이어 / 요소</h4>
          <p className="mt-0.5 text-[10px] font-semibold text-muted">Ctrl/Cmd로 토글 · Shift로 범위 선택</p>
        </div>
        <span className="text-[10px] font-bold text-muted">{selectedNodeIds.length}개 선택</span>
      </div>
      <ul className="mt-2 max-h-[42vh] space-y-1 overflow-y-auto rounded-control border border-border bg-panel p-1" aria-label="장면 레이어 목록">
        {scene.nodes.map((node, index) => {
          const asset = node.assetId ? assetById.get(node.assetId) : null;
          const runtime = asset?.source.kind === 'runtime' ? asset.source : null;
          const isGroup = node.assetId === null;
          const isMissing = node.assetId !== null && !asset;
          const label = runtime?.label || (isGroup ? `그룹 ${index + 1}` : `요소 ${index + 1}`);
          const selected = selectedNodeIds.includes(node.id);
          return (
            <li key={node.id}>
              <button
                ref={element => { buttonRefs.current[index] = element; }}
                type="button"
                aria-pressed={selected}
                aria-label={`${label}${isGroup ? ', 그룹' : ''}${!node.visible ? ', 숨김' : ''}${isMissing ? ', 자산 없음' : ''}`}
                onClick={event => {
                  const result = updateNodeSelection(orderedNodeIds, selectedNodeIds, node.id, anchorNodeIdRef.current, {
                    toggle: event.ctrlKey || event.metaKey,
                    range: event.shiftKey,
                  });
                  anchorNodeIdRef.current = result.anchorNodeId;
                  onSelectionChange(result.selectedNodeIds);
                }}
                onKeyDown={event => {
                  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
                  event.preventDefault();
                  const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? scene.nodes.length - 1 : Math.max(0, Math.min(scene.nodes.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
                  buttonRefs.current[nextIndex]?.focus();
                }}
                className={`flex w-full items-center gap-2 rounded-control border px-2 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 ${selected ? 'border-action bg-selected text-primary' : 'border-transparent text-secondary hover:bg-subtle'}`}
                style={{ paddingLeft: `${8 + Math.min(depthById.get(node.id) ?? 0, 6) * 14}px` }}
              >
                {isGroup ? <Folder className="size-3.5 shrink-0 text-muted" aria-hidden="true" /> : isMissing ? <ImageOff className="size-3.5 shrink-0 text-danger" aria-hidden="true" /> : <Layers3 className="size-3.5 shrink-0 text-gif" aria-hidden="true" />}
                <span className="min-w-0 flex-1 truncate font-bold">{label}</span>
                {!node.visible && <EyeOff className="size-3.5 shrink-0 text-muted" aria-hidden="true" />}
                <span className="shrink-0 text-[9px] font-extrabold text-muted">{isGroup ? '그룹' : isMissing ? '자산 없음' : runtime?.role === 'layer' ? '레이어' : '요소'}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
