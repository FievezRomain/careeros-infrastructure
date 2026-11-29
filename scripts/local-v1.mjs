import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { webClient } from './local-v1-keycloak.mjs';

const infra = fileURLToPath(new URL('../', import.meta.url));
const workspace = fileURLToPath(new URL('../../', import.meta.url));
const web = join(workspace, 'apps', 'web');
const python = process.env.CAREEROS_LOCAL_PYTHON ?? 'python';
const windows = process.platform === 'win32';
const webOrigin = 'http://localhost:3000';
const issuer = 'http://localhost:8081/realms/careeros';
const system = new Set(['path', 'pathext', 'systemroot', 'windir', 'comspec', 'userprofile', 'home', 'temp', 'tmp', 'tmpdir', 'ld_library_path']);
const localEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => system.has(name.toLowerCase())));
const entrypoints = {
  identity: 'identity.adapters.http:create_app',
  profile: 'profile.adapters.http:create_app',
  job: 'job.bootstrap:create_application',
  matching: 'matching.adapters.http:create_app',
  resume: 'resume.bootstrap:create',
  ats: 'ats.bootstrap:create',
  application: 'application.bootstrap:create',
  communication: 'communication.bootstrap:create',
  analytics: 'analytics.bootstrap:create',
  gateway: 'ai_gateway.adapters.http:create_app',
};
const roles = Object.keys(entrypoints);
const ports = Object.fromEntries(roles.map((role, index) => [role, 8110 + index]));
const url = role => 'http://127.0.0.1:' + ports[role];
const project = role => join(workspace, 'services', role === 'gateway' ? 'ai-gateway' : role + '-service');
const interpreter = role => join(project(role), '.venv', ...(windows ? ['Scripts', 'python.exe'] : ['bin', 'python']));

async function run(command, args, cwd, env = localEnv) {
  const child = spawn(command, args, { cwd, env, stdio: 'inherit', windowsHide: true });
  const [code] = await once(child, 'exit');
  if (code !== 0) throw new Error(command + ' failed with exit ' + code);
}

async function install() {
  for (const role of roles) {
    await run(python, ['-m', 'uv', 'sync', '--locked', '--all-groups'], project(role), process.env);
  }
  const [command, ...args] = windows ? ['cmd.exe', '/d', '/c', 'npm', 'ci'] : ['npm', 'ci'];
  await run(command, args, web, process.env);
}

function compose(group, ...args) {
  const root = join(infra, 'infra', group);
  return run('docker', ['compose', '--env-file', join(root, '.env'), '-f', join(root, 'compose.local.yml'), ...args], infra);
}

async function waitFor(address) {
  const end = Date.now() + 120_000;
  while (Date.now() < end) {
    try {
      const response = await fetch(address, { signal: AbortSignal.timeout(1500) });
      await response.body?.cancel();
      if (response.ok) return;
    } catch {
      // The container may still be initializing.
    }
    await delay(750);
  }
  throw new Error('Timed out waiting for ' + address);
}

async function settings() {
  const lines = (await readFile(join(infra, 'infra', 'dependencies', '.env'), 'utf8')).split(/\r?\n/);
  const raw = Object.fromEntries(lines.filter(line => line.includes('=') && !line.startsWith('#'))
    .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  const database = role =>
    'postgresql+psycopg://' + role + '_service:' + encodeURIComponent(raw[role.toUpperCase() + '_DB_PASSWORD']) +
    '@127.0.0.1:5432/careeros_' + role;
  return {
    identity: { APP_ENV: 'development', LOG_LEVEL: 'warning' },
    profile: { APP_ENV: 'development', LOG_LEVEL: 'warning', DATABASE_URL: database('profile') },
    job: { APP_ENV: 'development', LOG_LEVEL: 'warning', DATABASE_URL: database('job') },
    matching: { LOG_LEVEL: 'warning', MATCHING_DATABASE_URL: database('matching') },
    resume: {
      RESUME_DATABASE_URL: database('resume'), PROFILE_API_BASE_URL: url('profile'),
      JOB_API_BASE_URL: url('job'), MATCHING_API_BASE_URL: url('matching'),
      RESUME_S3_BUCKET: 'careeros-resumes', RESUME_S3_ENDPOINT: 'http://127.0.0.1:8333',
      AWS_ACCESS_KEY_ID: raw.S3_ACCESS_KEY, AWS_SECRET_ACCESS_KEY: raw.S3_SECRET_KEY,
      AWS_EC2_METADATA_DISABLED: 'true',
    },
    ats: { RESUME_API_BASE_URL: url('resume'), MATCHING_API_BASE_URL: url('matching') },
    application: { APPLICATION_DATABASE_URL: database('application'), JOB_API_BASE_URL: url('job'),
      RESUME_API_BASE_URL: url('resume') },
    communication: { COMMUNICATION_DATABASE_URL: database('communication'), MATCHING_API_BASE_URL: url('matching') },
    analytics: { ANALYTICS_DATABASE_URL: database('analytics') },
    gateway: { APP_ENV: 'development', LOG_LEVEL: 'warning' },
  };
}

function startService(role, config, directory, children) {
  const child = spawn(interpreter(role), [join(infra, 'scripts', 'local-v1-service.py'),
    'careeros_' + entrypoints[role], String(ports[role])], {
    cwd: directory, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...localEnv, PYTHONUTF8: '1', PYTHONNOUSERSITE: '1', OIDC_ISSUER: issuer, OIDC_AUDIENCE: 'careeros-api',
      OIDC_JWKS_URL: issuer + '/protocol/openid-connect/certs', ...config },
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  children.push({ child, closed, role });
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    const finish = (callback, value) => {
      clearTimeout(timer);
      lines.close();
      callback(value);
    };
    const timer = setTimeout(() => finish(reject, new Error(role + ' did not become ready')), 120_000);
    child.once('error', error => finish(reject, error));
    child.stdin.on('error', error => finish(reject, error));
    void closed.then(code => finish(reject, new Error(role + ' exited with ' + code)));
    lines.on('line', line => {
      if (line === 'local-v1-ready') finish(resolve);
    });
  });
}

