'use strict';

const DEFAULT_NIM_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_COMMAND_LENGTH = 2_000;
const MAX_FILES = 50;
const MAX_CONVERSATION_MESSAGES = 12;
const MAX_MANIFEST_CAPABILITIES = 50;
const MAX_UNSUPPORTED_REQUESTS = 10;
const MAX_TEXT_LENGTH = 2_000;
const ALLOWED_ARTIFACT_KINDS = Object.freeze(['file', 'image-set', 'pdf-set', 'report', 'project']);
const ALLOWED_ARTIFACT_KIND_SET = new Set(ALLOWED_ARTIFACT_KINDS);

const ALLOWED_TOOLS = Object.freeze([
  'pdf.merge',
  'pdf.split',
  'pdf.outline',
  'pdf.compare',
  'print.preflight.review',
  'file.inspect',
  'image.resize',
  'image.stitch',
  'image.split',
  'html.collect',
  'gif.create',
  'video.toGif',
]);

const ALLOWED_TOOL_SET = new Set(ALLOWED_TOOLS);
const FORBIDDEN_MODEL_KEYS = new Set(['tab', 'icon', 'path']);
const SAFE_PARAMETER_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

class NimWorkPlannerError extends Error {
  constructor(code, message, statusCode, options = {}) {
    super(message, options);
    this.name = 'NimWorkPlannerError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function plannerError(code, message, statusCode, cause) {
  return new NimWorkPlannerError(code, message, statusCode, cause ? { cause } : undefined);
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertExactKeys(value, allowedKeys, label, errorCode = 'invalid_model_response', statusCode = 502) {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw plannerError(errorCode, `${label} contains an unsupported field.`, statusCode);
    }
  }
  for (const key of allowedKeys) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      throw plannerError(errorCode, `${label} is missing a required field.`, statusCode);
    }
  }
}

function validatePlanningInput(input) {
  if (!isPlainObject(input)) {
    throw plannerError('invalid_input', 'Request body must be a JSON object.', 400);
  }

  const inputKeys = new Set(['command', 'files']);
  for (const key of Object.keys(input)) {
    if (!inputKeys.has(key)) {
      throw plannerError('invalid_input', 'Request body contains an unsupported field.', 400);
    }
  }

  if (typeof input.command !== 'string') {
    throw plannerError('invalid_input', 'command must be a string.', 400);
  }
  const command = input.command.trim();
  if (command.length < 1 || command.length > MAX_COMMAND_LENGTH) {
    throw plannerError('invalid_input', `command must be between 1 and ${MAX_COMMAND_LENGTH} characters.`, 400);
  }

  const files = input.files === undefined ? [] : input.files;
  if (!Array.isArray(files) || files.length > MAX_FILES) {
    throw plannerError('invalid_input', `files must be an array containing at most ${MAX_FILES} items.`, 400);
  }

  const sanitizedFiles = files.map((file, index) => {
    if (!isPlainObject(file)) {
      throw plannerError('invalid_input', `files[${index}] must be an object.`, 400);
    }
    const keys = Object.keys(file);
    if (keys.length !== 3 || !keys.includes('name') || !keys.includes('type') || !keys.includes('size')) {
      throw plannerError('invalid_input', `files[${index}] may contain only name, type, and size.`, 400);
    }
    if (typeof file.name !== 'string' || typeof file.type !== 'string') {
      throw plannerError('invalid_input', `files[${index}] name and type must be strings.`, 400);
    }
    if (!Number.isSafeInteger(file.size) || file.size < 0) {
      throw plannerError('invalid_input', `files[${index}] size must be a non-negative safe integer.`, 400);
    }
    return { name: file.name, type: file.type, size: file.size };
  });

  return { command, files: sanitizedFiles };
}

function validateWorkPlan(value) {
  if (!isPlainObject(value)) {
    throw plannerError('invalid_model_response', 'AI planner returned an invalid response.', 502);
  }

  assertExactKeys(
    value,
    new Set(['version', 'summary', 'steps', 'warnings', 'needsClarification', 'question']),
    'WorkPlan',
  );

  if (value.version !== 1) {
    throw plannerError('invalid_model_response', 'WorkPlan version is invalid.', 502);
  }
  if (typeof value.summary !== 'string' || !value.summary.trim()) {
    throw plannerError('invalid_model_response', 'WorkPlan summary is invalid.', 502);
  }
  if (!Array.isArray(value.steps) || value.steps.length < 1 || value.steps.length > 4) {
    throw plannerError('invalid_model_response', 'WorkPlan must contain between 1 and 4 steps.', 502);
  }

  const steps = value.steps.map((step, index) => {
    if (!isPlainObject(step)) {
      throw plannerError('invalid_model_response', `WorkPlan step ${index + 1} is invalid.`, 502);
    }
    assertExactKeys(step, new Set(['tool', 'parameters']), `WorkPlan step ${index + 1}`);
    if (typeof step.tool !== 'string' || !ALLOWED_TOOL_SET.has(step.tool)) {
      throw plannerError('invalid_model_response', `WorkPlan step ${index + 1} uses an unsupported tool.`, 502);
    }
    if (!isPlainObject(step.parameters)) {
      throw plannerError('invalid_model_response', `WorkPlan step ${index + 1} parameters are invalid.`, 502);
    }

    const parameters = {};
    for (const [key, parameter] of Object.entries(step.parameters)) {
      if (
        !SAFE_PARAMETER_KEY.test(key)
        || FORBIDDEN_MODEL_KEYS.has(key.toLowerCase())
        || ['__proto__', 'prototype', 'constructor'].includes(key)
      ) {
        throw plannerError('invalid_model_response', `WorkPlan step ${index + 1} contains an unsafe parameter.`, 502);
      }
      const type = typeof parameter;
      const validScalar = parameter === null
        || type === 'string'
        || type === 'boolean'
        || (type === 'number' && Number.isFinite(parameter));
      if (!validScalar) {
        throw plannerError('invalid_model_response', `WorkPlan step ${index + 1} parameters must be scalar values.`, 502);
      }
      parameters[key] = parameter;
    }
    return { tool: step.tool, parameters };
  });

  if (!Array.isArray(value.warnings) || value.warnings.some(warning => typeof warning !== 'string')) {
    throw plannerError('invalid_model_response', 'WorkPlan warnings are invalid.', 502);
  }
  if (typeof value.needsClarification !== 'boolean') {
    throw plannerError('invalid_model_response', 'WorkPlan clarification flag is invalid.', 502);
  }
  if (value.question !== null && typeof value.question !== 'string') {
    throw plannerError('invalid_model_response', 'WorkPlan question is invalid.', 502);
  }
  if (value.needsClarification && (typeof value.question !== 'string' || !value.question.trim())) {
    throw plannerError('invalid_model_response', 'WorkPlan clarification question is required.', 502);
  }
  if (!value.needsClarification && value.question !== null) {
    throw plannerError('invalid_model_response', 'WorkPlan question must be null when clarification is not needed.', 502);
  }

  return {
    version: 1,
    summary: value.summary,
    steps,
    warnings: [...value.warnings],
    needsClarification: value.needsClarification,
    question: value.question,
  };
}

