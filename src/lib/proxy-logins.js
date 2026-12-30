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

function routedProfiles(state) {
  if (state?.mode === 'fixed') return [getActiveProfile(state)].filter(Boolean);
  if (state?.mode !== 'rules') return [];
  const index = getProfilesIndex(state);
  const ids = state.rules.filter((r) => r && r.enabled !== false).map((r) => r.profileId);
  ids.push(state.fallbackProfileId);
  return ids.filter((id) => id && Object.hasOwn(index, id)).map((id) => index[id]);
}

// { 'http://proxy.example:8000': Set(login) } for every server that the current mode can use.
export function loginsByOrigin(state) {
  const out = {};
  for (const p of routedProfiles(state)) {
    const origin = proxyOrigin(p);
    if (origin && p.username) (out[origin] ||= new Set()).add(loginOf(p));
  }
  return out;
}

// Servers whose remembered login is not one the current mode wants. `used` is { origin: { login, since } }.
export function staleOrigins(state, used) {
  const wanted = loginsByOrigin(state);
  return Object.keys(used || {}).filter((origin) => wanted[origin] && !wanted[origin].has(used[origin].login));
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