async function startWeb(directory) {
  const filename = createRequire(join(web, 'package.json')).resolve('vite');
  const { createServer } = await import(pathToFileURL(filename).href);
  const routes = { profile: 'profile', jobs: 'job', matching: 'matching', resume: 'resume',
    ats: 'ats', applications: 'application', analytics: 'analytics' };
  const proxy = Object.fromEntries(Object.entries(routes).map(([prefix, role]) => [
    '/api/' + prefix, { target: url(role), rewrite: path => path.slice(('/api/' + prefix).length) },
  ]));
  for (const [prefix, role] of Object.entries(routes)) {
    process.env['VITE_' + role.toUpperCase() + '_API_BASE_URL'] = webOrigin + '/api/' + prefix;
  }
  Object.assign(process.env, {
    VITE_OIDC_AUTHORITY: issuer, VITE_OIDC_CLIENT_ID: webClient,
    VITE_OIDC_REDIRECT_URI: webOrigin + '/auth/callback',
    VITE_OIDC_POST_LOGOUT_REDIRECT_URI: webOrigin + '/sign-in',
  });
  const server = await createServer({ root: web, envDir: directory,
    server: { host: 'localhost', port: 3000, strictPort: true, proxy } });
  try {
    await server.listen();
    return server;
  } catch (error) {
    await server.close();
    throw error;
  }
}

async function start(smoke) {
  for (const role of roles) {
    if (!existsSync(interpreter(role))) throw new Error('Run local-v1.mjs install after initializing the workspace submodules.');
  }
  if (!existsSync(join(web, 'node_modules', 'vite'))) throw new Error('Run local-v1.mjs install first.');
  const directory = await mkdtemp(join(tmpdir(), 'careeros-local-v1-'));
  const children = [];
  let server;
  let onStop;
  const stop = new Promise(resolve => { onStop = resolve; });
  process.on('SIGINT', onStop);
  process.on('SIGTERM', onStop);
  try {
    await run(interpreter('identity'), ['scripts/bootstrap_local.py'], infra);
    await compose('dependencies', 'up', '-d', '--wait', '--wait-timeout', '180');
    await compose('keycloak', 'up', '-d', '--wait', '--wait-timeout', '180');
    await waitFor(issuer + '/.well-known/openid-configuration');
    await run(process.execPath, ['scripts/provision-local-keycloak.mjs', '--v1'], infra);
    const configs = await settings();
    await Promise.all(roles.map(role => startService(role, configs[role], directory, children)));
    server = await startWeb(directory);
    console.log('CareerOS is ready at ' + webOrigin + ' · credentials: infrastructure/.local/keycloak-test-user.json');
    if (smoke) {
      const { verifyLocalLogin } = await import('../tests/local-v1-auth.mjs');
      await verifyLocalLogin(issuer, webOrigin, webClient);
    } else {
      await Promise.race([stop, ...children.map(({ closed, role }) => closed.then(code => {
        throw new Error(role + ' exited with ' + code);
      }))]);
    }
  } finally {
    process.off('SIGINT', onStop);
    process.off('SIGTERM', onStop);
    for (const { child } of children) if (!child.stdin.destroyed) child.stdin.end();
    await Promise.all(children.map(async ({ child, closed }) => {
      if (!await Promise.race([closed.then(() => true), delay(5000, false, { ref: false })])) child.kill();
      await closed;
    }));
    await server?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}

try {
  const task = process.argv[2];
  if (task === 'install') await install();
  else if (task === 'start' || task === 'smoke') await start(task === 'smoke');
  else if (task === 'verify') {
    await start(true);
    const acceptance = join(workspace, 'acceptance-tests');
    await run(process.execPath, ['--test', 'tests/v1-journey.acceptance.mjs'], acceptance);
    await run(process.execPath, ['tests/application-follow-up.mjs'], acceptance);
    await run(process.execPath, ['tests/telegram-workflow.mjs'], acceptance);
  } else throw new Error('Usage: node infrastructure/scripts/local-v1.mjs install|start|smoke|verify');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