function stripJsonCodeFence(content) {
  if (typeof content !== 'string') {
    throw plannerError('invalid_model_response', 'AI planner returned an invalid response.', 502);
  }
  const trimmed = content.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function parseWorkPlanResponse(content) {
  let parsed;
  try {
    parsed = JSON.parse(stripJsonCodeFence(content));
  } catch (error) {
    if (error instanceof NimWorkPlannerError) throw error;
    throw plannerError('invalid_model_response', 'AI planner returned malformed JSON.', 502, error);
  }
  return validateWorkPlan(parsed);
}

function assertBoundedString(value, label, maximum = MAX_TEXT_LENGTH) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw plannerError('invalid_input', `${label} must be a non-empty string no longer than ${maximum} characters.`, 400);
  }
  return value.trim();
}

function validateStringArray(value, label, maximum = 50) {
  if (!Array.isArray(value) || value.length > maximum || value.some(item => typeof item !== 'string' || item.length > 200)) {
    throw plannerError('invalid_input', `${label} must be a bounded string array.`, 400);
  }
  return [...value];
}

function validateArtifactKindArray(value, label, maximum = 20, allowEmpty = true) {
  const result = validateStringArray(value, label, maximum);
  if ((!allowEmpty && result.length === 0)
    || result.some(kind => !ALLOWED_ARTIFACT_KIND_SET.has(kind))
    || new Set(result).size !== result.length) {
    throw plannerError('invalid_input', `${label} contains an invalid artifact kind.`, 400);
  }
  return result;
}

function validateCapabilityManifest(value) {
  if (!isPlainObject(value)) {
    throw plannerError('invalid_input', 'capabilityManifest must be an object.', 400);
  }
  assertExactKeys(value, new Set(['version', 'capabilities']), 'capabilityManifest', 'invalid_input', 400);
  if (value.version !== 1 || !Array.isArray(value.capabilities)
    || value.capabilities.length < 1 || value.capabilities.length > MAX_MANIFEST_CAPABILITIES) {
    throw plannerError('invalid_input', 'capabilityManifest is invalid.', 400);
  }

  const seen = new Set();
  const capabilities = value.capabilities.map((capability, capabilityIndex) => {
    const label = `capabilityManifest.capabilities[${capabilityIndex}]`;
    if (!isPlainObject(capability)) throw plannerError('invalid_input', `${label} must be an object.`, 400);
    assertExactKeys(capability, new Set([
      'id', 'title', 'description', 'executionMode', 'acceptedInputs', 'outputTypes', 'parameters', 'canChainTo',
    ]), label, 'invalid_input', 400);
    const id = assertBoundedString(capability.id, `${label}.id`, 100);
    if (!/^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)+$/.test(id) || seen.has(id)) {
      throw plannerError('invalid_input', `${label}.id is invalid or duplicated.`, 400);
    }
    seen.add(id);
    if (!['automatic', 'manual', 'hybrid', 'unsupported'].includes(capability.executionMode)) {
      throw plannerError('invalid_input', `${label}.executionMode is invalid.`, 400);
    }
    if (!Array.isArray(capability.acceptedInputs) || capability.acceptedInputs.length > 5) {
      throw plannerError('invalid_input', `${label}.acceptedInputs is invalid.`, 400);
    }
    const acceptedInputs = capability.acceptedInputs.map((constraint, inputIndex) => {
      const inputLabel = `${label}.acceptedInputs[${inputIndex}]`;
      if (!isPlainObject(constraint)) throw plannerError('invalid_input', `${inputLabel} must be an object.`, 400);
      assertExactKeys(constraint, new Set(['kinds', 'mimeTypes', 'extensions', 'minCount', 'maxCount']), inputLabel, 'invalid_input', 400);
      const minCount = constraint.minCount;
      const maxCount = constraint.maxCount;
      if (!Number.isSafeInteger(minCount) || minCount < 0
        || (maxCount !== null && (!Number.isSafeInteger(maxCount) || maxCount < minCount))) {
        throw plannerError('invalid_input', `${inputLabel} count limits are invalid.`, 400);
      }
      return {
        kinds: validateArtifactKindArray(constraint.kinds, `${inputLabel}.kinds`, 5, false),
        mimeTypes: validateStringArray(constraint.mimeTypes, `${inputLabel}.mimeTypes`),
        extensions: validateStringArray(constraint.extensions, `${inputLabel}.extensions`),
        minCount,
        maxCount,
      };
    });
    if (!Array.isArray(capability.parameters) || capability.parameters.length > 50) {
      throw plannerError('invalid_input', `${label}.parameters is invalid.`, 400);
    }
    const parameterNames = new Set();
    const parameters = capability.parameters.map((parameter, parameterIndex) => {
      const parameterLabel = `${label}.parameters[${parameterIndex}]`;
      if (!isPlainObject(parameter)) throw plannerError('invalid_input', `${parameterLabel} must be an object.`, 400);
      assertExactKeys(parameter, new Set([
        'name', 'type', 'description', 'required', 'enum', 'minimum', 'maximum',
      ]), parameterLabel, 'invalid_input', 400);
      const name = assertBoundedString(parameter.name, `${parameterLabel}.name`, 64);
      if (!SAFE_PARAMETER_KEY.test(name) || FORBIDDEN_MODEL_KEYS.has(name.toLowerCase())
        || ['__proto__', 'prototype', 'constructor'].includes(name) || parameterNames.has(name)) {
        throw plannerError('invalid_input', `${parameterLabel}.name is invalid or duplicated.`, 400);
      }
      parameterNames.add(name);
      if (!['string', 'number', 'boolean'].includes(parameter.type) || typeof parameter.required !== 'boolean') {
        throw plannerError('invalid_input', `${parameterLabel} type or required flag is invalid.`, 400);
      }
      if (parameter.enum !== null && (!Array.isArray(parameter.enum) || parameter.enum.length > 50
        || parameter.enum.some(item => !isSafeScalar(item)))) {
        throw plannerError('invalid_input', `${parameterLabel}.enum is invalid.`, 400);
      }
      for (const bound of ['minimum', 'maximum']) {
        if (parameter[bound] !== null && (typeof parameter[bound] !== 'number' || !Number.isFinite(parameter[bound]))) {
          throw plannerError('invalid_input', `${parameterLabel}.${bound} is invalid.`, 400);
        }
      }
      return {
        name,
        type: parameter.type,
        description: assertBoundedString(parameter.description, `${parameterLabel}.description`, 300),
        required: parameter.required,
        enum: parameter.enum === null ? null : [...parameter.enum],
        minimum: parameter.minimum,
        maximum: parameter.maximum,
      };
    });
    return {
      id,
      title: assertBoundedString(capability.title, `${label}.title`, 100),
      description: assertBoundedString(capability.description, `${label}.description`, 500),
      executionMode: capability.executionMode,
      acceptedInputs,
      outputTypes: validateArtifactKindArray(capability.outputTypes, `${label}.outputTypes`),
      parameters,
      canChainTo: validateStringArray(capability.canChainTo, `${label}.canChainTo`, 50),
    };
  });
  const capabilityIds = new Set(capabilities.map(capability => capability.id));
  for (const capability of capabilities) {
    if (capability.canChainTo.some(targetId => !capabilityIds.has(targetId))) {
      throw plannerError('invalid_input', `${capability.id}.canChainTo references an unknown capability.`, 400);
    }
  }
  return { version: 1, capabilities };
}

