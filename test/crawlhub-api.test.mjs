import { strict as assert } from 'node:assert';
import test from 'node:test';
import {
  checkCurrentExitIp,
  CrawlHubApiError,
  syncCrawlHubAccount,
  validateApiKeyFormat,
} from '../src/lib/crawlhub-api.js';

const FAKE_KEY = 'ch_mcp_' + 'A'.repeat(40);

test('validates CrawlHub API key prefix and format', () => {
  assert.equal(validateApiKeyFormat(`  ${FAKE_KEY}  `), FAKE_KEY);
  assert.throws(() => validateApiKeyFormat(''), CrawlHubApiError);
  assert.throws(() => validateApiKeyFormat('sk_live_12345678901234567890'), CrawlHubApiError);
});

test('syncs account snapshot via single 5-call JSON-RPC batch', async () => {
  let sentHeaders = null;
  let sentBody = null;

  const mockFetch = async (_url, init) => {
    sentHeaders = init.headers;
    sentBody = JSON.parse(init.body);
    return new Response(JSON.stringify([
      { jsonrpc: '2.0', id: 'profile', result: { isError: false, structuredContent: { email: 'dev@example.com', customer_code: 'CHU1234567', workspace_name: 'Acme' } } },
      { jsonrpc: '2.0', id: 'wallet', result: { isError: false, structuredContent: { balance_usd: 120.5, level: 99, services: [] } } },
      { jsonrpc: '2.0', id: 'resi_status', result: { isError: false, structuredContent: { gateway_online: true, remaining_gb: 24.5, granted_gb: 30, consumed_gb: 5.5 } } },
      { jsonrpc: '2.0', id: 'resi_creds', result: { isError: false, structuredContent: { login: 'crh_abc', password: 'secret-resi-password' } } },
      {
        jsonrpc: '2.0',
        id: 'isp',
        result: {
          isError: false,
          structuredContent: {
            subscriptions: [{
              id: 'sub-1',
              status: 'active',
              country: 'US',
              location_label: 'US East',
              auth_type: 'user',
              ip_amount: 10,
              formatted_proxies: ['203.0.113.10:8000:ispU:ispP', '203.0.113.11:8000:ispU:ispP'],
            }],
          },
        },
      },
    ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const snap = await syncCrawlHubAccount(FAKE_KEY, { fetchImpl: mockFetch });
  assert.equal(sentHeaders.Authorization, `Bearer ${FAKE_KEY}`);
  assert.equal(sentBody.length, 5);
  assert.equal(snap.profile.email, 'dev@example.com');
  assert.equal(snap.wallet.balanceUsd, 120.5);
  assert.equal(snap.residential.remainingGb, 24.5);
  assert.equal(snap.residential.hasSavedPassword, true);
  assert.equal(snap.residential.login, 'crh_abc');
  assert.equal(snap.ispSubscriptions.length, 1);
  assert.equal(snap.ispSubscriptions[0].endpoints.length, 2);
  assert.equal(snap.ispSubscriptions[0].endpoints[0].username, 'ispU');
});

test('surfaces clear error on invalid API key', async () => {
  const mockFetch = async () => new Response(JSON.stringify([
    { jsonrpc: '2.0', id: 'profile', result: { isError: true, structuredContent: { error: 'invalid_token', message: 'Invalid token.' } } },
  ]), { status: 200 });

  await assert.rejects(
    () => syncCrawlHubAccount(FAKE_KEY, { fetchImpl: mockFetch }),
    (err) => err instanceof CrawlHubApiError && err.code === 'invalid_token'
  );
});

test('checks current exit IP cleanly', async () => {
  const mockFetch = async () => new Response(JSON.stringify({
    ip: '198.51.100.77',
    country: 'Germany',
    country_code: 'DE',
    city: 'Frankfurt',
    organization_name: 'Example ISP',
    asn: 64512,
  }), { status: 200 });

  const info = await checkCurrentExitIp({ fetchImpl: mockFetch });
  assert.equal(info.ip, '198.51.100.77');
  assert.equal(info.countryCode, 'DE');
  assert.equal(info.city, 'Frankfurt');
  assert.equal(info.asn, 'AS64512');
});
