import { storageGet, storageSet } from './browser-api.js';
import { DEFAULT_BYPASS_LIST } from './constants.js';
import { parseBypassList, normalizeProtocol, validateHost, validatePort } from './proxy-parser.js';

export const STATE_KEY = 'crawlhubProxyState_v1';

export function createDefaultState() {
  return {
    version: 1,
    mode: 'direct', // 'direct' | 'fixed' | 'rules'
    activeProfileId: '',
    lastProfileId: '',
    activeTransientProfile: null, // Used for CrawlHub 1-click Residential quick-connect
    profiles: [],
    rules: [], // [{ id, pattern, profileId, enabled }]
    fallbackProfileId: 'DIRECT',
    bypassList: [...DEFAULT_BYPASS_LIST],
    webrtcProtection: true,
    crawlhub: {
      apiKey: '',
      account: null,
      resiPrefs: {
        country: 'US',
        city: '',
        sticky: true,
        sessionId: '',
        sessionMinutes: 10,
      },
    },
    lastIpCheck: null,
    lastAuthError: null,
  };
}

export async function loadState() {
  const raw = await storageGet([STATE_KEY]);
  const stored = raw?.[STATE_KEY];
  const defaults = createDefaultState();
  if (!stored || typeof stored !== 'object') return defaults;

  return {
    ...defaults,
    ...stored,
    profiles: Array.isArray(stored.profiles) ? stored.profiles : [],
    rules: Array.isArray(stored.rules) ? stored.rules : [],
    bypassList: Array.isArray(stored.bypassList) ? stored.bypassList : [...DEFAULT_BYPASS_LIST],
    crawlhub: {
      ...defaults.crawlhub,
      ...(stored.crawlhub && typeof stored.crawlhub === 'object' ? stored.crawlhub : {}),
      resiPrefs: {
        ...defaults.crawlhub.resiPrefs,
        ...(stored.crawlhub?.resiPrefs && typeof stored.crawlhub.resiPrefs === 'object'
          ? stored.crawlhub.resiPrefs
          : {}),
      },
    },
  };
}

export async function saveState(state) {
  await storageSet({ [STATE_KEY]: state });
  return state;
}

export function createProfileId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

export function sanitizeProfileInput(input, existingId = '') {
  const protocol = normalizeProtocol(input.protocol, 'http');
  const host = validateHost(input.host);
  const port = validatePort(input.port);
  const name = String(input.name || '').trim() || `${host}:${port}`;
  const country = String(input.country || '').trim().toUpperCase().slice(0, 2);
  const color = ['blue', 'teal', 'amber', 'slate', 'rose', 'violet'].includes(input.color)
    ? input.color
    : 'blue';

  return {
    id: existingId || input.id || createProfileId(),
    name: name.slice(0, 64),
    protocol,
    host,
    port,
    username: String(input.username || ''),
    password: String(input.password || ''),
    country,
    color,
    source: String(input.source || 'custom'),
    bypassList: input.bypassList ? parseBypassList(input.bypassList) : undefined,
  };
}

export function getActiveProfile(state) {
  if (state.mode !== 'fixed') return null;
  if (state.activeProfileId === 'crawlhub-residential-live' && state.activeTransientProfile) {
    return state.activeTransientProfile;
  }
  return state.profiles.find((p) => p.id === state.activeProfileId) || null;
}

export const RESERVED_PROFILE_IDS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'DIRECT',
  'crawlhub-residential-live',
]);

export function getProfilesIndex(state) {
  const map = Object.create(null);
  for (const p of state.profiles) {
    if (p && p.id && !RESERVED_PROFILE_IDS.has(p.id)) map[p.id] = p;
  }
  if (state.activeTransientProfile?.id) {
    map[state.activeTransientProfile.id] = state.activeTransientProfile;
  }
  return map;
}

export function serializeExport(state, { includePasswords = false } = {}) {
  return {
    schema: 'crawlhub-proxy-manager/v1',
    exportedAt: new Date().toISOString(),
    bypassList: state.bypassList,
    webrtcProtection: Boolean(state.webrtcProtection),
    fallbackProfileId: state.fallbackProfileId,
    profiles: state.profiles.map((p) => ({
      id: p.id,
      name: p.name,
      protocol: p.protocol,
      host: p.host,
      port: p.port,
      username: p.username || '',
      password: includePasswords ? (p.password || '') : '',
      country: p.country || '',
      color: p.color || 'blue',
      source: p.source || 'custom',
    })),
    rules: state.rules.map((r) => ({
      id: r.id,
      pattern: r.pattern,
      profileId: r.profileId,
      enabled: r.enabled !== false,
    })),
  };
}