function isSafeScalar(value) {
  const type = typeof value;
  return value === null || type === 'string' || type === 'boolean' || (type === 'number' && Number.isFinite(value));
}

function validateAssistantTurnInput(input) {
  if (!isPlainObject(input)) throw plannerError('invalid_input', 'Request body must be a JSON object.', 400);
  assertExactKeys(input, new Set(['conversationId', 'messages', 'attachments', 'capabilityManifest']), 'AssistantTurnRequest', 'invalid_input', 400);
  const conversationId = assertBoundedString(input.conversationId, 'conversationId', 128);
  if (!/^[A-Za-z0-9_-]+$/.test(conversationId)) {
    throw plannerError('invalid_input', 'conversationId contains unsupported characters.', 400);
  }
  if (!Array.isArray(input.messages) || input.messages.length < 1 || input.messages.length > MAX_CONVERSATION_MESSAGES) {
    throw plannerError('invalid_input', `messages must contain between 1 and ${MAX_CONVERSATION_MESSAGES} items.`, 400);
  }
  const messages = input.messages.map((message, index) => {
    if (!isPlainObject(message)) throw plannerError('invalid_input', `messages[${index}] must be an object.`, 400);
    assertExactKeys(message, new Set(['role', 'content']), `messages[${index}]`, 'invalid_input', 400);
    if (!['user', 'assistant'].includes(message.role)) {
      throw plannerError('invalid_input', `messages[${index}].role is invalid.`, 400);
    }
    return { role: message.role, content: assertBoundedString(message.content, `messages[${index}].content`) };
  });
  if (messages[messages.length - 1].role !== 'user') {
    throw plannerError('invalid_input', 'The latest conversation message must be from the user.', 400);
  }
  if (!Array.isArray(input.attachments) || input.attachments.length > MAX_FILES) {
    throw plannerError('invalid_input', `attachments must contain at most ${MAX_FILES} items.`, 400);
  }
  const attachments = input.attachments.map((file, index) => {
    if (!isPlainObject(file)) throw plannerError('invalid_input', `attachments[${index}] must be an object.`, 400);
    assertExactKeys(file, new Set(['name', 'mimeType', 'size']), `attachments[${index}]`, 'invalid_input', 400);
    if (typeof file.name !== 'string' || file.name.length > 255 || typeof file.mimeType !== 'string' || file.mimeType.length > 200
      || !Number.isSafeInteger(file.size) || file.size < 0) {
      throw plannerError('invalid_input', `attachments[${index}] metadata is invalid.`, 400);
    }
    return { name: file.name, mimeType: file.mimeType, size: file.size };
  });
  return {
    conversationId,
    messages,
    attachments,
    capabilityManifest: validateCapabilityManifest(input.capabilityManifest),
  };
}

