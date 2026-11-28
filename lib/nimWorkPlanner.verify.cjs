'use strict';

const assert = require('node:assert/strict');
const {
  ALLOWED_TOOLS,
  NimWorkPlannerError,
  parseAssistantTurnResponse,
  finalizeAssistantTurnResponse,
  parseWorkPlanResponse,
  requestNimAssistantTurn,
  requestNimWorkPlan,
  stripJsonCodeFence,
  validateAssistantTurnInput,
  validatePlanningInput,
  validateWorkPlan,
} = require('./nimWorkPlanner.cjs');

const expectedTools = [
  'pdf.merge', 'pdf.split', 'pdf.outline', 'pdf.compare', 'print.preflight.review', 'file.inspect',
  'image.resize', 'image.stitch', 'image.split', 'html.collect', 'gif.create', 'video.toGif',
];

const validPlan = {
  version: 1,
  summary: 'Merge the selected PDFs.',
  steps: [{ tool: 'pdf.merge', parameters: { preserveBookmarks: true, outputName: 'merged.pdf', copies: 1, note: null } }],
  warnings: [],
  needsClarification: false,
  question: null,
};

const capabilityManifest = {
  version: 1,
  capabilities: [{
    id: 'pdf.merge',
    title: 'PDF 병합',
    description: 'PDF 파일을 순서대로 병합합니다.',
    executionMode: 'automatic',
    acceptedInputs: [{
      kinds: ['file', 'pdf-set'], mimeTypes: ['application/pdf'], extensions: ['pdf'], minCount: 2, maxCount: null,
    }],
    outputTypes: ['file'],
    parameters: [{
      name: 'outputName', type: 'string', description: '결과 이름', required: false,
      enum: null, minimum: null, maximum: null,
    }],
    canChainTo: [],
  }],
};

function manifestCapability({ id, acceptedKinds, outputTypes, parameters = [], canChainTo = [] }) {
  return {
    id,
    title: id,
    description: `${id} 테스트 기능`,
    executionMode: 'automatic',
    acceptedInputs: [{
      kinds: acceptedKinds,
      mimeTypes: [],
      extensions: [],
      minCount: 0,
      maxCount: null,
    }],
    outputTypes,
    parameters,
    canChainTo,
  };
}

const workflowCapabilityManifest = {
  version: 1,
  capabilities: [
    manifestCapability({
      id: 'html.collect', acceptedKinds: ['file'], outputTypes: ['file', 'report'],
      parameters: [{
        name: 'htmlText', type: 'string', description: 'HTML 원문', required: false,
        enum: null, minimum: null, maximum: null,
      }],
      canChainTo: ['image.resize'],
    }),
    manifestCapability({
      id: 'image.resize', acceptedKinds: ['file', 'image-set'], outputTypes: ['file'],
      parameters: [{
        name: 'width', type: 'number', description: '결과 폭', required: true,
        enum: null, minimum: 1, maximum: 32768,
      }],
    }),
    manifestCapability({ id: 'pdf.split', acceptedKinds: ['file', 'pdf-set'], outputTypes: ['file'] }),
  ],
};

const turnInput = {
  conversationId: 'conversation-1',
  messages: [
    { role: 'user', content: 'PDF를 병합해줘' },
    { role: 'assistant', content: '결과 이름을 알려주세요.' },
    { role: 'user', content: 'final로 해줘' },
  ],
  attachments: [
    { name: 'a.pdf', mimeType: 'application/pdf', size: 10 },
    { name: 'b.pdf', mimeType: 'application/pdf', size: 20 },
  ],
  capabilityManifest,
};

function expectPlannerError(callback, code) {
  assert.throws(callback, error => error instanceof NimWorkPlannerError && error.code === code);
}

