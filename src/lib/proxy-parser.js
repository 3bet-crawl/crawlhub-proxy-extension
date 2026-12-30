import { CRAWLHUB_GATEWAY_HOST, CRAWLHUB_GATEWAY_PORT, PROTOCOLS } from './constants.js';

const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i;
const IPV6_RE = /^[0-9a-f:]+$/i;

export function normalizeProtocol(value, fallback = 'http') {
  const raw = String(value || '').trim().toLowerCase().replace(/:$/, '');
  if (raw === 'socks5h') return 'socks5';
  if (PROTOCOLS.includes(raw)) return raw;
  return PROTOCOLS.includes(fallback) ? fallback : 'http';
}

export function validateHost(rawHost) {
  const host = String(rawHost || '').trim().replace(/^\[|\]$/g, '');
  if (!host || host.length > 253) {
    throw new Error('Enter a valid proxy host or IP address.');
  }
  if (host.includes(':')) {
    if (!IPV6_RE.test(host)) throw new Error('Invalid IPv6 host.');
    return host;
  }
  if (!HOST_RE.test(host)) {
    throw new Error('Proxy host contains invalid characters.');
  }
  return host;
}

export function validatePort(rawPort) {
  const num = Number(rawPort);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error('Proxy port must be an integer between 1 and 65535.');
  }
  return num;
}

export function sanitizeBypassEntry(raw) {
  const entry = String(raw || '').trim();
  if (!entry || entry.startsWith('#')) return '';
  if (entry === '<local>') return '<local>';
  // Preserve IPv4/IPv6 CIDR notation such as 10.0.0.0/8 or fc00::/7.
  if (/^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f:]+)\/\d{1,3}$/i.test(entry)) {
    return entry;
  }
  // Strip scheme and trailing path if user pasted a full URL
  const cleaned = entry
    .replace(/^[a-z0-9+.-]+:\/\//i, '')
    .replace(/\/.*$/, '')
    .trim();
  if (!cleaned || /[\s"'\\;()]/.test(cleaned)) return '';
  return cleaned;
}

export function parseBypassList(textOrArray) {
  const raw = Array.isArray(textOrArray)
    ? textOrArray
    : String(textOrArray || '').split(/[\r\n,]+/);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const clean = sanitizeBypassEntry(item);
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      out.push(clean);
    }
  }
  return out;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value || '');
  } catch {
    return String(value || '');
  }
}

export function parseProxyLine(rawLine, defaultProtocol = 'http') {
  const line = String(rawLine || '').trim();
  if (!line || line.startsWith('#')) return null;

  const fallbackProto = normalizeProtocol(defaultProtocol, 'http');

  // 1. URL syntax: proto://[user[:pass]@]host[:port]
  if (/^[a-z0-9+.-]+:\/\//i.test(line)) {
    let url;
    try {
      url = new URL(line);
    } catch {
      throw new Error(`Invalid proxy URL: ${line}`);
    }
    const protocol = normalizeProtocol(url.protocol, fallbackProto);
    // WHATWG URL strips explicit default ports (:80 for http, :443 for https).
    let rawPort = url.port;
    if (!rawPort) {
      if (protocol === 'http') rawPort = '80';
      else if (protocol === 'https') rawPort = '443';
    }
    if (!url.hostname || !rawPort) {
      throw new Error(`Missing host or port in: ${line}`);
    }
    return {
      protocol,
      host: validateHost(url.hostname),
      port: validatePort(rawPort),
      username: safeDecode(url.username),
      password: safeDecode(url.password),
    };
  }

  // 2. Bracketed IPv6: [2001:db8::1]:8080[:user:pass]
  if (line.startsWith('[')) {
    const end = line.indexOf(']');
    if (end < 2 || line[end + 1] !== ':') {
      throw new Error(`Invalid IPv6 proxy entry: ${line}`);
    }
    const host = validateHost(line.slice(1, end));
    const rest = line.slice(end + 2).split(':');
    const port = validatePort(rest[0]);
    if (rest.length === 1) {
      return { protocol: fallbackProto, host, port, username: '', password: '' };
    }
    if (rest.length >= 3) {
      return { protocol: fallbackProto, host, port, username: rest[1], password: rest.slice(2).join(':') };
    }
    throw new Error(`Unrecognized IPv6 proxy format: ${line}`);
  }

  // 3. Colon-separated host:port:user:pass (check BEFORE '@' so passwords containing '@' parse cleanly)
  const colonMatch = line.match(/^([a-z0-9.-]+):(\d{1,5}):([^:\s]+):(.*)$/i);
  if (colonMatch) {
    return {
      protocol: fallbackProto,
      host: validateHost(colonMatch[1]),
      port: validatePort(colonMatch[2]),
      username: colonMatch[3],
      password: colonMatch[4],
    };
  }

  // 4. Authority syntax: user[:pass]@host:port (also supports IPv6 [::1]:8080)
  if (line.includes('@')) {
    const at = line.lastIndexOf('@');
    const creds = line.slice(0, at);
    const addr = line.slice(at + 1);
    const { host, port } = splitHostPort(addr);
    const colon = creds.indexOf(':');
    return {
      protocol: fallbackProto,
      host: validateHost(host),
      port: validatePort(port),
      username: colon >= 0 ? creds.slice(0, colon) : creds,
      password: colon >= 0 ? creds.slice(colon + 1) : '',
    };
  }

  // 5. Bare host:port
  const parts = line.split(':');
  if (parts.length === 2) {
    return {
      protocol: fallbackProto,
      host: validateHost(parts[0]),
      port: validatePort(parts[1]),
      username: '',
      password: '',
    };
  }

  throw new Error(`Unrecognized proxy format: ${line}`);
}