function validateModelParameters(parameters, capability, stepIndex) {
  if (!isPlainObject(parameters)) {
    throw plannerError('invalid_model_response', `Assistant plan step ${stepIndex + 1} parameters are invalid.`, 502);
  }
  const definitions = new Map(capability.parameters.map(parameter => [parameter.name, parameter]));
  const sanitized = {};
  for (const [key, value] of Object.entries(parameters)) {
    if (!SAFE_PARAMETER_KEY.test(key) || FORBIDDEN_MODEL_KEYS.has(key.toLowerCase())
      || ['__proto__', 'prototype', 'constructor'].includes(key) || !isSafeScalar(value)) {
      throw plannerError('invalid_model_response', `Assistant plan step ${stepIndex + 1} contains an unsafe parameter.`, 502);
    }
    const definition = definitions.get(key);
    if (!definition || value === null || typeof value !== definition.type
      || (definition.enum && !definition.enum.includes(value))
      || (typeof value === 'number' && ((definition.minimum !== null && value < definition.minimum)
        || (definition.maximum !== null && value > definition.maximum)))) {
      return { valid: false, parameters: {} };
    }
    sanitized[key] = value;
  }
  if (capability.parameters.some(parameter => parameter.required
    && (!Object.prototype.hasOwnProperty.call(sanitized, parameter.name) || sanitized[parameter.name] === ''))) {
    return { valid: false, parameters: {} };
  }
  return { valid: true, parameters: sanitized };
}

function validateUnsupportedRequest(value, index) {
  if (!isPlainObject(value)) throw plannerError('invalid_model_response', `unsupportedRequests[${index}] is invalid.`, 502);
  assertExactKeys(value, new Set(['description', 'requestedCapabilityId', 'reason']), `unsupportedRequests[${index}]`);
  if (typeof value.description !== 'string' || !value.description.trim() || value.description.length > 500
    || (value.requestedCapabilityId !== null
      && (typeof value.requestedCapabilityId !== 'string' || value.requestedCapabilityId.length > 100))
    || typeof value.reason !== 'string' || !value.reason.trim() || value.reason.length > 500) {
    throw plannerError('invalid_model_response', `unsupportedRequests[${index}] is invalid.`, 502);
  }
  return {
    description: value.description.trim(),
    requestedCapabilityId: value.requestedCapabilityId,
    reason: value.reason.trim(),
  };
}

function capabilityChainIssue(source, target) {
  if (!source.canChainTo.includes(target.id)) {
    return `${source.id} 결과를 ${target.id} 단계로 연결하도록 등록되어 있지 않습니다.`;
  }
  const acceptedKinds = new Set(target.acceptedInputs.flatMap(constraint => constraint.kinds));
  if (!source.outputTypes.some(kind => acceptedKinds.has(kind))) {
    return `${source.id} 출력 artifact와 ${target.id} 입력 artifact 형식이 호환되지 않습니다.`;
  }
  return null;
}

function normalizeAssistantDependencies(value, stepIndex) {
  if (stepIndex === 0) {
    return Array.isArray(value) && value.length === 0 ? [] : null;
  }

  const raw = Number.isSafeInteger(value) ? [value] : value;
  if (!Array.isArray(raw) || new Set(raw).size !== raw.length
    || raw.some(dependency => !Number.isSafeInteger(dependency) || dependency < 0)) {
    return null;
  }

  // Prefer the documented zero-based form whenever it is already valid.
  if (raw.every(dependency => dependency < stepIndex)) return [...raw];

  // Some chat models occasionally emit human-facing one-based dependencies
  // (e.g. the second step dependsOn:[1]). That form is invalid in our graph,
  // so it is safe to repair only when every reference maps to an earlier step.
  if (raw.every(dependency => dependency >= 1 && dependency <= stepIndex)) {
    const converted = raw.map(dependency => dependency - 1);
    return new Set(converted).size === converted.length ? converted : null;
  }
  return null;
}

