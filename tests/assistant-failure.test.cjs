// When Agent 1 cannot answer, the page says what happened and what to do, with the server's reason.
const test = require('node:test');
const assert = require('node:assert/strict');
const { assistantFailure } = require('../backend/drafting.cjs');

test('an Agent 1 failure says what happened, what to do, and the model server reason', () => {
  const starting = assistantFailure(new Error('PYTHON_HANDOFF_ERROR: Agent 1 model server was still starting when the wait ran out; try again in a minute.'));
  assert.match(starting, /did not answer in time/);
  assert.match(starting, /Details: Agent 1 model server was still starting/);
  assert.match(assistantFailure(new Error('PYTHON_TIMEOUT')), /Wait a minute, then retry/);
  const refused = assistantFailure(new Error('PYTHON_HANDOFF_ERROR: Agent 1 model returned HTTP 400: {"message":"too long"}'));
  assert.match(refused, /refused the request, so retrying will not help/);
  assert.match(refused, /Details: Agent 1 model returned HTTP 400: \{"message":"too long"\}/);
  assert.match(assistantFailure(new Error('PYTHON_HANDOFF_ERROR: Agent 1 model returned HTTP 503')), /busy or unavailable/);
  assert.match(assistantFailure(new Error('PYTHON_EXIT_1: boom')), /^The agreement assistant could not finish\. Retry this message\. Your previous draft is unchanged/);
});
