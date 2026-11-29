import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { browserScopes, webClient } from '../scripts/local-v1-keycloak.mjs';

async function verifyLocalLogin(issuer, origin, client) {
  const user = JSON.parse(await readFile(new URL('../.local/keycloak-test-user.json', import.meta.url)));
  const protocol = issuer + '/protocol/openid-connect';
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(24).toString('base64url');
  const redirect = origin + '/auth/callback';
  const query = new URLSearchParams({
    client_id: client, redirect_uri: redirect, response_type: 'code', scope: 'openid profile email ' + browserScopes.join(' '),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', state,
  });
  const form = await fetch(protocol + '/auth?' + query, { redirect: 'error' });
  assert.equal(form.status, 200);
  const html = await form.text();
  const action = html.match(/<form\b[^>]*\bid="kc-form-login"[^>]*>/)?.[0].match(/\baction="([^"]+)"/)?.[1];
  assert.ok(action, 'Keycloak presented its sign-in form');
  const login = new URL(action.replaceAll('&amp;', '&'));
  assert.equal(login.origin, new URL(issuer).origin);
  const auth = await fetch(login, {
    method: 'POST', redirect: 'manual',
    headers: { Cookie: form.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ') },
    body: new URLSearchParams({ username: user.username, password: user.password, credentialId: '' }),
  });
  assert.equal(auth.status, 302);
  const callback = new URL(auth.headers.get('Location'));
  assert.equal(callback.origin + callback.pathname, redirect);
  assert.equal(callback.searchParams.get('state'), state);
  const code = callback.searchParams.get('code');
  assert.ok(code);
  const token = await fetch(protocol + '/token', {
    method: 'POST', body: new URLSearchParams({
      client_id: client, redirect_uri: redirect, grant_type: 'authorization_code', code, code_verifier: verifier,
    }),
  });
  assert.equal(token.status, 200);
  const { access_token: bearer } = await token.json();
  const claims = JSON.parse(Buffer.from(bearer.split('.')[1], 'base64url').toString('utf8'));
  assert.ok(claims.tenant_id);
  assert.ok(claims.scope.split(' ').includes('analytics:funnel:read'));
  assert.ok(!claims.scope.split(' ').some(scope => /ingest|:deliver|discovery:|recommendations:write/.test(scope)));

  assert.equal((await fetch(origin + '/sign-in')).status, 200);
  const profile = origin + '/api/profile/v1/profile/items';
  assert.equal((await fetch(profile)).status, 401);
  const headers = { Authorization: 'Bearer ' + bearer };
  assert.equal((await fetch(profile, { headers })).status, 200);
  const analytics = origin + '/api/analytics/v1/analytics/funnel?from=2026-01-01&to=2026-01-02';
  assert.equal((await fetch(analytics, { headers })).status, 200);
  console.log('Local Web, Keycloak PKCE, isolated API scopes and Analytics verified.');
}

await verifyLocalLogin('http://localhost:8081/realms/careeros', 'http://localhost:3000', webClient);