function validateAssistantTurnResponse(value, capabilityManifest) {
  if (!isPlainObject(value)) throw plannerError('invalid_model_response', 'AI assistant returned an invalid response.', 502);
  assertExactKeys(value, new Set([
    'assistantMessage', 'plan', 'needsClarification', 'question', 'unsupportedRequests',
  ]), 'AssistantTurnResponse');
  if (typeof value.assistantMessage !== 'string' || !value.assistantMessage.trim()
    || value.assistantMessage.length > MAX_TEXT_LENGTH || !/[\uAC00-\uD7A3]/.test(value.assistantMessage)) {
    throw plannerError('invalid_model_response', 'assistantMessage must be a natural Korean message.', 502);
  }
  if (typeof value.needsClarification !== 'boolean'
    || (value.question !== null && (typeof value.question !== 'string' || value.question.length > 500))) {
    throw plannerError('invalid_model_response', 'Assistant clarification fields are invalid.', 502);
  }
  if (value.needsClarification && (typeof value.question !== 'string' || !value.question.trim() || value.plan !== null)) {
    throw plannerError('invalid_model_response', 'A clarification response requires one question and no plan.', 502);
  }
  if (!value.needsClarification && value.question !== null) {
    throw plannerError('invalid_model_response', 'question must be null when clarification is not needed.', 502);
  }
  if (!Array.isArray(value.unsupportedRequests) || value.unsupportedRequests.length > MAX_UNSUPPORTED_REQUESTS) {
    throw plannerError('invalid_model_response', 'unsupportedRequests is invalid.', 502);
  }
  const unsupportedRequests = value.unsupportedRequests.map(validateUnsupportedRequest);
  const capabilityMap = new Map(capabilityManifest.capabilities.map(capability => [capability.id, capability]));

  let plan = null;
  const removedStepIndexes = new Set();
  const parsedSteps = [];
  let summary = '';
  let warnings = [];
  if (value.plan !== null) {
    if (!isPlainObject(value.plan)) throw plannerError('invalid_model_response', 'Assistant plan is invalid.', 502);
    assertExactKeys(value.plan, new Set(['version', 'summary', 'steps', 'warnings']), 'Assistant plan');
    if (value.plan.version !== 1 || typeof value.plan.summary !== 'string' || !value.plan.summary.trim()
      || !Array.isArray(value.plan.steps) || value.plan.steps.length < 1 || value.plan.steps.length > 4
      || !Array.isArray(value.plan.warnings) || value.plan.warnings.some(warning => typeof warning !== 'string')) {
      throw plannerError('invalid_model_response', 'Assistant plan is invalid.', 502);
    }
    summary = value.plan.summary.trim();
    warnings = [...value.plan.warnings];
    value.plan.steps.forEach((step, index) => {
      if (!isPlainObject(step)) throw plannerError('invalid_model_response', `Assistant plan step ${index + 1} is invalid.`, 502);
      const normalizedStep = {
        ...step,
        ...(Object.prototype.hasOwnProperty.call(step, 'parameters') ? {} : { parameters: {} }),
        ...(index === 0 && !Object.prototype.hasOwnProperty.call(step, 'dependsOn') ? { dependsOn: [] } : {}),
      };
      assertExactKeys(normalizedStep, new Set(['tool', 'parameters', 'dependsOn']), `Assistant plan step ${index + 1}`);
      const dependsOn = normalizeAssistantDependencies(normalizedStep.dependsOn, index);
      if (typeof normalizedStep.tool !== 'string' || normalizedStep.tool.length > 100 || !dependsOn) {
        throw plannerError('invalid_model_response', `Assistant plan step ${index + 1} is invalid.`, 502);
      }
      const capability = capabilityMap.get(normalizedStep.tool);
      if (!capability || capability.executionMode === 'unsupported') {
        removedStepIndexes.add(index);
        unsupportedRequests.push({
          description: `${normalizedStep.tool} 요청`, requestedCapabilityId: normalizedStep.tool,
          reason: '현재 Capability Registry에 등록된 지원 기능이 아닙니다.',
        });
        parsedSteps.push({
          index,
          tool: normalizedStep.tool,
          parameters: {},
          dependsOn,
          capability: null,
        });
        return;
      }
      const validatedParameters = validateModelParameters(normalizedStep.parameters, capability, index);
      if (!validatedParameters.valid) {
        removedStepIndexes.add(index);
        unsupportedRequests.push({
          description: `${capability.title} 단계`, requestedCapabilityId: capability.id,
          reason: '필수 설정이 누락되었거나 현재 기능 정의에서 허용하지 않는 설정입니다.',
        });
      }
      parsedSteps.push({
        index, tool: normalizedStep.tool, parameters: validatedParameters.parameters,
        dependsOn, capability,
      });
    });
    for (const step of parsedSteps) {
      if (removedStepIndexes.has(step.index) || !step.capability) continue;
      const incompatibleDependency = step.dependsOn
        .map(dependency => parsedSteps[dependency])
        .find(source => source?.capability && capabilityChainIssue(source.capability, step.capability));
      if (incompatibleDependency?.capability) {
        removedStepIndexes.add(step.index);
        unsupportedRequests.push({
          description: `${step.capability.title} 단계`, requestedCapabilityId: step.tool,
          reason: capabilityChainIssue(incompatibleDependency.capability, step.capability),
        });
      }
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const step of parsedSteps) {
        if (!removedStepIndexes.has(step.index) && step.dependsOn.some(dependency => removedStepIndexes.has(dependency))) {
          removedStepIndexes.add(step.index);
          unsupportedRequests.push({
            description: `${step.capability?.title || step.tool} 단계`, requestedCapabilityId: step.tool,
            reason: '미지원 또는 무효한 앞 단계의 결과에 의존하여 실행 계획에서 제외했습니다.',
          });
          changed = true;
        }
      }
    }
    const retainedSteps = parsedSteps.filter(step => !removedStepIndexes.has(step.index));
    const retainedIndexes = new Map(retainedSteps.map((step, index) => [step.index, index]));
    const safeSteps = retainedSteps.map(step => ({
      tool: step.tool,
      parameters: step.parameters,
      dependsOn: step.dependsOn.map(dependency => retainedIndexes.get(dependency)),
    }));
    if (safeSteps.length > 0) {
      plan = {
        version: 1, summary, steps: safeSteps, warnings,
        needsClarification: false, question: null,
      };
    }
  }

  const deduplicatedUnsupported = unsupportedRequests
    .filter((request, index, all) => index === all.findIndex(candidate => (
      candidate.description === request.description
      && candidate.requestedCapabilityId === request.requestedCapabilityId
      && candidate.reason === request.reason
    )))
    .slice(0, MAX_UNSUPPORTED_REQUESTS);
  let assistantMessage = value.assistantMessage.trim();
  if (deduplicatedUnsupported.length > 0) {
    assistantMessage = value.needsClarification
      ? '작업을 정확히 계획하려면 아래 정보를 확인해야 합니다. 현재 지원하지 않는 요청은 실행 계획에서 제외합니다.'
      : plan
        ? '지원되는 작업은 계획에 담았습니다. 현재 지원 목록에 없거나 실행 조건을 충족하지 못한 요청은 제외했습니다.'
        : '요청한 작업은 현재 지원하지 않거나 안전하게 실행할 조건이 부족해 자동 실행 계획에서 제외했습니다.';
  }
  return {
    assistantMessage,
    plan,
    needsClarification: value.needsClarification,
    question: value.question === null ? null : value.question.trim(),
    unsupportedRequests: deduplicatedUnsupported,
  };
}

function parseAssistantTurnResponse(content, capabilityManifest) {
  let parsed;
  try {
    parsed = JSON.parse(stripJsonCodeFence(content));
  } catch (error) {
    if (error instanceof NimWorkPlannerError) throw error;
    throw plannerError('invalid_model_response', 'AI assistant returned malformed JSON.', 502, error);
  }
  return validateAssistantTurnResponse(parsed, capabilityManifest);
}

function attachmentExtension(name) {
  const parts = String(name).toLowerCase().split('.');
  return parts.length > 1 ? parts.pop() : '';
}

