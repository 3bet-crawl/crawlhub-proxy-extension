import { strict as assert } from 'node:assert';
import test from 'node:test';
import {
  buildCrawlHubResidentialProfile,
  buildCrawlHubResidentialUsername,
  buildCurlCommand,
  formatProxyColon,
  formatProxyUrl,
  parseBypassList,
  parseProxyBulk,
  parseProxyLine,
} from '../src/lib/proxy-parser.js';

test('parses URL, authority, colon, and IPv6 proxy formats', () => {
  assert.deepEqual(
    parseProxyLine('http://alice:p%40ss%3A1@proxy.crawlhub.ai:8000'),
    { protocol: 'http', host: 'proxy.crawlhub.ai', port: 8000, username: 'alice', password: 'p@ss:1' }
  );

  assert.deepEqual(
    parseProxyLine('socks5h://user1:pw@198.51.100.12:1080'),
    { protocol: 'socks5', host: '198.51.100.12', port: 1080, username: 'user1', password: 'pw' }
  );

  assert.deepEqual(
    parseProxyLine('203.0.113.10:8000:ispuser:pass:with:colon', 'https'),
    { protocol: 'https', host: '203.0.113.10', port: 8000, username: 'ispuser', password: 'pass:with:colon' }
  );

  assert.deepEqual(
    parseProxyLine('bob:secret@203.0.113.11:3128'),
    { protocol: 'http', host: '203.0.113.11', port: 3128, username: 'bob', password: 'secret' }
  );

  assert.deepEqual(
    parseProxyLine('203.0.113.12:8080', 'socks5'),
    { protocol: 'socks5', host: '203.0.113.12', port: 8080, username: '', password: '' }
  );

  assert.deepEqual(
    parseProxyLine('[2001:db8::10]:8080:u:p'),
    { protocol: 'http', host: '2001:db8::10', port: 8080, username: 'u', password: 'p' }
  );
});

test('rejects invalid ports and hosts and reports bulk line numbers', () => {
  const bulk = parseProxyBulk([
    '# comment line',
    '203.0.113.1:8000',
    'bad-host:99999',
    'http://user:pass@valid.example:8080',
    'not-a-proxy',
  ].join('\n'));

  assert.equal(bulk.items.length, 2);
  assert.equal(bulk.errors.length, 2);
  assert.equal(bulk.errors[0].line, 3);
  assert.equal(bulk.errors[1].line, 5);
});

test('formats URLs, colon format, and shell-safe cURL snippets', () => {
  const proxy = { protocol: 'http', host: 'proxy.crawlhub.ai', port: 8000, username: 'u', password: "p'1@2" };
  assert.equal(formatProxyUrl(proxy), 'http://u:p\'1%402@proxy.crawlhub.ai:8000');
  assert.equal(formatProxyColon(proxy), "proxy.crawlhub.ai:8000:u:p'1@2");
  const cmd = buildCurlCommand(proxy, 'https://example.com/a?b=1');
  assert.ok(cmd.includes("-x 'http://u:p'\\''1%402@proxy.crawlhub.ai:8000'"));
  assert.ok(cmd.includes("'https://example.com/a?b=1'"));
});

test('builds CrawlHub residential usernames matching gateway format', () => {
  assert.equal(
    buildCrawlHubResidentialUsername('crh_abc123', { country: 'US', city: 'New York', sessionId: 'job42', sessionMinutes: 30 }),
    'crh_abc123__cc_us__city_new_york__sid_job42__min_30'
  );
  assert.equal(buildCrawlHubResidentialUsername('crh_abc123', {}), 'crh_abc123');
  assert.throws(() => buildCrawlHubResidentialUsername('crh_abc123', { city: 'London' }), /country/i);
  assert.throws(() => buildCrawlHubResidentialUsername('crh_abc123', { sessionMinutes: 10 }), /session ID/i);

  const built = buildCrawlHubResidentialProfile({
    login: 'crh_test',
    password: 'pw',
    country: 'DE',
    sticky: true,
    sessionMinutes: 15,
  });
  assert.equal(built.host, 'proxy.crawlhub.ai');
  assert.equal(built.port, 8000);
  assert.match(built.username, /^crh_test__cc_de__sid_[a-z0-9]{10}__min_15$/);
});

test('sanitizes bypass lists cleanly including CIDR blocks', () => {
  const list = parseBypassList('https://crawlhub.ai/dashboard, localhost\n*.internal.corp\n10.0.0.0/8\nbad host;alert(1)\nLOCALHOST');
  assert.deepEqual(list, ['crawlhub.ai', 'localhost', '*.internal.corp', '10.0.0.0/8']);
});

test('handles @ in colon passwords, default 80/443 URL ports, and raw % in URL creds', () => {
  assert.deepEqual(
    parseProxyLine('203.0.113.10:8000:ispuser:p@ss_e2e_99'),
    { protocol: 'http', host: '203.0.113.10', port: 8000, username: 'ispuser', password: 'p@ss_e2e_99' }
  );
  assert.deepEqual(
    parseProxyLine('203.0.113.10:8000:ispuser:my@pass:1234'),
    { protocol: 'http', host: '203.0.113.10', port: 8000, username: 'ispuser', password: 'my@pass:1234' }
  );
  assert.deepEqual(
    parseProxyLine('https://u:p@proxy.example:443'),
    { protocol: 'https', host: 'proxy.example', port: 443, username: 'u', password: 'p' }
  );
  assert.deepEqual(
    parseProxyLine('http://u:p@proxy.example:80'),
    { protocol: 'http', host: 'proxy.example', port: 80, username: 'u', password: 'p' }
  );
  assert.deepEqual(
    parseProxyLine('http://u:100%pass@proxy.example:8080'),
    { protocol: 'http', host: 'proxy.example', port: 8080, username: 'u', password: '100%pass' }
  );
});

test('CrawlHub Residential reaches the gateway over TLS', () => {
  const p = buildCrawlHubResidentialProfile({ login: 'crh_x', password: 'pw', country: 'US' });
  assert.deepEqual([p.protocol, p.host, p.port], ['https', 'proxy.crawlhub.ai', 8000]);
});
