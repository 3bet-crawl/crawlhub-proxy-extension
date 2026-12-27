import { CRAWLHUB_IP_ENDPOINT, CRAWLHUB_MCP_ENDPOINT } from './constants.js';
import { parseProxyLine } from './proxy-parser.js';

export class CrawlHubApiError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function validateApiKeyFormat(rawKey) {
  const key = String(rawKey || '').trim();
  if (!key) throw new CrawlHubApiError('missing_key', 'Enter your CrawlHub API key (ch_mcp_...).');
  if (!key.startsWith('ch_mcp_') || key.length < 24 || /\s/.test(key)) {
    throw new CrawlHubApiError('invalid_key_format', 'API keys start with ch_mcp_. Create one in Dashboard -> API keys.');
  }
  return key;
}

async function postMcp(payload, { apiKey = '', endpoint = CRAWLHUB_MCP_ENDPOINT, fetchImpl = globalThis.fetch } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let res;
  try {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new CrawlHubApiError('timeout', 'CrawlHub API timed out. Check your connection or active proxy.');
    }
    throw new CrawlHubApiError('network_error', 'Could not reach crawlhub.ai/mcp. Check your connection.');
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    throw new CrawlHubApiError('bad_response', `Unexpected response from CrawlHub API (${res.status}).`, res.status);
  }

  if (!res.ok) {
    const msg = data?.error?.message || data?.error || `CrawlHub API returned HTTP ${res.status}.`;
    throw new CrawlHubApiError(data?.error?.code || `http_${res.status}`, String(msg), res.status);
  }

  return data;
}

function unwrapToolResponse(rpcItem) {
  if (!rpcItem) return { ok: false, error: 'empty_response', message: 'Empty RPC response.' };
  if (rpcItem.error) {
    return {
      ok: false,
      error: String(rpcItem.error.code || 'rpc_error'),
      message: rpcItem.error.message || 'RPC error.',
    };
  }
  const result = rpcItem.result;
  if (!result) return { ok: false, error: 'empty_result', message: 'Empty tool result.' };

  let data = result.structuredContent;
  if (data === undefined && Array.isArray(result.content) && result.content[0]?.text) {
    try {
      data = JSON.parse(result.content[0].text);
    } catch {
      data = { raw: result.content[0].text };
    }
  }

  if (result.isError) {
    return {
      ok: false,
      error: String(data?.error || 'tool_error'),
      message: String(data?.message || 'Tool call failed.'),
    };
  }

  return { ok: true, data };
}

export function normalizeIspSubscriptions(ispData) {
  const subs = Array.isArray(ispData?.subscriptions) ? ispData.subscriptions : [];
  return subs.map((sub) => {
    const rawList = Array.isArray(sub.formatted_proxies) && sub.formatted_proxies.length
      ? sub.formatted_proxies
      : (Array.isArray(sub.proxy_list) ? sub.proxy_list : []);
    const endpoints = [];
    for (const line of rawList) {
      try {
        const parsed = parseProxyLine(line, 'http');
        if (!parsed) continue;
        if (!parsed.username && sub.auth_type === 'user' && sub.username) {
          parsed.username = sub.username;
          parsed.password = sub.password || '';
        }
        endpoints.push(parsed);
      } catch {
        // Skip malformed rows safely
      }
    }
    return {
      id: String(sub.id || ''),
      status: String(sub.status || 'active'),
      country: String(sub.country || sub.location || '').toUpperCase(),
      location: String(sub.location_label || sub.location || sub.country || 'ISP'),
      authType: sub.auth_type === 'ip' ? 'ip' : 'user',
      ipAmount: Number(sub.ip_amount || endpoints.length || 0),
      expiresAt: sub.expires_at || sub.current_period_end || null,
      autoRenew: Boolean(sub.auto_renew),
      endpoints,
    };
  });
}