function attachmentMatchesConstraint(attachment, constraint) {
  const mimeType = attachment.mimeType.toLowerCase();
  const mimeMatches = constraint.mimeTypes.some(expected => (
    expected.endsWith('/*') ? mimeType.startsWith(expected.slice(0, -1)) : mimeType === expected
  ));
  return mimeMatches || constraint.extensions.includes(attachmentExtension(attachment.name));
}

function inputClarificationForPlan(plan, input) {
  const firstStep = plan?.steps?.[0];
  if (!firstStep) return null;
  const capability = input.capabilityManifest.capabilities.find(candidate => candidate.id === firstStep.tool);
  const constraint = capability?.acceptedInputs?.[0];
  if (!capability || !constraint) return null;

  const matching = input.attachments.filter(attachment => attachmentMatchesConstraint(attachment, constraint));
  const tooFew = matching.length < constraint.minCount;
  const tooMany = constraint.maxCount !== null && matching.length > constraint.maxCount;
  const hasMismatched = input.attachments.length > 0 && matching.length !== input.attachments.length;
  if (!tooFew && !tooMany && !hasMismatched) return null;

  const formats = constraint.extensions.length > 0
    ? constraint.extensions.map(extension => extension.toUpperCase()).join(', ')
    : constraint.mimeTypes.join(', ');
  const countText = constraint.maxCount === null
    ? `${constraint.minCount}개 이상`
    : constraint.minCount === constraint.maxCount
      ? `${constraint.minCount}개`
      : `${constraint.minCount}~${constraint.maxCount}개`;
  return `${capability.title} 작업을 시작하려면 ${formats || '지원 형식'} 파일을 ${countText} 첨부해 주세요.`;
}

function isCapabilityInformationQuestion(input) {
  const latest = input.messages.at(-1)?.content?.trim().toLowerCase() || '';
  return /(이 앱|가니\s*플로우|gani\s*flow).*(무엇|뭐|어떤).*(할 수|기능|지원)/.test(latest)
    || /(이 앱|가니\s*플로우|gani\s*flow).*(기능|작업).*(알려|소개)/.test(latest)
    || /(어떤|무슨).*(기능|작업).*(지원|제공|가능|할 수)/.test(latest)
    || /(지원|제공).*(기능|작업).*(알려|뭐|무엇|어떤)/.test(latest)
    || /what can (this|the) app do|what (features|tasks).*(support|provide)|supported (features|tasks)/.test(latest);
}

function capabilityInformationTurn(input) {
  const titles = input.capabilityManifest.capabilities
    .filter(capability => capability.executionMode !== 'unsupported')
    .map(capability => capability.title);
  const visibleTitles = titles.slice(0, 12);
  const remainingText = titles.length > visibleTitles.length
    ? ` 외 ${titles.length - visibleTitles.length}개`
    : '';
  return {
    assistantMessage: `현재 등록된 기능은 ${visibleTitles.join(', ')}${remainingText}입니다. 기능에 따라 대화에서 자동 실행하거나 기존 편집 화면에서 직접 확인·선택할 수 있습니다.`,
    plan: null,
    needsClarification: false,
    question: null,
    unsupportedRequests: [],
  };
}

function explicitPreflightTurn(input) {
  const latest = input.messages.at(-1)?.content?.trim() || '';
  if (!/(검수|검사|확인)/.test(latest)
    || /(비교|병합|분리|이어\s*붙)/.test(latest)
    || !/(모델명|모델|품번|가격|금액|숫자|규격|필수\s*문구|금지\s*문구|맞춤법|띄어쓰기|오탈자|들어갔|있는지|없는지)/.test(latest)) {
    return null;
  }
  const capability = input.capabilityManifest.capabilities
    .find(candidate => candidate.id === 'print.preflight.review' && candidate.executionMode !== 'unsupported');
  const constraint = capability?.acceptedInputs?.[0];
  if (!capability || !constraint) return null;
  const matching = input.attachments.filter(attachment => attachmentMatchesConstraint(attachment, constraint));
  if (matching.length !== 1 || input.attachments.length !== 1) return null;

  const forbidden = /(금지|없어야|들어가면\s*안|제외)/.test(latest);
  const identifiers = [...new Set(
    [...latest.matchAll(/\b[A-Z]{1,12}[-_][A-Z0-9][A-Z0-9_-]{2,}\b/g)].map(match => match[0]),
  )];
  const numbers = [...new Set(
    [...latest.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?\s*(?:원|개|%|mm|cm|kg|g)?/gi)]
      .map(match => match[0].replace(/\s+/g, '')),
  )];
  const quoted = [...new Set(
    [...latest.matchAll(/["'“”‘’]([^"'“”‘’]{2,120})["'“”‘’]/g)].map(match => match[1].trim()),
  )].filter(value => !identifiers.includes(value) && !numbers.includes(value));
  const rules = [
    ...identifiers.map((expected, index) => ({
      id: `rule_identifier_${index + 1}`,
      label: `식별값 ${expected} 확인`,
      type: forbidden ? 'forbiddenText' : 'exactValue',
      expected,
      severity: 'critical',
      matchMode: 'normalized',
    })),
    ...numbers.map((expected, index) => ({
      id: `rule_number_${index + 1}`,
      label: `숫자 ${expected} 확인`,
      type: forbidden ? 'forbiddenText' : 'number',
      expected,
      severity: 'critical',
      matchMode: 'normalized',
    })),
    ...quoted.map((expected, index) => ({
      id: `rule_text_${index + 1}`,
      label: `문구 ${index + 1} 확인`,
      type: forbidden ? 'forbiddenText' : 'requiredText',
      expected,
      severity: 'high',
      matchMode: 'normalized',
    })),
  ];
  const parameters = {
    aiReviewEnabled: /(맞춤법|띄어쓰기|오탈자|의미)/.test(latest),
  };
  if (rules.length > 0) {
    parameters.profileJson = JSON.stringify({
      schemaVersion: 1,
      id: 'profile_conversation_request',
      name: '대화에서 만든 제작 검수 기준',
      rules,
    });
  }
  return {
    assistantMessage: rules.length > 0
      ? '말씀하신 값으로 인쇄물 제작 검수 기준을 만들었습니다. 기본 규칙 검사를 먼저 실행하고, 결과는 직접 사전검수 화면에서도 확인할 수 있습니다.'
      : '비교 기준 없이 문서 자체의 오타·띄어쓰기와 기본 이상 항목을 먼저 검수하겠습니다. 필요하면 사전검수 화면에서 기준 자료를 추가할 수 있습니다.',
    plan: {
      version: 1,
      summary: '인쇄물 제작 사전검수',
      steps: [{ tool: 'print.preflight.review', parameters, dependsOn: [] }],
      warnings: [],
      needsClarification: false,
      question: null,
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: [],
  };
}

