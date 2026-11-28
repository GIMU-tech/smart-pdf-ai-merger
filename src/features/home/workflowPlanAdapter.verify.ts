import assert from 'node:assert/strict';
import {
  adaptWorkPlanToWorkflow,
  formatWorkflowPreflightIssue,
  getWorkflowPreflightIssue,
} from './workflowPlanAdapter';
import type { WorkPlan } from './workPlan';

let nextId = 0;
const createId = () => `id-${++nextId}`;
const files = [
  new File(['first'], 'first.png', { type: 'image/png', lastModified: 10 }),
  new File(['second'], 'second.png', { type: 'image/png', lastModified: 20 }),
];
const plan: WorkPlan = {
  version: 1,
  summary: '이미지 크기 변경 후 이어붙이기',
  steps: [
    { tool: 'image.resize', parameters: { width: 860, invented: 'drop-me' }, dependsOn: [] },
    { tool: 'image.stitch', parameters: { width: 860, direction: 'vertical' }, dependsOn: [0] },
  ],
  warnings: [],
  needsClarification: false,
  question: null,
};

const adapted = adaptWorkPlanToWorkflow(plan, {
  command: '이미지들을 860px로 맞춘 뒤 세로로 이어붙여줘',
  conversationId: 'conversation-1',
  files,
  createId,
  now: () => 123,
});

assert.equal(adapted.initialArtifacts.length, 2);
assert.equal(adapted.initialArtifacts[0].blob, files[0]);
assert.equal(adapted.workflow.status, 'ready');
assert.equal(adapted.workflow.steps[0].executionMode, 'automatic');
assert.equal(adapted.workflow.steps[1].executionMode, 'automatic');
assert.deepEqual(adapted.workflow.steps[0].inputArtifactIds, adapted.initialArtifacts.map(artifact => artifact.id));
assert.deepEqual(adapted.workflow.steps[1].dependsOn, [adapted.workflow.steps[0].id]);
assert.deepEqual(adapted.workflow.steps[1].inputArtifactIds, []);
assert.deepEqual(adapted.workflow.steps[0].parameters, { width: 860 });
assert.equal(getWorkflowPreflightIssue(adapted), null);

const missingFiles = adaptWorkPlanToWorkflow(plan, {
  command: '이미지들을 860px로 맞춘 뒤 세로로 이어붙여줘',
  conversationId: 'conversation-missing-files',
  files: [],
  createId,
  now: () => 124,
});
assert.match(getWorkflowPreflightIssue(missingFiles) ?? '', /이미지 파일 입력은 1개 이상/);

const clarification = adaptWorkPlanToWorkflow(
  { ...plan, needsClarification: true, question: '폭을 알려주세요.' },
  { command: '크기 변경', conversationId: 'conversation-2', files, createId, now: () => 456 },
);
assert.equal(clarification.workflow.status, 'needs_input');

const branching = adaptWorkPlanToWorkflow({
  version: 1,
  summary: 'HTML 이미지 수집 후 두 작업으로 분기',
  steps: [
    { tool: 'html.collect', parameters: { htmlText: '<img src="one.png">' }, dependsOn: [] },
    { tool: 'image.resize', parameters: { width: 640 }, dependsOn: [0] },
    { tool: 'gif.create', parameters: { loop: true }, dependsOn: [0] },
  ],
  warnings: [],
  needsClarification: false,
  question: null,
}, {
  command: 'HTML 이미지를 모아서 크기 변경과 GIF 준비를 해줘',
  conversationId: 'conversation-branch',
  files: [],
  createId,
  now: () => 789,
});
assert.deepEqual(branching.workflow.steps[0].dependsOn, []);
assert.deepEqual(branching.workflow.steps[1].dependsOn, [branching.workflow.steps[0].id]);
assert.deepEqual(branching.workflow.steps[2].dependsOn, [branching.workflow.steps[0].id]);
assert.deepEqual(branching.workflow.steps[0].inputArtifactIds, []);
assert.equal(getWorkflowPreflightIssue(branching), null);

const localPreflight = adaptWorkPlanToWorkflow({
  version: 1,
  summary: '인쇄용 아웃라인 변환',
  steps: [{
    tool: 'print.preflight.review',
    parameters: {
      profileJson: '{"schemaVersion":1}',
      aiReviewEnabled: true,
      aiReviewProvider: 'codex_bridge',
    },
    dependsOn: [],
  }],
  warnings: [],
  needsClarification: false,
  question: null,
}, {
  command: '이 PDF를 AI 없이 로컬 기본 검수해줘',
  conversationId: 'conversation-local-preflight',
  files: [new File(['%PDF-local'], 'local.pdf', { type: 'application/pdf' })],
  createId,
  now: () => 790,
});
assert.equal(localPreflight.workflow.summary, '인쇄물 제작 검수');
assert.deepEqual(localPreflight.workflow.steps[0].parameters, {
  aiReviewEnabled: false,
});
assert.equal(getWorkflowPreflightIssue(localPreflight), null);

const plainPreflight = adaptWorkPlanToWorkflow({
  version: 1,
  summary: '인쇄물 검수',
  steps: [{
    tool: 'print.preflight.review',
    parameters: { profileJson: '{"schemaVersion":1}' },
    dependsOn: [],
  }],
  warnings: [],
  needsClarification: false,
  question: null,
}, {
  command: '이 인쇄물 검수해줘',
  conversationId: 'conversation-plain-preflight',
  files: [new File(['%PDF-plain'], 'plain.pdf', { type: 'application/pdf' })],
  createId,
  now: () => 791,
});
assert.deepEqual(plainPreflight.workflow.steps[0].parameters, {});
assert.equal(getWorkflowPreflightIssue(plainPreflight), null);

const invalidCriteriaPreflight = adaptWorkPlanToWorkflow({
  version: 1,
  summary: '기준 검수',
  steps: [{
    tool: 'print.preflight.review',
    parameters: { profileJson: '{"schemaVersion":1}' },
    dependsOn: [],
  }],
  warnings: [],
  needsClarification: false,
  question: null,
}, {
  command: '검수 기준은 모델명 LLD-2540F야',
  conversationId: 'conversation-invalid-criteria',
  files: [new File(['%PDF-criteria'], 'criteria.pdf', { type: 'application/pdf' })],
  createId,
  now: () => 792,
});
const invalidCriteriaIssue = getWorkflowPreflightIssue(invalidCriteriaPreflight);
assert.match(invalidCriteriaIssue ?? '', /프로필|필드|schema/i);
assert.doesNotMatch(formatWorkflowPreflightIssue(invalidCriteriaIssue!), /클립 아이콘|파일을 첨부/);
assert.match(formatWorkflowPreflightIssue('PDF 파일 입력은 1개 이상이어야 합니다.'), /클립 아이콘/);

console.log('workflowPlanAdapter.verify: registry modes, attachments, preflight defaults, and accurate issue guidance ok');
