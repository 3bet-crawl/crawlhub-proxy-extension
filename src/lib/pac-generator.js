import { normalizeProtocol, parseBypassList, validateHost, validatePort } from './proxy-parser.js';

export function sanitizeDomainPattern(raw) {
  let p = String(raw || '').trim().toLowerCase();
  if (!p || p.length > 255) return '';
  p = p.replace(/^[a-z0-9+.-]+:\/\//i, '').replace(/\/.*$/, '').trim();
  // Strip bracketed IPv6 port ([::1]:8080 -> ::1) or single-colon host:port (example.com:443 -> example.com)
  if (p.startsWith('[')) {
    const end = p.indexOf(']');
    if (end > 1) p = p.slice(1, end);
  } else if ((p.match(/:/g) || []).length === 1) {
    p = p.replace(/:\d+$/, '');
  }
  if (!p || /[\s"'\\;()]/.test(p)) return '';
  if (!/^[a-z0-9.*:-]+$/.test(p)) return '';
  return p;
}

// Linear-time O(N*M) wildcard matcher (no regex backtracking / ReDoS).
function globMatch(str, pat) {
  let s = 0, p = 0, star = -1, match = 0;
  while (s < str.length) {
    if (p < pat.length && pat[p] === str[s]) {
      s++;
      p++;
    } else if (p < pat.length && pat[p] === '*') {
      star = p++;
      match = s;
    } else if (star !== -1) {
      p = star + 1;
      s = ++match;
    } else {
      return false;
    }
  }
  while (p < pat.length && pat[p] === '*') p++;
  return p === pat.length;
}

export function matchesDomainPattern(host, pattern) {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const p = String(pattern || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || !p) return false;
  if (p === '<local>') {
    return !h.includes('.') || h === 'localhost' || h === '127.0.0.1' || h === '::1';
  }
  if (p === '*') return true;
  if (p.startsWith('*.')) {
    const suffix = p.slice(2);
    return h === suffix || h.endsWith('.' + suffix);
  }
  if (p.startsWith('.')) {
    const suffix = p.slice(1);
    return h === suffix || h.endsWith('.' + suffix);
  }
  if (p.includes('*')) {
    return globMatch(h, p);
  }
  return h === p;
}

export function proxyToPacDirective(proxy) {
  if (!proxy) return 'DIRECT';
  const proto = normalizeProtocol(proxy.protocol, 'http');
  const host = validateHost(proxy.host);
  const port = validatePort(proxy.port);
  const endpoint = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;

  if (proto === 'https') return `HTTPS ${endpoint}`;
  if (proto === 'socks5') return `SOCKS5 ${endpoint}; SOCKS ${endpoint}`;
  if (proto === 'socks4') return `SOCKS ${endpoint}`;
  return `PROXY ${endpoint}`;
}

export function resolveFirefoxProxyInfo(proxy) {
  if (!proxy) return { type: 'direct' };
  const proto = normalizeProtocol(proxy.protocol, 'http');
  const host = validateHost(proxy.host);
  const port = validatePort(proxy.port);

  if (proto === 'socks5') {
    const info = { type: 'socks', host, port, proxyDNS: true };
    if (proxy.username) {
      info.username = proxy.username;
      info.password = proxy.password || '';
    }
    return info;
  }
  if (proto === 'socks4') {
    return { type: 'socks4', host, port };
  }
  return {
    type: proto === 'https' ? 'https' : 'http',
    host,
    port,
  };
}

// Evaluates routing decision for a given hostname (used directly in Firefox proxy.onRequest and unit tests).
export function evaluateRoute(host, { mode, activeProfile, rules = [], profilesById = {}, bypassList = [], fallbackProfileId = '' }) {
  const cleanBypass = parseBypassList(bypassList);
  for (const entry of cleanBypass) {
    if (matchesDomainPattern(host, entry)) {
      return { action: 'direct', reason: 'bypass', profile: null };
    }
  }

  if (mode === 'fixed') {
    if (activeProfile) return { action: 'proxy', reason: 'fixed', profile: activeProfile };
    return { action: 'direct', reason: 'no-active-profile', profile: null };
  }

  if (mode === 'rules') {
    for (const rule of rules) {
      if (!rule || rule.enabled === false) continue;
      const pattern = sanitizeDomainPattern(rule.pattern);
      if (!pattern) continue;
      if (matchesDomainPattern(host, pattern)) {
        if (rule.profileId === 'DIRECT') {
          return { action: 'direct', reason: `rule:${pattern}`, profile: null };
        }
        const prof = Object.hasOwn(profilesById, rule.profileId) ? profilesById[rule.profileId] : null;
        if (prof) {
          return { action: 'proxy', reason: `rule:${pattern}`, profile: prof };
        }
      }
    }
    const fallback = fallbackProfileId && fallbackProfileId !== 'DIRECT' && Object.hasOwn(profilesById, fallbackProfileId)
      ? profilesById[fallbackProfileId]
      : null;
    if (fallback) {
      return { action: 'proxy', reason: 'fallback', profile: fallback };
    }
    return { action: 'direct', reason: 'fallback-direct', profile: null };
  }

  return { action: 'direct', reason: 'direct', profile: null };
}

// Generates a deterministic, injection-safe PAC script for Chrome/Edge auto-switch mode.
export function generatePacScript({ rules = [], profilesById = {}, bypassList = [], fallbackProfileId = '' }) {
  const safeBypass = parseBypassList(bypassList);
  const compiledRules = [];

  for (const rule of rules) {
    if (!rule || rule.enabled === false) continue;
    const pattern = sanitizeDomainPattern(rule.pattern);
    if (!pattern) continue;
    if (rule.profileId === 'DIRECT') {
      compiledRules.push({ pattern, directive: 'DIRECT' });
      continue;
    }
    const prof = Object.hasOwn(profilesById, rule.profileId) ? profilesById[rule.profileId] : null;
    if (!prof) continue;
    compiledRules.push({ pattern, directive: proxyToPacDirective(prof) });
  }

  const fallbackProf = fallbackProfileId && fallbackProfileId !== 'DIRECT' && Object.hasOwn(profilesById, fallbackProfileId)
    ? profilesById[fallbackProfileId]
    : null;
  const fallbackDirective = fallbackProf ? proxyToPacDirective(fallbackProf) : 'DIRECT';

  return [
    'var BYPASS = ' + JSON.stringify(safeBypass) + ';',
    'var RULES = ' + JSON.stringify(compiledRules) + ';',
    'var FALLBACK = ' + JSON.stringify(fallbackDirective) + ';',
    'function _match(host, pattern) {',
    '  var h = String(host || "").toLowerCase();',
    '  var p = String(pattern || "").toLowerCase();',
    '  if (!h || !p) return false;',
    '  if (p === "<local>") return h.indexOf(".") === -1 || h === "localhost" || h === "127.0.0.1" || h === "::1";',
    '  if (p === "*") return true;',
    '  if (p.slice(0, 2) === "*.") {',
    '    var suf = p.slice(2);',
    '    return h === suf || (h.length > suf.length && h.slice(-(suf.length + 1)) === "." + suf);',
    '  }',
    '  if (p.charAt(0) === ".") {',
    '    var suf2 = p.slice(1);',
    '    return h === suf2 || (h.length > suf2.length && h.slice(-(suf2.length + 1)) === "." + suf2);',
    '  }',
    '  if (p.indexOf("*") !== -1) {',
    '    return shExpMatch(h, p);',
    '  }',
    '  return h === p;',
    '}',
    'function FindProxyForURL(url, host) {',
    '  for (var i = 0; i < BYPASS.length; i++) {',
    '    if (_match(host, BYPASS[i])) return "DIRECT";',
    '  }',
    '  for (var j = 0; j < RULES.length; j++) {',
    '    if (_match(host, RULES[j].pattern)) return RULES[j].directive;',
    '  }',
    '  return FALLBACK;',
    '}',
  ].join('\n');
}