function finalizeAssistantTurnResponse(turn, input) {
  if (isCapabilityInformationQuestion(input)) return capabilityInformationTurn(input);
  const explicitPreflight = explicitPreflightTurn(input);
  if (explicitPreflight && (turn.needsClarification
    || !turn.plan
    || turn.plan.steps[0]?.tool !== 'print.preflight.review')) return explicitPreflight;
  const clarification = inputClarificationForPlan(turn.plan, input);
  if (clarification) {
    return {
      assistantMessage: clarification,
      plan: null,
      needsClarification: true,
      question: clarification,
      unsupportedRequests: turn.unsupportedRequests,
    };
  }

  const placeholderMessages = new Set([
    '자연스러운 한국어 응답',
    '사용자의 실제 요청과 계획을 요약한 한국어 문장',
  ]);
  if (!placeholderMessages.has(turn.assistantMessage)) return turn;
  const assistantMessage = turn.needsClarification
    ? turn.question
    : turn.plan
      ? `${turn.plan.summary} 작업 계획을 준비했습니다.`
      : '요청 내용을 확인했습니다. 현재 자동으로 실행할 수 있는 작업은 없습니다.';
  return { ...turn, assistantMessage };
}

function buildAssistantTurnMessages(input) {
  const schema = {
    assistantMessage: '사용자의 실제 요청과 계획을 요약한 한국어 문장',
    plan: {
      version: 1,
      summary: '지원되는 작업 요약',
      steps: [{ tool: '매니페스트에 있는 id', parameters: {}, dependsOn: [] }],
      warnings: [],
    },
    needsClarification: false,
    question: null,
    unsupportedRequests: [{
      description: '미지원 요청', requestedCapabilityId: null, reason: '지원하지 않는 이유',
    }],
  };
  return [
    {
      role: 'system',
      content: [
        '당신은 GANI FLOW의 한국어 작업 상담자이자 계획기입니다.',
        '응답은 정확히 하나의 JSON 객체만 반환하고 설명 문장을 JSON 밖에 써서는 안 됩니다.',
        `정확한 형식: ${JSON.stringify(schema)}.`,
        'plan이 없으면 null을 사용하세요. plan은 1~4개의 지원되는 단계만 포함합니다.',
        '각 dependsOn은 현재 단계보다 앞선 0부터 시작하는 단계 index의 배열입니다.',
        'dependency는 앞 단계의 canChainTo에 현재 capability가 있고, 앞 단계 outputTypes와 현재 단계 acceptedInputs.kinds가 호환될 때만 지정하세요.',
        '단계는 아래 capability manifest의 id와 parameter만 사용하세요. 없는 기능을 있다고 말하거나 도구를 만들지 마세요.',
        '미지원 요청은 unsupportedRequests에 분리하고, 독립적으로 실행 가능한 지원 단계는 plan에 남기세요.',
        '미지원 결과에 의존하는 후속 단계는 plan에 넣지 마세요.',
        '앱의 지원 기능을 묻는 정보 질문에는 plan 없이 assistantMessage로 답하고 needsClarification은 false, question은 null, unsupportedRequests는 빈 배열로 두세요.',
        '필수 정보가 부족하면 needsClarification을 true로 하고, question에 한 가지 질문만 적고, plan은 null로 하세요.',
        '첨부 파일 수와 형식이 첫 단계의 acceptedInputs 조건을 충족하지 않으면 반드시 확인 질문을 하세요.',
        'PDF에서 특정 문구, 모델명, 가격, 숫자, 금지 문구가 맞는지 검수해 달라는 요청은 print.preflight.review를 사용하세요.',
        '사용자가 확인할 값이나 문구를 이미 제시했다면 profileJson에 schemaVersion 1, profile id/name, 해당 requiredText/exactValue/number/forbiddenText 규칙을 JSON 문자열로 넣고 다시 묻지 마세요.',
        '검수 기준을 전혀 제시하지 않은 일반적인 제작 검수 요청은 print.preflight.review 단계를 profileJson 없이 제안하세요. 이 기능은 기존 사전검수 화면에서 기준을 입력한 뒤 대화를 재개하는 hybrid 기능입니다.',
        '예: "이 PDF에서 모델명 LE-0210500과 가격 19,500원이 들어갔는지 검수해줘"는 print.preflight.review 한 단계이며, profileJson에는 LE-0210500 exactValue 규칙과 19,500원 number 규칙을 포함합니다.',
        '예시 스키마의 문구를 assistantMessage에 그대로 복사하지 마세요.',
        '실행을 약속하지 말고 계획을 제안하세요. 파일 내용, Blob, 파일 경로, API 키를 요청하거나 추론하지 마세요.',
        `Capability manifest: ${JSON.stringify(input.capabilityManifest)}`,
        `현재 첨부 파일 메타데이터: ${JSON.stringify(input.attachments)}`,
      ].join(' '),
    },
    ...input.messages,
  ];
}