async function main() {
  assert.deepEqual(ALLOWED_TOOLS, expectedTools);
  assert.equal(stripJsonCodeFence('```json\n{"version":1}\n```'), '{"version":1}');
  assert.deepEqual(parseWorkPlanResponse(`\`\`\`json\n${JSON.stringify(validPlan)}\n\`\`\``), validPlan);
  assert.deepEqual(
    validatePlanningInput({ command: ' merge ', files: [{ name: 'a.pdf', type: 'application/pdf', size: 12 }] }),
    { command: 'merge', files: [{ name: 'a.pdf', type: 'application/pdf', size: 12 }] },
  );
  assert.deepEqual(validateWorkPlan(validPlan), validPlan);
  assert.deepEqual(validateAssistantTurnInput(turnInput), turnInput);

  expectPlannerError(() => validatePlanningInput({ command: '', files: [] }), 'invalid_input');
  expectPlannerError(
    () => validatePlanningInput({ command: 'merge', files: [{ name: 'a.pdf', type: 'application/pdf', size: 1, path: 'secret' }] }),
    'invalid_input',
  );

  const partialTurn = parseAssistantTurnResponse(JSON.stringify({
    assistantMessage: 'PDF는 병합하고 이메일도 보내겠습니다.',
    plan: {
      version: 1,
      summary: 'PDF 병합 후 이메일 전송',
      steps: [
        { tool: 'pdf.merge', parameters: { outputName: 'final' }, dependsOn: [] },
        { tool: 'email.send', parameters: {}, dependsOn: [0] },
      ],
      warnings: [],
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: [],
  }), capabilityManifest);
  assert.deepEqual(partialTurn.plan?.steps, [{
    tool: 'pdf.merge', parameters: { outputName: 'final' }, dependsOn: [],
  }]);
  assert.equal(partialTurn.unsupportedRequests[0].requestedCapabilityId, 'email.send');
  assert.match(partialTurn.assistantMessage, /제외/);

  const normalizedFirstStepTurn = parseAssistantTurnResponse(JSON.stringify({
    assistantMessage: 'PDF 병합 작업 계획을 준비했습니다.',
    plan: {
      version: 1,
      summary: '첫 단계의 안전한 기본값 보정',
      steps: [{ tool: 'pdf.merge' }],
      warnings: [],
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: [],
  }), capabilityManifest);
  assert.deepEqual(normalizedFirstStepTurn.plan?.steps, [{
    tool: 'pdf.merge', parameters: {}, dependsOn: [],
  }]);

  const oneBasedDependencyTurn = parseAssistantTurnResponse(JSON.stringify({
    assistantMessage: '이미지 크기를 맞춘 뒤 이어붙이는 계획을 준비했습니다.',
    plan: {
      version: 1,
      summary: '이미지 크기 변경 후 이어붙이기',
      steps: [
        { tool: 'html.collect', parameters: { htmlText: '<img src="one.png">' }, dependsOn: [] },
        { tool: 'image.resize', parameters: { width: 860 }, dependsOn: [1] },
      ],
      warnings: [],
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: [],
  }), workflowCapabilityManifest);
  assert.deepEqual(oneBasedDependencyTurn.plan?.steps.map(step => step.dependsOn), [[], [0]]);

  const remappedGraphTurn = parseAssistantTurnResponse(JSON.stringify({
    assistantMessage: '지원되는 HTML 이미지 수집과 크기 변경 계획을 준비했습니다.',
    plan: {
      version: 1,
      summary: '미지원 알림 뒤 HTML 이미지 수집과 크기 변경',
      steps: [
        { tool: 'email.send', parameters: {}, dependsOn: [] },
        { tool: 'html.collect', parameters: { htmlText: '<img src="one.png">' }, dependsOn: [] },
        { tool: 'image.resize', parameters: { width: 860 }, dependsOn: [1] },
      ],
      warnings: [],
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: [],
  }), workflowCapabilityManifest);
  assert.deepEqual(remappedGraphTurn.plan?.steps.map(step => step.dependsOn), [[], [0]]);
  assert.equal(remappedGraphTurn.unsupportedRequests[0].requestedCapabilityId, 'email.send');

  const incompatibleGraphTurn = parseAssistantTurnResponse(JSON.stringify({
    assistantMessage: 'HTML 수집 뒤 PDF 분리를 계획했습니다.',
    plan: {
      version: 1,
      summary: '호환되지 않는 연결 검증',
      steps: [
        { tool: 'html.collect', parameters: { htmlText: '<img src="one.png">' }, dependsOn: [] },
        { tool: 'pdf.split', parameters: {}, dependsOn: [0] },
      ],
      warnings: [],
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: [],
  }), workflowCapabilityManifest);
  assert.deepEqual(incompatibleGraphTurn.plan?.steps.map(step => step.tool), ['html.collect']);
  assert.match(incompatibleGraphTurn.unsupportedRequests[0].reason, /연결/);

  const incompatibleArtifactTurn = parseAssistantTurnResponse(JSON.stringify({
    assistantMessage: '보고서를 이미지 크기 변경 단계로 연결했습니다.',
    plan: {
      version: 1,
      summary: '호환되지 않는 artifact 연결 검증',
      steps: [
        { tool: 'pdf.compare', parameters: {}, dependsOn: [] },
        { tool: 'image.resize', parameters: { width: 860 }, dependsOn: [0] },
      ],
      warnings: [],
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: [],
  }), {
    version: 1,
    capabilities: [
      manifestCapability({
        id: 'pdf.compare', acceptedKinds: ['file'], outputTypes: ['report'],
        canChainTo: ['image.resize'],
      }),
      workflowCapabilityManifest.capabilities.find(capability => capability.id === 'image.resize'),
    ],
  });
  assert.deepEqual(incompatibleArtifactTurn.plan?.steps.map(step => step.tool), ['pdf.compare']);
  assert.match(incompatibleArtifactTurn.unsupportedRequests[0].reason, /artifact.*호환/);

  const clarificationTurn = parseAssistantTurnResponse(JSON.stringify({
    assistantMessage: '병합한 파일의 이름을 어떻게 할까요?',
    plan: null,
    needsClarification: true,
    question: '결과 파일 이름을 알려주세요.',
    unsupportedRequests: [],
  }), capabilityManifest);
  assert.equal(clarificationTurn.plan, null);
  assert.equal(clarificationTurn.needsClarification, true);
  assert.match(clarificationTurn.question, /이름/);

  const koreanPreflightTurn = parseAssistantTurnResponse(JSON.stringify({
    assistantMessage: '모델명과 가격 기준으로 인쇄물 제작 검수를 준비했습니다.',
    plan: {
      version: 1,
      summary: '모델명 LE-0210500과 가격 19,500원 검수',
      steps: [{
        tool: 'print.preflight.review',
        parameters: { profileJson: '{"schemaVersion":1}' },
        dependsOn: [],
      }],
      warnings: [],
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: [],
  }), {
    version: 1,
    capabilities: [manifestCapability({
      id: 'print.preflight.review', acceptedKinds: ['file', 'pdf-set'], outputTypes: ['report'],
      parameters: [{
        name: 'profileJson', type: 'string', description: '검수 기준 JSON', required: false,
        enum: null, minimum: null, maximum: null,
      }],
    })],
  });
  assert.equal(koreanPreflightTurn.plan?.steps[0].tool, 'print.preflight.review');
  assert.match(koreanPreflightTurn.plan?.summary, /LE-0210500.*19,500원/);
  expectPlannerError(
    () => validateWorkPlan({ ...validPlan, steps: [{ tool: 'shell.exec', parameters: {} }] }),
    'invalid_model_response',
  );
  expectPlannerError(
    () => validateWorkPlan({ ...validPlan, steps: [{ tool: 'pdf.merge', parameters: { files: ['a.pdf'] } }] }),
    'invalid_model_response',
  );
  expectPlannerError(
    () => validateWorkPlan({ ...validPlan, steps: [{ tool: 'pdf.merge', parameters: { path: 'a.pdf' } }] }),
    'invalid_model_response',
  );
  expectPlannerError(
    () => validateWorkPlan({ ...validPlan, steps: [{ tool: 'pdf.merge', parameters: {}, icon: 'merge' }] }),
    'invalid_model_response',
  );

  let fetchCalls = 0;
  const mockedFetch = async (_url, request) => {
    fetchCalls += 1;
    assert.equal(request.method, 'POST');
    if (fetchCalls === 1) return { status: 429, ok: false };
    return {
      status: 200,
      ok: true,
      async json() {
        return { choices: [{ message: { content: JSON.stringify(validPlan) } }] };
      },
    };
  };
  assert.deepEqual(
    await requestNimWorkPlan(
      { command: 'merge', files: [] },
      {
        env: { NVIDIA_NIM_API_KEY: 'test-only', NVIDIA_NIM_MODEL: 'test-model' },
        fetchImpl: mockedFetch,
      },
    ),
    validPlan,
  );
  assert.equal(fetchCalls, 2);

  let turnFetchCalls = 0;
  const turnFetch = async (_url, request) => {
    turnFetchCalls += 1;
    const requestBody = JSON.parse(request.body);
    assert.deepEqual(requestBody.messages.slice(-3).map(message => message.role), ['user', 'assistant', 'user']);
    assert.match(requestBody.messages.at(-1).content, /final/);
    assert.equal(requestBody.messages.some(message => JSON.stringify(message).includes('apiKey')), false);
    return {
      status: 200,
      ok: true,
      async json() {
        return { choices: [{ message: { content: JSON.stringify({
          assistantMessage: '요청한 PDF 병합 계획을 준비했습니다.',
          plan: {
            version: 1, summary: 'PDF 병합',
            steps: [{ tool: 'pdf.merge', parameters: { outputName: 'final' }, dependsOn: [] }],
            warnings: [],
          },
          needsClarification: false,
          question: null,
          unsupportedRequests: [],
        }) } }] };
      },
    };
  };
  const turnResult = await requestNimAssistantTurn(turnInput, {
    env: { NVIDIA_NIM_API_KEY: 'test-only', NVIDIA_NIM_MODEL: 'test-model' },
    fetchImpl: turnFetch,
  });
  assert.equal(turnFetchCalls, 1);
  assert.equal(turnResult.plan.steps[0].tool, 'pdf.merge');
  assert.deepEqual(turnResult.plan.steps[0].dependsOn, []);

  const missingFilesTurn = finalizeAssistantTurnResponse({
    assistantMessage: '자연스러운 한국어 응답',
    plan: {
      version: 1,
      summary: 'PDF 병합',
      steps: [{ tool: 'pdf.merge', parameters: { outputName: 'final' } }],
      warnings: [],
      needsClarification: false,
      question: null,
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: [],
  }, { ...turnInput, attachments: [] });
  assert.equal(missingFilesTurn.plan, null);
  assert.equal(missingFilesTurn.needsClarification, true);
  assert.match(missingFilesTurn.question, /PDF.*2개.*첨부/);

  const normalizedMessageTurn = finalizeAssistantTurnResponse({
    assistantMessage: '자연스러운 한국어 응답',
    plan: {
      version: 1,
      summary: 'PDF 병합',
      steps: [{ tool: 'pdf.merge', parameters: { outputName: 'final' } }],
      warnings: [],
      needsClarification: false,
      question: null,
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: [],
  }, turnInput);
  assert.equal(normalizedMessageTurn.assistantMessage, 'PDF 병합 작업 계획을 준비했습니다.');

  const recoveredPreflightTurn = finalizeAssistantTurnResponse({
    assistantMessage: 'PDF에서 모델명 LE-0210500과 가격 19,500원이 들어갔는지 검수해줘',
    plan: null,
    needsClarification: true,
    question: 'PDF에서 모델명 LE-0210500과 가격 19,500원이 들어갔는지 검수해줘',
    unsupportedRequests: [],
  }, {
    ...turnInput,
    messages: [{ role: 'user', content: '이 PDF에서 모델명 LE-0210500과 가격 19,500원이 들어갔는지 검수해줘' }],
    attachments: [{ name: 'leaflet.pdf', mimeType: 'application/pdf', size: 120000 }],
    capabilityManifest: {
      version: 1,
      capabilities: [{
        id: 'print.preflight.review',
        title: '인쇄물 제작 검수',
        description: '제작 전 필수 값과 문구를 검수합니다.',
        executionMode: 'hybrid',
        acceptedInputs: [{
          kinds: ['file'], mimeTypes: ['application/pdf'], extensions: ['pdf'], minCount: 1, maxCount: 1,
        }],
        outputTypes: ['report'],
        parameters: [
          { name: 'profileJson', type: 'string', description: '검수 기준', required: false, enum: null, minimum: null, maximum: null },
          { name: 'aiReviewEnabled', type: 'boolean', description: 'AI 보조', required: false, enum: null, minimum: null, maximum: null },
        ],
        canChainTo: [],
      }],
    },
  });
  assert.equal(recoveredPreflightTurn.needsClarification, false);
  assert.equal(recoveredPreflightTurn.plan.steps[0].tool, 'print.preflight.review');
  const recoveredProfile = JSON.parse(recoveredPreflightTurn.plan.steps[0].parameters.profileJson);
  assert.deepEqual(recoveredProfile.rules.map(rule => rule.expected), ['LE-0210500', '19,500원']);

  const capabilityQuestionTurn = finalizeAssistantTurnResponse({
    assistantMessage: '파일을 첨부해 주세요.',
    plan: {
      version: 1,
      summary: '잘못 생성된 실행 계획',
      steps: [{ tool: 'pdf.merge', parameters: { outputName: 'merged' }, dependsOn: [] }],
      warnings: [],
      needsClarification: false,
      question: null,
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: [{
      description: '기능 안내', requestedCapabilityId: null, reason: '잘못 분류된 미지원 요청',
    }],
  }, {
    ...turnInput,
    messages: [{ role: 'user', content: '이 앱에서 무엇을 할 수 있어?' }],
    attachments: [],
  });
  assert.equal(capabilityQuestionTurn.plan, null);
  assert.equal(capabilityQuestionTurn.needsClarification, false);
  assert.equal(capabilityQuestionTurn.question, null);
  assert.deepEqual(capabilityQuestionTurn.unsupportedRequests, []);
  assert.match(capabilityQuestionTurn.assistantMessage, /PDF 병합/);
  assert.doesNotMatch(capabilityQuestionTurn.assistantMessage, /첨부/);

  let capabilityQuestionFetchCalled = false;
  const capabilityQuestionFallback = await requestNimAssistantTurn({
    ...turnInput,
    messages: [{ role: 'user', content: '이 앱에서 무엇을 할 수 있어?' }],
    attachments: [],
  }, {
    env: {},
    fetchImpl: async () => { capabilityQuestionFetchCalled = true; },
  });
  assert.equal(capabilityQuestionFetchCalled, false);
  assert.equal(capabilityQuestionFallback.plan, null);
  assert.equal(capabilityQuestionFallback.needsClarification, false);
  assert.deepEqual(capabilityQuestionFallback.unsupportedRequests, []);
  assert.doesNotMatch(capabilityQuestionFallback.assistantMessage, /첨부/);

  let calledWithoutKey = false;
  await assert.rejects(
    requestNimWorkPlan(
      { command: 'merge', files: [] },
      { env: {}, fetchImpl: async () => { calledWithoutKey = true; } },
    ),
    error => error instanceof NimWorkPlannerError && error.code === 'planner_not_configured' && error.statusCode === 503,
  );
  assert.equal(calledWithoutKey, false);

  console.log('nimWorkPlanner verification passed');
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