// Single batched MCP call (5 items = MAX_BATCH) that loads complete CrawlHub account snapshot.
export async function syncCrawlHubAccount(rawKey, options = {}) {
  const apiKey = validateApiKeyFormat(rawKey);
  const batch = [
    { jsonrpc: '2.0', id: 'profile', method: 'tools/call', params: { name: 'account_get_profile', arguments: {} } },
    { jsonrpc: '2.0', id: 'wallet', method: 'tools/call', params: { name: 'wallet_get_summary', arguments: {} } },
    { jsonrpc: '2.0', id: 'resi_status', method: 'tools/call', params: { name: 'residential_get_status', arguments: {} } },
    { jsonrpc: '2.0', id: 'resi_creds', method: 'tools/call', params: { name: 'residential_get_credentials', arguments: {} } },
    { jsonrpc: '2.0', id: 'isp', method: 'tools/call', params: { name: 'isp_list_subscriptions', arguments: {} } },
  ];

  const responses = await postMcp(batch, { ...options, apiKey });
  if (!Array.isArray(responses)) {
    throw new CrawlHubApiError('bad_batch', 'Unexpected batch response from CrawlHub API.');
  }

  const byId = Object.fromEntries(responses.map((item) => [String(item?.id || ''), unwrapToolResponse(item)]));

  // If auth failed on profile, fail fast with a clear message.
  if (!byId.profile?.ok) {
    const code = byId.profile?.error || 'auth_failed';
    const msg = code === 'invalid_token'
      ? 'Invalid, expired, or revoked CrawlHub API key.'
      : (byId.profile?.message || 'Could not authenticate with CrawlHub.');
    throw new CrawlHubApiError(code, msg, 401);
  }

  const profile = byId.profile.data || {};
  const wallet = byId.wallet?.ok ? (byId.wallet.data || {}) : null;
  const resiStatus = byId.resi_status?.ok ? (byId.resi_status.data || {}) : null;
  const resiCreds = byId.resi_creds?.ok ? (byId.resi_creds.data || {}) : null;
  const ispData = byId.isp?.ok ? (byId.isp.data || {}) : null;

  const hasResiPassword = Boolean(resiCreds && resiCreds.login && resiCreds.password && resiCreds.has_saved_password !== false);

  return {
    syncedAt: new Date().toISOString(),
    profile: {
      email: String(profile.email || ''),
      customerCode: String(profile.customer_code || ''),
      workspaceName: String(profile.workspace_name || ''),
    },
    wallet: wallet
      ? {
          balanceUsd: Number(wallet.balance_usd ?? ((wallet.balance_cents || 0) / 100)),
          level: Number(wallet.level || 0),
          datacenterRentals: Array.isArray(wallet.services)
            ? wallet.services.filter((s) => s.product === 'datacenter')
            : (Array.isArray(wallet.rentals) ? wallet.rentals : []),
        }
      : null,
    residential: {
      gatewayOnline: Boolean(resiStatus?.gateway_online),
      remainingGb: Number(resiStatus?.remaining_gb ?? 0),
      grantedGb: Number(resiStatus?.granted_gb ?? 0),
      consumedGb: Number(resiStatus?.consumed_gb ?? 0),
      hasSavedPassword: hasResiPassword,
      login: hasResiPassword ? String(resiCreds.login) : '',
      password: hasResiPassword ? String(resiCreds.password) : '',
    },
    ispSubscriptions: normalizeIspSubscriptions(ispData),
  };
}

export async function checkCurrentExitIp({ endpoint = CRAWLHUB_IP_ENDPOINT, fetchImpl = globalThis.fetch } = {}) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetchImpl(endpoint, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      throw new Error(`IP check failed (HTTP ${res.status}).`);
    }
    const data = await res.json();
    return {
      ip: String(data.ip || ''),
      country: String(data.country || ''),
      countryCode: String(data.country_code || '').toUpperCase(),
      city: String(data.city || ''),
      org: String(data.organization_name || data.organization || ''),
      asn: data.asn ? `AS${data.asn}` : '',
      latencyMs,
      checkedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Exit IP check timed out. The active proxy may be unreachable or blocked.');
    }
    throw err instanceof Error ? err : new Error('Exit IP check failed.');
  } finally {
    clearTimeout(timer);
  }
}
