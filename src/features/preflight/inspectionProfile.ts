import {
  INSPECTION_RULE_TYPES,
  type InspectionProfile,
  type InspectionRule,
  type InspectionRuleType,
  type PreflightSeverity,
} from './preflightTypes';

const SAFE_ID = /^[A-Za-z][A-Za-z0-9._:-]{2,127}$/;
const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
const MATCH_MODES = ['exact', 'normalized', 'contains'] as const;
const EXPECTED_REQUIRED = new Set<InspectionRuleType>([
  'requiredText', 'exactValue', 'number', 'forbiddenText', 'consistency',
]);

export class InspectionProfileError extends Error {
  readonly code = 'preflight.profile_invalid';

  constructor(message: string) {
    super(message);
    this.name = 'InspectionProfileError';
  }
}

function invalid(message: string): never {
  throw new InspectionProfileError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []) {
  const allowed = new Set([...required, ...optional]);
  if (required.some(key => !Object.hasOwn(value, key))
    || Object.keys(value).some(key => !allowed.has(key))) {
    invalid('검수 프로필에 누락되었거나 허용되지 않은 필드가 있습니다.');
  }
}

function boundedString(value: unknown, label: string, maximum: number, required = true): string | undefined {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    invalid(`${label} 값이 올바르지 않습니다.`);
  }
  return value.trim();
}

function stringList(value: unknown, label: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 100) invalid(`${label} 목록이 올바르지 않습니다.`);
  const result = value.map((item, index) => boundedString(item, `${label}[${index}]`, 500)!);
  if (new Set(result).size !== result.length) invalid(`${label} 목록에 중복 값이 있습니다.`);
  return result;
}

function pageList(value: unknown): number[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length < 1 || value.length > 10_000
    || value.some(page => !Number.isInteger(page) || page < 1 || page > 100_000)
    || new Set(value).size !== value.length) {
    invalid('pageScope는 중복 없는 양의 페이지 번호 목록이어야 합니다.');
  }
  return [...value].sort((left, right) => left - right) as number[];
}

function parseRule(value: unknown, index: number): InspectionRule {
  if (!isRecord(value)) invalid(`${index + 1}번째 검수 규칙이 객체가 아닙니다.`);
  exactKeys(value, ['id', 'label', 'type', 'severity'], [
    'expected', 'aliases', 'ignoredTerms', 'pageScope', 'matchMode', 'contextTerms', 'sourceLabel',
  ]);
  const id = boundedString(value.id, `rules[${index}].id`, 128)!;
  if (!SAFE_ID.test(id)) invalid(`${id} 규칙 ID 형식이 올바르지 않습니다.`);
  if (!INSPECTION_RULE_TYPES.includes(value.type as InspectionRuleType)) {
    invalid(`${id} 규칙 종류가 지원되지 않습니다.`);
  }
  if (!SEVERITIES.includes(value.severity as PreflightSeverity)) {
    invalid(`${id} severity가 올바르지 않습니다.`);
  }
  const type = value.type as InspectionRuleType;
  const expected = boundedString(value.expected, `${id}.expected`, 2_000, false);
  if (EXPECTED_REQUIRED.has(type) && expected === undefined) {
    invalid(`${id} 규칙에는 expected 값이 필요합니다.`);
  }
  if (value.matchMode !== undefined && !MATCH_MODES.includes(value.matchMode as typeof MATCH_MODES[number])) {
    invalid(`${id} matchMode가 올바르지 않습니다.`);
  }
  return {
    id,
    label: boundedString(value.label, `${id}.label`, 200)!,
    type,
    expected,
    aliases: stringList(value.aliases, `${id}.aliases`),
    ignoredTerms: stringList(value.ignoredTerms, `${id}.ignoredTerms`),
    severity: value.severity as PreflightSeverity,
    pageScope: pageList(value.pageScope),
    matchMode: value.matchMode as InspectionRule['matchMode'],
    contextTerms: stringList(value.contextTerms, `${id}.contextTerms`),
    sourceLabel: boundedString(value.sourceLabel, `${id}.sourceLabel`, 500, false),
  };
}

export function validateInspectionProfile(value: unknown): InspectionProfile {
  if (!isRecord(value)) invalid('검수 프로필은 JSON 객체여야 합니다.');
  exactKeys(value, ['schemaVersion', 'id', 'name', 'rules']);
  if (value.schemaVersion !== 1) invalid('지원하는 검수 프로필 schemaVersion은 1입니다.');
  const id = boundedString(value.id, 'profile.id', 128)!;
  if (!SAFE_ID.test(id)) invalid('검수 프로필 ID 형식이 올바르지 않습니다.');
  if (!Array.isArray(value.rules) || value.rules.length < 1 || value.rules.length > 200) {
    invalid('검수 프로필에는 1개 이상 200개 이하의 규칙이 필요합니다.');
  }
  const rules = value.rules.map(parseRule);
  if (new Set(rules.map(rule => rule.id)).size !== rules.length) invalid('검수 규칙 ID가 중복되었습니다.');
  return { schemaVersion: 1, id, name: boundedString(value.name, 'profile.name', 200)!, rules };
}

export function parseInspectionProfileJson(profileJson: string): InspectionProfile {
  if (typeof profileJson !== 'string' || !profileJson.trim() || profileJson.length > 262_144) {
    invalid('profileJson은 1자 이상 262144자 이하의 JSON 문자열이어야 합니다.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(profileJson);
  } catch {
    invalid('profileJson을 JSON으로 해석할 수 없습니다.');
  }
  return validateInspectionProfile(parsed);
}