function splitHostPort(addr) {
  const s = String(addr || '').trim();
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end < 2 || s[end + 1] !== ':') throw new Error(`Missing port in: ${addr}`);
    return { host: s.slice(1, end), port: s.slice(end + 2) };
  }
  const colon = s.lastIndexOf(':');
  if (colon <= 0) throw new Error(`Missing port in: ${addr}`);
  return { host: s.slice(0, colon), port: s.slice(colon + 1) };
}

export function parseProxyBulk(text, defaultProtocol = 'http') {
  const lines = String(text || '').split(/\r?\n/);
  const items = [];
  const errors = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#')) continue;
    try {
      const parsed = parseProxyLine(raw, defaultProtocol);
      if (parsed) items.push(parsed);
    } catch (err) {
      errors.push({ line: i + 1, message: err instanceof Error ? err.message : 'Invalid proxy line.' });
    }
  }
  return { items, errors };
}

export function formatProxyUrl(proxy) {
  const proto = normalizeProtocol(proxy.protocol, 'http');
  const host = proxy.host.includes(':') ? `[${proxy.host}]` : proxy.host;
  const auth = proxy.username
    ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password || '')}@`
    : '';
  return `${proto}://${auth}${host}:${proxy.port}`;
}

export function formatProxyColon(proxy) {
  const host = proxy.host.includes(':') ? `[${proxy.host}]` : proxy.host;
  if (proxy.username) {
    return `${host}:${proxy.port}:${proxy.username}:${proxy.password || ''}`;
  }
  return `${host}:${proxy.port}`;
}

export function buildCurlCommand(proxy, targetUrl = 'https://crawlhub.ai/tools/ip.json') {
  const quote = (val) => "'" + String(val).replace(/'/g, "'\\''") + "'";
  const safeTarget = /^https?:\/\//i.test(String(targetUrl || ''))
    ? String(targetUrl)
    : 'https://crawlhub.ai/tools/ip.json';
  const url = formatProxyUrl(proxy);
  return `curl -x ${quote(url)} ${quote(safeTarget)}`;
}

// Mirrors CrawlHub backend/mcp-utils.mjs buildResidentialUsername exactly.
export function buildCrawlHubResidentialUsername(login, { country = '', city = '', sessionId = '', sessionMinutes = null } = {}) {
  let user = String(login || '').trim();
  if (!user) throw new Error('Residential proxy login is missing.');

  const cc = String(country || '').trim().toLowerCase();
  const rawCity = String(city || '').trim();
  const sid = String(sessionId || '').trim();

  if (rawCity && !cc) {
    throw new Error('Select a country before entering a city.');
  }
  if (sessionMinutes !== null && sessionMinutes !== undefined && sessionMinutes !== '' && !sid) {
    throw new Error('Sticky session duration requires a session ID.');
  }

  if (cc) {
    if (!/^[a-z]{2}$/.test(cc)) {
      throw new Error('Country must be a 2-letter ISO code (for example US, GB, DE).');
    }
    user += `__cc_${cc}`;
  }

  if (rawCity) {
    const cleanCity = rawCity.toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_+|_+$/g, '');
    if (!cleanCity || cleanCity.length > 40 || !/^[a-z]+(?:_[a-z]+)*$/.test(cleanCity)) {
      throw new Error('City must use ASCII letters (1 to 40 characters).');
    }
    user += `__city_${cleanCity}`;
  }

  if (sid) {
    if (!/^[A-Za-z0-9]{1,32}$/.test(sid)) {
      throw new Error('Session ID must be 1 to 32 ASCII letters or digits.');
    }
    user += `__sid_${sid}`;
  }

  if (sessionMinutes !== null && sessionMinutes !== undefined && sessionMinutes !== '') {
    const mins = Number(sessionMinutes);
    if (!Number.isInteger(mins) || mins < 1 || mins > 120) {
      throw new Error('Session duration must be between 1 and 120 minutes.');
    }
    user += `__min_${mins}`;
  }

  return user;
}

export function generateSessionId(length = 10) {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export function buildCrawlHubResidentialProfile({
  login,
  password,
  country = '',
  city = '',
  sticky = false,
  sessionId = '',
  sessionMinutes = 10,
  protocol = 'https', // TLS to the gateway, so the proxy login never travels in clear text
}) {
  const sid = sticky ? (sessionId || generateSessionId(10)) : '';
  const mins = sticky ? Number(sessionMinutes || 10) : null;
  const username = buildCrawlHubResidentialUsername(login, {
    country,
    city,
    sessionId: sid,
    sessionMinutes: mins,
  });
  const cc = String(country || '').trim().toUpperCase();
  const labelParts = ['CrawlHub Resi'];
  if (cc) labelParts.push(cc);
  if (city) labelParts.push(city.trim());
  if (sticky) labelParts.push(`Sticky ${mins}m`);

  return {
    id: 'crawlhub-residential-live',
    name: labelParts.join(' · '),
    protocol: protocol === 'https' ? 'https' : 'http',
    host: CRAWLHUB_GATEWAY_HOST,
    port: CRAWLHUB_GATEWAY_PORT,
    username,
    password: String(password || ''),
    country: cc,
    color: 'blue',
    source: 'crawlhub-residential',
    meta: { country: cc, city: city.trim(), sticky, sessionId: sid, sessionMinutes: mins },
  };
}
