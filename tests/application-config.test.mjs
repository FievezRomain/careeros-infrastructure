import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const apiFactories = {
  identity: 'careeros_identity.adapters.http:create_app',
  profile: 'careeros_profile.adapters.http:create_app',
  job: 'careeros_job.bootstrap:create_application',
  matching: 'careeros_matching.adapters.http:create_app',
  resume: 'careeros_resume.bootstrap:create',
  ats: 'careeros_ats.bootstrap:create',
  application: 'careeros_application.bootstrap:create',
  communication: 'careeros_communication.bootstrap:create',
  analytics: 'careeros_analytics.bootstrap:create',
  'ai-gateway': 'careeros_ai_gateway.adapters.http:create_app',
};
const fixtureVariables = [
  'PROFILE_DB_PASSWORD',
  'JOB_DB_PASSWORD',
  'MATCHING_DB_PASSWORD',
  'RESUME_DB_PASSWORD',
  'APPLICATION_DB_PASSWORD',
  'COMMUNICATION_DB_PASSWORD',
  'ANALYTICS_DB_PASSWORD',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY',
];

function renderCompose(extraArgs, bindHost) {
  const fixture = Object.fromEntries(
    fixtureVariables.map((name) => [name, 'ci-only-placeholder']),
  );
  const output = execFileSync('docker', [
    'compose',
    '-f', 'infra/application/compose.local.yml',
    ...extraArgs,
    'config', '--format', 'json',
  ], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    encoding: 'utf8',
    env: { ...process.env, ...fixture, CAREEROS_API_BIND_HOST: bindHost },
  });
  return JSON.parse(output).services;
}

for (const { mode, args, imageMode, bindOverride, expectedBindHost } of [
  { mode: 'source builds', args: [], imageMode: false, bindOverride: '', expectedBindHost: '127.0.0.1' },
  {
    mode: 'published images',
    args: [
      '--env-file', 'infra/application/images.env.example',
      '-f', 'infra/application/compose.images.yml',
    ],
    imageMode: true,
    bindOverride: '0.0.0.0',
    expectedBindHost: '0.0.0.0',
  },
]) {
  test(`Compose supplies startup commands for ${mode}`, () => {
    const services = renderCompose(args, bindOverride);
    assert.deepEqual(services.web.command, ['nginx', '-g', 'daemon off;']);
    assert.equal(Boolean(services.web.build), !imageMode);
    for (const [name, factory] of Object.entries(apiFactories)) {
      const service = services[name];
      assert.deepEqual(service.command, ['uvicorn', '--factory', '--no-access-log', factory], name);
      assert.deepEqual(service.entrypoint, [], name);
      assert.equal(service.environment.UVICORN_HOST, expectedBindHost, name);
      assert.equal(Boolean(service.build), !imageMode, name);
    }
  });
}
