import { strict as assert } from 'node:assert';
import test from 'node:test';
import vm from 'node:vm';
import {
  evaluateRoute,
  generatePacScript,
  matchesDomainPattern,
  proxyToPacDirective,
  resolveFirefoxProxyInfo,
  sanitizeDomainPattern,
} from '../src/lib/pac-generator.js';

function runPac(pacSource, url, host) {
  const sandbox = {
    shExpMatch(str, pat) {
      const re = new RegExp('^' + pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
      return re.test(str);
    },
  };
  vm.runInNewContext(pacSource, sandbox);
  return sandbox.FindProxyForURL(url, host);
}

test('domain matching covers exact, wildcard, subdomain, and local rules', () => {
  assert.equal(matchesDomainPattern('example.com', '*.example.com'), true);
  assert.equal(matchesDomainPattern('api.example.com', '*.example.com'), true);
  assert.equal(matchesDomainPattern('notexample.com', '*.example.com'), false);
  assert.equal(matchesDomainPattern('localhost', '<local>'), true);
  assert.equal(matchesDomainPattern('intranet', '<local>'), true);
  assert.equal(matchesDomainPattern('google.com', '<local>'), false);
  assert.equal(sanitizeDomainPattern('https://*.Target-Site.com/path'), '*.target-site.com');
  assert.equal(sanitizeDomainPattern('bad";alert(1)'), '');
});

test('generates valid, injection-safe PAC script matching Firefox evaluateRoute', () => {
  const usProfile = { id: 'p-us', protocol: 'http', host: 'proxy.crawlhub.ai', port: 8000, username: 'u', password: 'p' };
  const s5Profile = { id: 'p-s5', protocol: 'socks5', host: '198.51.100.5', port: 1080, username: 's5u', password: 's5p' };
  const profilesById = { 'p-us': usProfile, 'p-s5': s5Profile };
  const rules = [
    { id: 'r1', pattern: '*.target.example', profileId: 'p-us', enabled: true },
    { id: 'r2', pattern: 'socks.example', profileId: 'p-s5', enabled: true },
    { id: 'r3', pattern: 'disabled.example', profileId: 'p-us', enabled: false },
    { id: 'r4', pattern: 'direct.target.example', profileId: 'DIRECT', enabled: true },
  ];
  const bypassList = ['localhost', '127.0.0.1', 'crawlhub.ai'];

  const pac = generatePacScript({ rules, profilesById, bypassList, fallbackProfileId: 'DIRECT' });

  assert.equal(runPac(pac, 'https://crawlhub.ai/', 'crawlhub.ai'), 'DIRECT');
  assert.equal(runPac(pac, 'https://app.target.example/', 'app.target.example'), 'PROXY proxy.crawlhub.ai:8000');
  assert.equal(runPac(pac, 'https://socks.example/', 'socks.example'), 'SOCKS5 198.51.100.5:1080; SOCKS 198.51.100.5:1080');
  assert.equal(runPac(pac, 'https://disabled.example/', 'disabled.example'), 'DIRECT');
  assert.equal(runPac(pac, 'https://other.example/', 'other.example'), 'DIRECT');

  // Verify parity with Firefox evaluateRoute
  const rTarget = evaluateRoute('app.target.example', { mode: 'rules', rules, profilesById, bypassList, fallbackProfileId: 'DIRECT' });
  assert.equal(rTarget.action, 'proxy');
  assert.equal(rTarget.profile.id, 'p-us');

  const rBypass = evaluateRoute('crawlhub.ai', { mode: 'rules', rules, profilesById, bypassList, fallbackProfileId: 'p-us' });
  assert.equal(rBypass.action, 'direct');

  // Verify Firefox SOCKS5 ProxyInfo includes username, password, and proxyDNS
  const ffInfo = resolveFirefoxProxyInfo(s5Profile);
  assert.deepEqual(ffInfo, {
    type: 'socks',
    host: '198.51.100.5',
    port: 1080,
    proxyDNS: true,
    username: 's5u',
    password: 's5p',
  });
  assert.equal(proxyToPacDirective(usProfile), 'PROXY proxy.crawlhub.ai:8000');
});

test('handles prototype keys, IPv6 patterns, and adversarial wildcards safely', () => {
  const pac = generatePacScript({
    rules: [
      { id: 'r-proto', pattern: 'evil.example', profileId: 'toString', enabled: true },
      { id: 'r-proto2', pattern: 'evil2.example', profileId: '__proto__', enabled: true },
    ],
    profilesById: {},
    bypassList: ['::1'],
    fallbackProfileId: 'toString',
  });
  assert.equal(runPac(pac, 'https://evil.example/', 'evil.example'), 'DIRECT');

  const r = evaluateRoute('[::1]', { mode: 'rules', rules: [], profilesById: {}, bypassList: ['::1'], fallbackProfileId: 'toString' });
  assert.equal(r.action, 'direct');

  assert.equal(sanitizeDomainPattern('2001:db8::1'), '2001:db8::1');
  assert.equal(sanitizeDomainPattern('[::1]:8080'), '::1');
  assert.equal(sanitizeDomainPattern('example.com:443'), 'example.com');
  assert.equal(matchesDomainPattern('[::1]', '::1'), true);

  // Linear-time glob match must finish instantly even on adversarial wildcard patterns
  const t0 = Date.now();
  assert.equal(matchesDomainPattern('a'.repeat(40) + 'c', 'a*'.repeat(20) + 'b'), false);
  assert.ok(Date.now() - t0 < 50, 'globMatch must run in linear time without backtracking');
});
