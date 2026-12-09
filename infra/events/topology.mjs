import { pathToFileURL } from 'node:url';

const deadExchange = 'careeros.events.dead';
const routes = [
  ['careeros.profile', 'profile.match-relevant-change.v1', 'careeros.profile.match-relevant-change.v1'],
  ['careeros.profile', 'profile.match-relevant-change.v1', 'careeros.matching.profile.v1'],
  ['careeros.job', 'job.opportunity-version-discovered.v1', 'careeros.matching.job.v1'],
];

export async function provision(request, vhost) {
  const namespace = encodeURIComponent(vhost);
  const exchangeDefinition = { type: 'direct', durable: true, auto_delete: false, internal: false };
  const exchangeNames = new Set([deadExchange, ...routes.map(([exchange]) => exchange)]);
  for (const exchange of exchangeNames) {
    await request('PUT', `exchanges/${namespace}/${exchange}`, exchangeDefinition);
  }

  const quorum = { 'x-queue-type': 'quorum' };
  for (const [exchange, routingKey, queue] of routes) {
    const deadQueue = `${queue}.dlq`;
    await request('PUT', `queues/${namespace}/${deadQueue}`, { durable: true, arguments: quorum });
    await request('POST', `bindings/${namespace}/e/${deadExchange}/q/${deadQueue}`, {
      routing_key: deadQueue,
    });
    await request('PUT', `queues/${namespace}/${queue}`, {
      durable: true,
      arguments: {
        ...quorum,
        'x-dead-letter-exchange': deadExchange,
        'x-dead-letter-routing-key': deadQueue,
        'x-overflow': 'reject-publish',
        'x-dead-letter-strategy': 'at-least-once',
      },
    });
    await request('POST', `bindings/${namespace}/e/${exchange}/q/${queue}`, {
      routing_key: routingKey,
    });
  }
}

async function main() {
  const { RABBITMQ_MANAGEMENT_URL, RABBITMQ_VHOST, RABBITMQ_USERNAME, RABBITMQ_PASSWORD } = process.env;
  if (!RABBITMQ_MANAGEMENT_URL || !RABBITMQ_VHOST || !RABBITMQ_USERNAME || !RABBITMQ_PASSWORD) {
    throw new Error('RabbitMQ management configuration is incomplete.');
  }
  const base = new URL('/api/', RABBITMQ_MANAGEMENT_URL);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) {
    throw new Error('RabbitMQ management URL must use HTTP or HTTPS without credentials.');
  }
  const authorization = `Basic ${Buffer.from(`${RABBITMQ_USERNAME}:${RABBITMQ_PASSWORD}`).toString('base64')}`;
  await provision(async (method, path, body) => {
    const response = await fetch(new URL(path, base), {
      method,
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`RabbitMQ refused ${method} ${path} (${response.status}).`);
    await response.body?.cancel();
  }, RABBITMQ_VHOST);
  console.log('CareerOS event topology ready.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
