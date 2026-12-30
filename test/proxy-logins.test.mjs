import { strict as assert } from 'node:assert';
import test from 'node:test';
import { loginConflicts, loginHash, proxyOrigin, routeSignature, staleOrigins } from '../src/lib/proxy-logins.js';

const GW = 'http://proxy.crawlhub.ai:8000';
const resi = (id, cc) => ({ id, protocol: 'http', host: 'proxy.crawlhub.ai', port: 8000, username: `crh_x__cc_${cc}`, password: 'pw' });
const us = resi('us', 'us');
const de = resi('de', 'de');
const base = { mode: 'direct', activeProfileId: '', activeTransientProfile: null, profiles: [us, de], rules: [], fallbackProfileId: 'DIRECT' };
const fixed = (id) => ({ ...base, mode: 'fixed', activeProfileId: id });
const used = { [GW]: { login: await loginHash(us), since: 1 } };

test('proxy origin covers HTTP and HTTPS proxies, IPv6 and default ports, and skips SOCKS', () => {
  assert.equal(proxyOrigin(us), GW);
  assert.equal(proxyOrigin({ protocol: 'https', host: 'p.example', port: 443 }), 'https://p.example');
  assert.equal(proxyOrigin({ protocol: 'http', host: '2001:db8::1', port: 8080 }), 'http://[2001:db8::1]:8080');
  assert.equal(proxyOrigin({ protocol: 'socks5', host: 'p.example', port: 1080 }), '');
});

test('a new login on the same server is stale; the same login, direct mode and other servers are not', async () => {
  assert.deepEqual(await staleOrigins(fixed('de'), used), [GW]);
  assert.deepEqual(await staleOrigins(fixed('us'), used), []);
  assert.deepEqual(await staleOrigins(base, used), []);
  assert.deepEqual(await staleOrigins(fixed('de'), { 'http://other.example:1': { login: 'x', since: 1 } }), []);
});

test('a profile without a login on the same server makes the remembered login stale', async () => {
  const open = { ...us, id: 'open', username: '', password: '' };
  assert.deepEqual(await staleOrigins({ ...fixed('open'), profiles: [us, open] }, used), [GW]);
});

test('the record holds a hash, not the login', async () => {
  assert.match(await loginHash(us), /^[0-9a-f]{64}$/);
});

test('rules with two logins on one server are reported, disabled rules are not', () => {
  const rules = [{ id: '1', pattern: 'a.com', profileId: 'us', enabled: true }, { id: '2', pattern: 'b.com', profileId: 'de', enabled: true }];
  assert.deepEqual(loginConflicts({ ...base, mode: 'rules', rules }), ['proxy.crawlhub.ai:8000']);
  assert.deepEqual(loginConflicts({ ...base, mode: 'rules', rules: [rules[0], { ...rules[1], enabled: false }] }), []);
  assert.deepEqual(loginConflicts({ ...base, mode: 'rules', rules: [rules[0]], fallbackProfileId: 'de' }), ['proxy.crawlhub.ai:8000']);
});

test('the route changes with mode or login, not with an unrelated edit', () => {
  assert.notEqual(routeSignature(fixed('us')), routeSignature(fixed('de')));
  assert.notEqual(routeSignature(fixed('us')), routeSignature(base));
  assert.equal(routeSignature(fixed('us')), routeSignature({ ...fixed('us'), webrtcProtection: false }));
});
