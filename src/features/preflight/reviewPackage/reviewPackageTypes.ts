import type { ExtractedPdfText } from '../preflightTypes';

export type ReviewPackagePreset = 'maximum-compression' | 'small-text' | 'structure-preserving';

export type ReviewPackageManifest = {
  schemaVersion: 1;
  packageId: string;
  originalFileName: string;
  originalSha256: string;
  packageSha256: string;
  pageCount: number;
  originalBytes: number;
  packagedPdfBytes: number;
  textEvidenceBytes: number;
  combinedBytes: number;
  renderDpi: number;
  jpegQuality: number;
  preset: ReviewPackagePreset;
  promptVersion: number;
  resultSchemaVersion: number;
  createdAt: string;
};

export type ReviewPackagePageImage = {
  page: number;
  name: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  blob: Blob;
};

export type PreflightReviewPackage = {
  manifest: ReviewPackageManifest;
  reviewPdf: Blob;
  textEvidence: Blob;
  extractedText: ExtractedPdfText;
  pageImages: ReviewPackagePageImage[];
};

export type ReviewPackageProgress = {
  phase: 'analyze' | 'render' | 'compress' | 'verify';
  message: string;
  completed: number;
  total: number;
};

