import assert from 'node:assert/strict';
import { getAssistantApiBase } from './workPlan';

assert.equal(getAssistantApiBase({
  protocol: 'http:',
  hostname: 'localhost',
  origin: 'http://localhost:3000',
} as Location), 'http://localhost:3000');

assert.equal(getAssistantApiBase({
  protocol: 'http:',
  hostname: '127.0.0.1',
  origin: 'http://127.0.0.1:18080',
} as Location), 'http://127.0.0.1:18080');

assert.equal(getAssistantApiBase({
  protocol: 'https:',
  hostname: 'example.test',
  origin: 'https://example.test',
} as Location), 'https://example.test');

assert.equal(getAssistantApiBase({
  protocol: 'file:',
  hostname: '',
  origin: 'null',
} as Location), 'http://localhost:8080');

console.log('workPlanApiBase.verify: same-origin HTTP(S) routing and Electron file fallback ok');
