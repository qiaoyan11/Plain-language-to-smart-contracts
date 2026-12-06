// Opening the app wakes a remote model server once a minute at most, never the hosted API or a loopback server.
const test = require('node:test');
const assert = require('node:assert/strict');
const { warmModels } = require('../backend/warm-models.cjs');

test('the app wakes its remote model servers when opened, at most once a minute', () => {
  const calls = [];
  const fetchImpl = (url, options) => { calls.push([url, options.headers.Authorization ?? null]); return Promise.resolve({}); };
  const env = { AGENT1_BASE_URL: 'https://team--accord-models-agent1.modal.run/v1/', AGENT1_API_KEY: 'k1',
    AGENT2_BASE_URL: 'http://127.0.0.1:8082/v1' };
  assert.deepEqual(warmModels({ env, now: 1000, fetchImpl }), ['AGENT1']);
  assert.deepEqual(calls, [['https://team--accord-models-agent1.modal.run/v1/models', 'Bearer k1']]);
  assert.deepEqual(warmModels({ env, now: 30000, fetchImpl }), []);
  assert.deepEqual(warmModels({ env, now: 70000, fetchImpl }), ['AGENT1']);
  assert.deepEqual(warmModels({ env: {}, now: 0, fetchImpl }), []);
  assert.deepEqual(warmModels({ env: { AGENT2_BASE_URL: 'https://api.openai.com/v1' }, now: 0, fetchImpl }), []);
  assert.deepEqual(warmModels({ env: { AGENT3_BASE_URL: 'https://team--accord-models-agent3.modal.run/v1', AGENT3_API_KEY: 'k3' },
    now: 0, fetchImpl }), ['AGENT3']);
  assert.deepEqual(calls.at(-1), ['https://team--accord-models-agent3.modal.run/v1/models', 'Bearer k3']);
});

test('a project page wakes only Agent 3', () => {
  const calls = [];
  const fetchImpl = url => { calls.push(url); return Promise.resolve({}); };
  const env = { AGENT1_BASE_URL: 'https://team--accord-models-agent1b.modal.run/v1',
    AGENT3_BASE_URL: 'https://team--accord-models-agent3b.modal.run/v1' };
  assert.deepEqual(warmModels({ env, now: 0, fetchImpl, prefixes: ['AGENT3'] }), ['AGENT3']);
  assert.deepEqual(calls, ['https://team--accord-models-agent3b.modal.run/v1/models']);
});