async function requestNimAssistantTurn(input, options = {}) {
  const validatedInput = validateAssistantTurnInput(input);
  if (isCapabilityInformationQuestion(validatedInput)) {
    return capabilityInformationTurn(validatedInput);
  }
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs;
  if (typeof fetchImpl !== 'function') throw plannerError('planner_unavailable', 'AI planner is unavailable.', 503);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('timeoutMs must be a positive finite number.');
  const config = resolveNimConfig(env);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  try {
    let response;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        response = await fetchImpl(config.endpoint, {
          method: 'POST',
          headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: config.model,
            messages: buildAssistantTurnMessages(validatedInput),
            temperature: 0.1,
            max_tokens: 1200,
          }),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) throw plannerError('planner_timeout', 'AI planner timed out.', 504, error);
        throw plannerError('planner_unavailable', 'AI planner is unavailable.', 502, error);
      }
      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt === 0) continue;
      break;
    }
    if (!response || !response.ok) throw plannerError('planner_upstream_error', 'AI planner request failed.', 502);
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      throw plannerError('invalid_model_response', 'AI assistant returned an invalid response.', 502, error);
    }
    const turn = parseAssistantTurnResponse(
      payload?.choices?.[0]?.message?.content,
      validatedInput.capabilityManifest,
    );
    return finalizeAssistantTurnResponse(turn, validatedInput);
  } finally {
    clearTimeout(timeout);
  }
}

function buildMessages(input) {
  const schema = {
    version: 1,
    summary: 'short summary',
    steps: [{ tool: 'one allowed tool', parameters: { optionName: 'scalar value only' } }],
    warnings: ['warning text'],
    needsClarification: false,
    question: null,
  };
  return [
    {
      role: 'system',
      content: [
        'You are a work planner for a PDF, image, HTML, GIF, and video utility.',
        `Use only these tool identifiers: ${ALLOWED_TOOLS.join(', ')}.`,
        'Return exactly one JSON object and no prose.',
        `The exact shape is ${JSON.stringify(schema)}.`,
        'Understand Korean work requests as well as English requests.',
        'Always return 1 to 4 steps, including when needsClarification is true. Never return an empty steps array.',
        'Each parameters object may contain only null, string, finite number, or boolean values.',
        'Never return tab, icon, or path fields or parameters. Do not add fields to the schema.',
        'Do not ask for clarification when the requested operation, order, and required numeric settings are already clear.',
        'If essential information is missing, set needsClarification to true, provide one question, and still include the best matching tentative step.',
        'Example: "이미지 6개를 가로 860px로 맞춘 다음 세로로 이어 붙여줘" means steps image.resize with width 860, then image.stitch with direction "vertical" and width 860.',
        'Example: "PDF 파일 3개를 순서대로 하나로 병합해줘" means one pdf.merge step with an empty parameters object.',
        'Example: "이 PDF에서 모델명 LE-0210500과 가격 19,500원이 들어갔는지 검수해줘" means one print.preflight.review step. Put a schemaVersion 1 InspectionProfile JSON string in profileJson with exactValue and number rules, and do not ask again for values already present in the request.',
      ].join(' '),
    },
    {
      role: 'user',
      content: JSON.stringify(input),
    },
  ];
}

function resolveNimConfig(env) {
  const apiKey = typeof env.NVIDIA_NIM_API_KEY === 'string' ? env.NVIDIA_NIM_API_KEY.trim() : '';
  const model = typeof env.NVIDIA_NIM_MODEL === 'string' ? env.NVIDIA_NIM_MODEL.trim() : '';
  const configuredBaseUrl = typeof env.NVIDIA_NIM_BASE_URL === 'string'
    ? env.NVIDIA_NIM_BASE_URL.trim()
    : '';

  if (!apiKey || !model) {
    throw plannerError('planner_not_configured', 'AI planner is not configured.', 503);
  }

  let baseUrl;
  try {
    baseUrl = new URL(configuredBaseUrl || DEFAULT_NIM_BASE_URL);
  } catch (error) {
    throw plannerError('planner_not_configured', 'AI planner is not configured.', 503, error);
  }
  if (!['https:', 'http:'].includes(baseUrl.protocol)) {
    throw plannerError('planner_not_configured', 'AI planner is not configured.', 503);
  }

  return {
    apiKey,
    model,
    endpoint: `${baseUrl.toString().replace(/\/+$/, '')}/chat/completions`,
  };
}

async function requestNimWorkPlan(input, options = {}) {
  const validatedInput = validatePlanningInput(input);
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs;

  if (typeof fetchImpl !== 'function') {
    throw plannerError('planner_unavailable', 'AI planner is unavailable.', 503);
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError('timeoutMs must be a positive finite number.');
  }

  const config = resolveNimConfig(env);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();

  try {
    let response;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        response = await fetchImpl(config.endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: config.model,
            messages: buildMessages(validatedInput),
            temperature: 0.1,
            max_tokens: 600,
          }),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          throw plannerError('planner_timeout', 'AI planner timed out.', 504, error);
        }
        throw plannerError('planner_unavailable', 'AI planner is unavailable.', 502, error);
      }

      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt === 0) continue;
      break;
    }

    if (!response || !response.ok) {
      throw plannerError('planner_upstream_error', 'AI planner request failed.', 502);
    }

    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      throw plannerError('invalid_model_response', 'AI planner returned an invalid response.', 502, error);
    }
    const content = payload?.choices?.[0]?.message?.content;
    return parseWorkPlanResponse(content);
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  ALLOWED_TOOLS,
  DEFAULT_NIM_BASE_URL,
  DEFAULT_TIMEOUT_MS,
  MAX_COMMAND_LENGTH,
  MAX_FILES,
  MAX_CONVERSATION_MESSAGES,
  NimWorkPlannerError,
  parseAssistantTurnResponse,
  finalizeAssistantTurnResponse,
  parseWorkPlanResponse,
  requestNimAssistantTurn,
  requestNimWorkPlan,
  stripJsonCodeFence,
  validateAssistantTurnInput,
  validateAssistantTurnResponse,
  validateCapabilityManifest,
  validatePlanningInput,
  validateWorkPlan,
};
