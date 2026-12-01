import { randomUUID } from 'node:crypto';

export const webClient = 'careeros-local-web';
export const browserScopes = ('profile:read profile:write jobs:read matching:recommendations:read ' +
  'resume:drafts:generate resume:versions:read resume:versions:write resume:versions:approve ' +
  'ats:extractions:read applications:read applications:write applications:approve analytics:funnel:read ' +
  'account:export messages:drafts:read notifications:history:read notifications:preferences:read ' +
  'notifications:telegram:read').split(' ');

export async function provisionV1(api, username) {
  const profile = await api('users/profile');
  if (!profile.attributes.some(attribute => attribute.name === 'local_tenant_id')) {
    await api('users/profile', 'PUT', { ...profile, attributes: [...profile.attributes, {
      name: 'local_tenant_id', permissions: { view: ['admin'], edit: ['admin'] },
      multivalued: false,
    }] });
  }

  const [person] = await api(`users?username=${encodeURIComponent(username)}&exact=true`);
  const attributes = person.attributes ?? {};
  if (!attributes.local_tenant_id?.length) {
    await api(`users/${person.id}`, 'PUT', {
      attributes: { ...attributes, local_tenant_id: [randomUUID()] },
    });
  }

  const scopes = await api('client-scopes');
  for (const name of browserScopes) {
    if (!scopes.some(scope => scope.name === name)) {
      await api('client-scopes', 'POST', {
        name, protocol: 'openid-connect', attributes: { 'include.in.token.scope': 'true' },
      });
    }
  }
  const representation = {
    clientId: webClient, protocol: 'openid-connect', enabled: true, publicClient: true,
    standardFlowEnabled: true, implicitFlowEnabled: false, directAccessGrantsEnabled: false,
    serviceAccountsEnabled: false, fullScopeAllowed: false,
    redirectUris: ['http://localhost:3000/auth/callback'],
    webOrigins: ['http://localhost:3000'],
    attributes: {
      'pkce.code.challenge.method': 'S256',
      'post.logout.redirect.uris': 'http://localhost:3000/sign-in',
    },
    protocolMappers: [
      { name: 'careeros-api-audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper',
        config: { 'included.client.audience': 'careeros-api', 'access.token.claim': 'true', 'id.token.claim': 'false' } },
      { name: 'local-tenant', protocol: 'openid-connect', protocolMapper: 'oidc-usermodel-attribute-mapper',
        config: { 'user.attribute': 'local_tenant_id', 'claim.name': 'tenant_id', 'jsonType.label': 'String',
          'access.token.claim': 'true', 'id.token.claim': 'false', 'multivalued': 'false' } },
    ],
  };
  const clientQuery = `clients?clientId=${webClient}`;
  const [previous] = await api(clientQuery);
  if (previous) await api(`clients/${previous.id}`, 'PUT', representation);
  else await api('clients', 'POST', representation);
  const [client] = await api(clientQuery);
  const current = await api(`clients/${client.id}/default-client-scopes`);
  for (const { id, name } of await api('client-scopes')) {
    if (browserScopes.includes(name) && !current.some(scope => scope.id === id)) {
      await api(`clients/${client.id}/default-client-scopes/${id}`, 'PUT');
    }
  }
}
