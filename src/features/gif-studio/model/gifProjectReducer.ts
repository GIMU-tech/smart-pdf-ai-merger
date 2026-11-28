import type { GifImageSource, GifSelection, GifStudioProjectFileV2, GifStudioState } from './types';

export const initialGifStudioState: GifStudioState = {
  status: 'idle',
  source: null,
  selection: null,
  project: null,
  error: null,
};

export type GifStudioAction =
  | { type: 'import-started' }
  | { type: 'import-succeeded'; source: GifImageSource }
  | { type: 'import-failed'; message: string }
  | { type: 'project-loaded'; project: GifStudioProjectFileV2 }
  | { type: 'project-cleared' }
  | { type: 'selection-changed'; selection: GifSelection | null }
  | { type: 'reset' };

export function gifProjectReducer(state: GifStudioState, action: GifStudioAction): GifStudioState {
  switch (action.type) {
    case 'import-started':
      return { ...state, status: 'importing', source: null, selection: null, project: null, error: null };
    case 'import-succeeded':
      return { status: 'ready', source: action.source, selection: null, project: null, error: null };
    case 'import-failed':
      return { ...state, status: state.source ? 'ready' : 'idle', error: action.message };
    case 'project-loaded':
      return { ...state, project: action.project, selection: action.project.snapshot.selection, error: null };
    case 'project-cleared':
      return { ...state, project: null };
    case 'selection-changed':
      return { ...state, selection: action.selection };
    case 'reset':
      return initialGifStudioState;
    default:
      return state;
  }
}
