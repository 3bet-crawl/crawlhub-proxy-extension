// Chromium keeps one proxy login per proxy server (scheme, host, port) until the browser closes, and it does not ask
// the extension again while that login works. Country, city and sticky session live in the username, so without a reset
// a new country or "Rotate IP" would keep the old exit IP. These helpers decide which servers need a reset.
import { getActiveProfile, getProfilesIndex } from './storage.js';

export function proxyOrigin(profile) {
  if (!profile || !['http', 'https'].includes(profile.protocol)) return '';
  const host = String(profile.host || '').includes(':') ? `[${profile.host}]` : profile.host;
  try {
    return new URL(`${profile.protocol}://${host}:${profile.port}`).origin;
  } catch {
    return '';
  }
}

export function loginOf(profile) {
  return `${profile?.username || ''}\n${profile?.password || ''}`;
}

// A hash is enough to see that a login changed, so the record never holds the login itself.
export async function loginHash(profile) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(loginOf(profile)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function routedProfiles(state) {
  if (state?.mode === 'fixed') return [getActiveProfile(state)].filter(Boolean);
  if (state?.mode !== 'rules') return [];
  const index = getProfilesIndex(state);
  const ids = state.rules.filter((r) => r && r.enabled !== false).map((r) => r.profileId);
  ids.push(state.fallbackProfileId);
  return ids.filter((id) => id && Object.hasOwn(index, id)).map((id) => index[id]);
}

// { 'http://proxy.example:8000': Map(login => profile) } for every server that the current mode can use. A profile without
// a login counts too: the browser would still send the remembered one.
function loginsByOrigin(state) {
  const out = {};
  for (const p of routedProfiles(state)) {
    const origin = proxyOrigin(p);
    if (origin) (out[origin] ||= new Map()).set(loginOf(p), p);
  }
  return out;
}

// Servers whose remembered login is not one the current mode wants. `used` is { origin: { login: hash, since } }.
export async function staleOrigins(state, used) {
  const stale = [];
  for (const [origin, logins] of Object.entries(loginsByOrigin(state))) {
    if (!used?.[origin]) continue;
    const wanted = await Promise.all([...logins.values()].map(loginHash));
    if (!wanted.includes(used[origin].login)) stale.push(origin);
  }
  return stale;
}

// Servers that Auto-Switch would need two logins for at the same time, which the browser cannot do.
export function loginConflicts(state) {
  if (state?.mode !== 'rules') return [];
  return Object.entries(loginsByOrigin(state)).filter(([, logins]) => logins.size > 1).map(([origin]) => new URL(origin).host);
}

// Changes when traffic can leave through another proxy or login, so an older exit IP result no longer applies.
export function routeSignature(state) {
  return JSON.stringify([
    state?.mode,
    routedProfiles(state).map((p) => [p.protocol, p.host, p.port, loginOf(p)]),
  ]);
}
