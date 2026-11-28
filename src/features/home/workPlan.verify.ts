import assert from 'node:assert/strict';
import { normalizeAssistantTurnForCommand, parseAssistantTurnResponse } from './workPlan';

const parsed = parseAssistantTurnResponse({
  assistantMessage: '지원되는 PDF 병합 계획을 준비했습니다.',
  plan: {
    version: 1,
    summary: 'PDF 병합',
    steps: [{ tool: 'pdf.merge', parameters: { outputName: 'merged' }, dependsOn: [] }],
    warnings: [],
    needsClarification: false,
    question: null,
  },
  needsClarification: false,
  question: null,
  unsupportedRequests: [{
    description: '이메일 전송',
    requestedCapabilityId: 'email.send',
    reason: '현재 지원하지 않습니다.',
  }],
});

assert.equal(parsed.plan?.steps[0].tool, 'pdf.merge');
assert.equal(parsed.unsupportedRequests[0].requestedCapabilityId, 'email.send');
assert.throws(() => parseAssistantTurnResponse({
  ...parsed,
  extra: true,
}), /\uC751\uB2F5 \uD615\uC2DD/);
assert.throws(() => parseAssistantTurnResponse({
  ...parsed,
  plan: {
    ...parsed.plan,
    steps: [{ tool: 'shell.exec', parameters: {}, dependsOn: [] }],
  },
}), /\uC791\uC5C5 \uACC4\uD68D/);

const chained = parseAssistantTurnResponse({
  assistantMessage: 'HTML에서 이미지를 모아 크기를 바꾸는 계획을 준비했습니다.',
  plan: {
    version: 1,
    summary: 'HTML 이미지 수집 후 크기 변경',
    steps: [
      { tool: 'html.collect', parameters: { htmlText: '<img src="first.png">' }, dependsOn: [] },
      { tool: 'image.resize', parameters: { width: 860 }, dependsOn: [0] },
      { tool: 'gif.create', parameters: { loop: true }, dependsOn: [1] },
    ],
    warnings: [],
    needsClarification: false,
    question: null,
  },
  needsClarification: false,
  question: null,
  unsupportedRequests: [],
});
assert.deepEqual(chained.plan?.steps.map(step => step.dependsOn), [[], [0], [1]]);

assert.throws(() => parseAssistantTurnResponse({
  ...chained,
  plan: {
    ...chained.plan,
    steps: [
      { tool: 'html.collect', parameters: { htmlText: '<img src="first.png">' }, dependsOn: [] },
      { tool: 'pdf.split', parameters: {}, dependsOn: [0] },
    ],
  },
}), /연결/);

const localPreflight = normalizeAssistantTurnForCommand({
  assistantMessage: '요청한 작업은 현재 지원하지 않습니다.',
  plan: null,
  needsClarification: false,
  question: null,
  unsupportedRequests: [{
    description: 'AI 검수',
    requestedCapabilityId: undefined,
    reason: 'AI 검수는 print.preflight.review capability에만 지원됩니다.',
  }],
}, '이 PDF를 AI 없이 로컬 기본 사전검수해줘');
assert.equal(localPreflight.plan?.steps[0].tool, 'print.preflight.review');
assert.deepEqual(localPreflight.plan?.steps[0].parameters, { aiReviewEnabled: false });
assert.equal(localPreflight.unsupportedRequests.length, 0);
assert.equal(localPreflight.needsClarification, false);

console.log('workPlan.verify: dependency preservation, compatible chains, registry boundary, and local preflight intent normalization ok');
