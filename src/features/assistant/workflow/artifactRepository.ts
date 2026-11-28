import type {
  ArtifactRepository,
  WorkflowArtifact,
} from '../core/capabilityTypes';

export class InMemoryArtifactRepository implements ArtifactRepository {
  private readonly artifacts = new Map<string, WorkflowArtifact>();

  constructor(initialArtifacts: readonly WorkflowArtifact[] = []) {
    this.addAll(initialArtifacts);
  }

  get(artifactId: string): WorkflowArtifact | undefined {
    return this.artifacts.get(artifactId);
  }

  add(artifact: WorkflowArtifact): void {
    if (this.artifacts.has(artifact.id)) {
      throw new Error(`이미 등록된 artifact입니다: ${artifact.id}`);
    }
    this.artifacts.set(artifact.id, artifact);
  }

  addAll(artifacts: readonly WorkflowArtifact[]): void {
    for (const artifact of artifacts) this.add(artifact);
  }

  list(): readonly WorkflowArtifact[] {
    return [...this.artifacts.values()];
  }

  remove(artifactId: string): boolean {
    const artifact = this.artifacts.get(artifactId);
    if (!artifact) return false;
    this.revokeObjectUrl(artifact);
    return this.artifacts.delete(artifactId);
  }

  clear(): void {
    for (const artifact of this.artifacts.values()) this.revokeObjectUrl(artifact);
    this.artifacts.clear();
  }

  private revokeObjectUrl(artifact: WorkflowArtifact): void {
    if (artifact.objectUrl && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(artifact.objectUrl);
    }
  }
}
