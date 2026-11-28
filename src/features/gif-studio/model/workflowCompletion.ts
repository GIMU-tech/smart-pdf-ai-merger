export type GifWorkflowCompletionArtifact = {
  name: string;
  blob: Blob;
  mimeType: 'image/gif';
};

export type GifWorkflowCompletion = {
  workflowId: string;
  stepId: string;
  completionSignal: string;
  mode: 'design' | 'video';
  artifacts: GifWorkflowCompletionArtifact[];
};

export type GifWorkflowCompleteHandler = (completion: GifWorkflowCompletion) => void;
