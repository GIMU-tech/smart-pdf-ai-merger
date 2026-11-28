'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const sharp = require('sharp');
const { runComparisonDocumentReview } = require('../lib/aiReview/comparisonDocumentReviewService.cjs');
const {
  readComparisonDocumentBridgeJob,
  bridgePaths,
} = require('../lib/aiReview/bridge/comparisonDocumentBridgeJobStore.cjs');

async function artworkJpeg(watts, shiftX = 0) {
  const svg = `<svg width="1200" height="800" xmlns="http://www.w3.org/2000/svg">
    <rect width="1200" height="800" fill="white"/>
    <g transform="translate(${shiftX * 2},0)" font-family="Arial, sans-serif" fill="#111">
      <rect x="90" y="140" width="1000" height="520" fill="none" stroke="#111" stroke-width="4"/>
      <text x="170" y="270" font-size="48">MODEL PD-138KR</text>
      <text x="170" y="380" font-size="56" font-weight="700">OUTPUT ${watts}W</text>
      <text x="170" y="490" font-size="40">KC JU10155-25006</text>
      <text x="170" y="580" font-size="36">MADE IN CHINA</text>
    </g>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 72 }).toBuffer();
}

function bboxArea(finding) {
  const bbox = finding?.bboxAfter || finding?.bboxBefore;
  return bbox ? Number(bbox.width || 0) * Number(bbox.height || 0) : 0;
}

(async () => {
  // The real supplier revision was shifted +15px. The lightweight preprocessor
  // aligns that translation before AI review, so AFTER below is already aligned.
  const beforeJpeg = await artworkJpeg(70, 0);
  const afterAlignedJpeg = await artworkJpeg(65, 0);
  const alignment = {
    page: 1,
    applied: true,
    offsetX: -0.025,
    offsetY: 0,
    matchedAnchors: 3,
    inlierAnchors: 3,
    confidence: 0.99,
    method: 'text-anchors',
    reason: 'translation-detected',
  };
  const request = {
    schemaVersion: 1,
    promptVersion: 2,
    policy: 'recall-first',
    pageCountBefore: 1,
    pageCountAfter: 1,
    evidenceIds: ['pair_page_live_001'],
  };
  const evidenceObject = {
    schemaVersion: 1,
    pages: [{
      evidenceId: 'pair_page_live_001',
      pageBefore: 1,
      pageAfter: 1,
      before: {
        text: 'MODEL PD-138KR\nOUTPUT 70W\nKC JU10155-25006\nMADE IN CHINA',
        normalizedText: 'MODEL PD-138KR OUTPUT 70W KC JU10155-25006 MADE IN CHINA',
        source: 'native-text',
        confidence: 1,
        pageBox: { width: 600, height: 400 },
        blocks: [],
      },
      after: {
        text: 'MODEL PD-138KR\nOUTPUT 65W\nKC JU10155-25006\nMADE IN CHINA',
        normalizedText: 'MODEL PD-138KR OUTPUT 65W KC JU10155-25006 MADE IN CHINA',
        source: 'native-text',
        confidence: 1,
        pageBox: { width: 600, height: 400 },
        blocks: [],
      },
      geometry: {
        beforePageBox: { width: 600, height: 400 },
        afterPageBox: { width: 600, height: 400 },
        widthDeltaPt: 0,
        heightDeltaPt: 0,
      },
      alignment,
      normalization: null,
      localHints: [],
    }],
  };
  const evidence = Buffer.from(JSON.stringify(evidenceObject));
  const manifest = {
    schemaVersion: 1,
    packageId: 'comparison_live_gpt56_image_only_001',
    beforeFileName: 'before-live.pdf',
    afterFileName: 'after-live.pdf',
    pageCountBefore: 1,
    pageCountAfter: 1,
    renderDpi: 120,
    jpegQuality: 0.72,
    beforePdfBytes: 0,
    afterPdfBytes: 0,
    beforeImageBytes: beforeJpeg.length,
    afterImageBytes: afterAlignedJpeg.length,
    evidenceBytes: evidence.length,
    combinedBytes: beforeJpeg.length + afterAlignedJpeg.length + evidence.length,
    localHintCount: 0,
    pageAlignments: [alignment],
  };

  const job = await runComparisonDocumentReview({
    provider: 'codex_bridge',
    request,
    manifest,
    evidence,
    beforePageImages: [{ name: 'before-page-0001.jpg', mimeType: 'image/jpeg', buffer: beforeJpeg }],
    afterPageImages: [{ name: 'after-page-0001.jpg', mimeType: 'image/jpeg', buffer: afterAlignedJpeg }],
  }, { env: { ...process.env, CODEX_COMPARISON_AUTO_RUN: 'false' } });
  assert.equal(job.status, 'queued');
  console.log(`[live] queued ${job.jobId}`);

  const roots = bridgePaths();
  const jobDir = path.join(roots.JOBS_ROOT, job.jobId);
  assert.equal(fs.existsSync(path.join(jobDir, 'before-review.pdf')), false, 'Bridge job must not contain redundant BEFORE PDF');
  assert.equal(fs.existsSync(path.join(jobDir, 'after-review.pdf')), false, 'Bridge job must not contain redundant AFTER PDF');

  const runner = path.resolve(__dirname, 'codex-comparison-bridge-runner.mjs');
  const startedAt = Date.now();
  const child = spawnSync(process.execPath, [runner, 'once', job.jobId], {
    cwd: path.resolve(__dirname, '..'),
    encoding: 'utf8',
    timeout: 600_000,
    env: {
      ...process.env,
      CODEX_COMPARISON_MODEL: 'gpt-5.6-sol',
      CODEX_COMPARISON_REASONING_EFFORT: 'medium',
    },
  });
  const elapsedMs = Date.now() - startedAt;
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`Codex runner failed: ${child.stderr || child.stdout}`);

  const result = await readComparisonDocumentBridgeJob(job.jobId);
  assert.equal(result.status, 'completed');
  assert.equal(result.provider, 'codex_bridge');
  assert.equal(result.model, 'gpt-5.6-sol');
  assert.equal(result.reasoningEffort, 'medium');
  const findings = result.review?.findings || [];
  const outputChange = findings.find(finding =>
    finding.category === 'number'
      && (`${finding.beforeText} ${finding.description}`).includes('70')
      && (`${finding.afterText} ${finding.description}`).includes('65')
  );
  assert.ok(outputChange, `Expected 70W→65W numeric finding, got ${JSON.stringify(findings)}`);
  assert.match(outputChange.description, /[가-힣]/, `AI description must be Korean: ${outputChange.description}`);

  const wholeMove = findings.find(finding =>
    finding.category === 'layout'
      && (bboxArea(finding) >= 0.35 || /(전체|대지|페이지|아트워크).*(이동|정렬)|translation|translated|whole[- ]?(page|artwork)/i.test(finding.description || ''))
  );
  assert.equal(wholeMove, undefined, `Translation-aligned whole-page movement must not be returned: ${JSON.stringify(wholeMove)}`);

  const logPath = path.join(roots.LOGS_ROOT, `${job.jobId}.log`);
  const log = fs.readFileSync(logPath, 'utf8');
  const execCount = (log.match(/\nexec\n/g) || []).length;
  const pythonCount = (log.match(/python/gi) || []).length;
  const pdfRerenderCount = (log.match(/pdftoppm|before-review\.pdf|after-review\.pdf/gi) || []).length;

  console.log(JSON.stringify({
    jobId: job.jobId,
    model: result.model,
    reasoningEffort: result.reasoningEffort,
    elapsedMs,
    elapsedSeconds: Math.round(elapsedMs / 100) / 10,
    packageBytes: manifest.combinedBytes,
    usage: result.usage || null,
    toolActivity: { execCount, pythonCount, pdfRerenderCount },
    findings,
  }, null, 2));
  console.log('verify-comparison-codex-bridge: image-only aligned GPT-5.6 Sol comparison passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
