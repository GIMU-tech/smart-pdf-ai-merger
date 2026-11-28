import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
} from 'react';

export const CANVAS_MIN_ZOOM = 40;
export const CANVAS_MAX_ZOOM = 400;
export const CANVAS_ZOOM_STEP = 25;

export function clampCanvasZoom(value: number) {
  return Math.max(CANVAS_MIN_ZOOM, Math.min(CANVAS_MAX_ZOOM, value));
}

type PanState = {
  pointerId: number;
  viewport: HTMLDivElement;
  x: number;
  y: number;
  scrollLeft: number;
  scrollTop: number;
};

export function useCanvasPanZoom({
  zoom,
  setZoom,
  enabled = true,
}: {
  zoom: number;
  setZoom: Dispatch<SetStateAction<number>>;
  enabled?: boolean;
}) {
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null);
  const rootRef = useCallback((node: HTMLDivElement | null) => setRootElement(node), []);
  const zoomRef = useRef(zoom);
  const panRef = useRef<PanState | null>(null);
  const [dragging, setDragging] = useState(false);
  const [modifierActive, setModifierActive] = useState(false);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  const firstViewport = useCallback(() => {
    const viewports: HTMLDivElement[] = rootElement
      ? Array.from(rootElement.querySelectorAll('[data-canvas-viewport]')) as HTMLDivElement[]
      : [];
    return viewports.find(viewport => viewport.clientWidth > 0 && viewport.clientHeight > 0);
  }, [rootElement]);

  const applyZoom = useCallback((requestedZoom: number, viewport = firstViewport(), clientX?: number, clientY?: number) => {
    const nextZoom = clampCanvasZoom(requestedZoom);
    const previousZoom = zoomRef.current;
    if (!enabled || nextZoom === previousZoom) return;

    const rect = viewport?.getBoundingClientRect();
    const anchorClientX = clientX ?? (rect ? rect.left + rect.width / 2 : 0);
    const anchorClientY = clientY ?? (rect ? rect.top + rect.height / 2 : 0);
    const anchorX = viewport && rect ? anchorClientX - rect.left + viewport.scrollLeft : 0;
    const anchorY = viewport && rect ? anchorClientY - rect.top + viewport.scrollTop : 0;
    const ratio = nextZoom / previousZoom;

    zoomRef.current = nextZoom;
    setZoom(nextZoom);
    if (viewport && rect) {
      requestAnimationFrame(() => {
        viewport.scrollLeft = anchorX * ratio - (anchorClientX - rect.left);
        viewport.scrollTop = anchorY * ratio - (anchorClientY - rect.top);
      });
    }
  }, [enabled, firstViewport, setZoom]);

  useEffect(() => {
    const root = rootElement;
    if (!root || !enabled) return;
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      const target = event.target instanceof Element
        ? event.target.closest<HTMLDivElement>('[data-canvas-viewport]')
        : null;
      if (!target || !root.contains(target)) return;
      event.preventDefault();
      applyZoom(
        zoomRef.current + (event.deltaY < 0 ? CANVAS_ZOOM_STEP : -CANVAS_ZOOM_STEP),
        target,
        event.clientX,
        event.clientY,
      );
    };
    root.addEventListener('wheel', handleWheel, { passive: false });
    return () => root.removeEventListener('wheel', handleWheel);
  }, [applyZoom, enabled, rootElement]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Control' || event.key === 'Meta') setModifierActive(true);
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Control' || event.key === 'Meta') setModifierActive(false);
    };
    const handleBlur = () => setModifierActive(false);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!enabled || event.button !== 0 || zoomRef.current <= 100) return;
    if ((event.target as HTMLElement).closest('button,input,textarea,select,a,[data-canvas-no-pan]')) return;
    const viewport = event.currentTarget;
    panRef.current = {
      pointerId: event.pointerId,
      viewport,
      x: event.clientX,
      y: event.clientY,
      scrollLeft: viewport.scrollLeft,
      scrollTop: viewport.scrollTop,
    };
    viewport.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    pan.viewport.scrollLeft = pan.scrollLeft - (event.clientX - pan.x);
    pan.viewport.scrollTop = pan.scrollTop - (event.clientY - pan.y);
  };

  const stopDragging = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    if (pan.viewport.hasPointerCapture(event.pointerId)) pan.viewport.releasePointerCapture(event.pointerId);
    panRef.current = null;
    setDragging(false);
  };

  return {
    rootRef,
    dragging,
    modifierActive,
    applyZoom,
    zoomIn: () => applyZoom(zoomRef.current + CANVAS_ZOOM_STEP),
    zoomOut: () => applyZoom(zoomRef.current - CANVAS_ZOOM_STEP),
    resetZoom: () => applyZoom(100),
    viewportProps: {
      'data-canvas-viewport': '',
      onPointerDown,
      onPointerMove,
      onPointerUp: stopDragging,
      onPointerCancel: stopDragging,
    },
  };
}
