import assert from 'node:assert/strict';
import { test } from 'node:test';
import { provision } from '../infra/events/topology.mjs';

test('provisions separate durable subscriptions and their dead-letter bindings', async () => {
  const operations = new Map();
  await provision(async (method, path, body) => operations.set(`${method} ${path}`, body), '/test');
  const ns = '%2Ftest';
  assert.equal(operations.get(`PUT exchanges/${ns}/careeros.profile`).type, 'direct');
  assert.equal(operations.get(`PUT exchanges/${ns}/careeros.job`).durable, true);

  for (const [exchange, key, queue] of [
    ['careeros.profile', 'profile.match-relevant-change.v1', 'careeros.profile.match-relevant-change.v1'],
    ['careeros.profile', 'profile.match-relevant-change.v1', 'careeros.matching.profile.v1'],
    ['careeros.job', 'job.opportunity-version-discovered.v1', 'careeros.matching.job.v1'],
  ]) {
    const deadQueue = `${queue}.dlq`;
    const settings = operations.get(`PUT queues/${ns}/${queue}`);
    assert.equal(settings.durable, true);
    assert.equal(settings.arguments['x-queue-type'], 'quorum');
    assert.equal(settings.arguments['x-dead-letter-strategy'], 'at-least-once');
    assert.equal(settings.arguments['x-dead-letter-routing-key'], deadQueue);
    assert.deepEqual(operations.get(`POST bindings/${ns}/e/${exchange}/q/${queue}`), { routing_key: key });
    const deadBinding = operations.get(`POST bindings/${ns}/e/careeros.events.dead/q/${deadQueue}`);
    assert.equal(deadBinding.routing_key, deadQueue);
    assert.equal(operations.get(`PUT queues/${ns}/${deadQueue}`).durable, true);
  }
});

test('fails closed when the broker refuses a declaration', async () => {
  let requests = 0;
  await assert.rejects(provision(async () => {
    requests++;
    throw new Error('broker refused declaration');
  }, 'careeros'), /broker refused declaration/);
  assert.equal(requests, 1);
});
