import { callApi, ext, isFirefox } from '../lib/browser-api.js';
import { checkCurrentExitIp, syncCrawlHubAccount } from '../lib/crawlhub-api.js';
import { evaluateRoute, generatePacScript, resolveFirefoxProxyInfo } from '../lib/pac-generator.js';
import { buildCrawlHubResidentialProfile, generateSessionId, parseBypassList } from '../lib/proxy-parser.js';
import { loginHash, proxyOrigin, routeSignature, staleOrigins } from '../lib/proxy-logins.js';
import { getActiveProfile, getProfilesIndex, loadState, saveState } from '../lib/storage.js';

let cachedState = null;
const authAttempts = new Map();

async function ensureState() {
  if (!cachedState) {
    cachedState = await loadState();
  }
  return cachedState;
}

async function persistAndApply(nextState) {
  const prev = cachedState;
  const rerouted = prev && routeSignature(prev) !== routeSignature(nextState);
  // The last exit IP belongs to the old route.
  const next = rerouted && nextState.lastIpCheck === prev.lastIpCheck ? { ...nextState, lastIpCheck: null } : nextState;
  cachedState = await saveState(next);
  await applyAll(cachedState);
  await resetStaleLogins(cachedState);
  return cachedState;
}

// ---- Proxy logins that Chromium remembers (see lib/proxy-logins.js), as hashes. ----
// storage.session ends with the browser, like the remembered logins. It also ends when the extension updates, but the
// remembered logins do not, so a copy in storage.local is read back after an update.
const LOGINS_KEY = 'usedProxyLogins';
let usedLogins = null;

async function ensureUsedLogins() {
  if (!usedLogins) {
    const area = ext?.storage?.session;
    const raw = area ? await callApi(area.get.bind(area), [LOGINS_KEY]) : null;
    usedLogins ||= raw?.[LOGINS_KEY] || {};
  }
  return usedLogins;
}

async function saveUsedLogins() {
  for (const area of [ext?.storage?.session, ext?.storage?.local]) {
    if (area) await callApi(area.set.bind(area), { [LOGINS_KEY]: usedLogins });
  }
}

async function restoreUsedLogins() {
  if (!ext?.browsingData) return;
  const area = ext.storage.local;
  const raw = await callApi(area.get.bind(area), [LOGINS_KEY]);
  usedLogins = { ...raw?.[LOGINS_KEY], ...(await ensureUsedLogins()) };
  await saveUsedLogins();
}

async function rememberLogin(creds) {
  const origin = proxyOrigin(creds);
  if (!ext?.browsingData || !origin) return;
  const used = await ensureUsedLogins();
  const login = await loginHash(creds);
  if (used[origin]?.login === login) return;
  used[origin] = { login, since: used[origin]?.since || Date.now() };
  await saveUsedLogins();
}

// The browser has no call for "forget this proxy login". Clearing cookies for the proxy's origin does it.
// Chromium clears them for the whole registrable domain; `since` keeps the ones older than the login's first use.
async function resetStaleLogins(state) {
  if (!ext?.browsingData) return;
  const used = await ensureUsedLogins();
  for (const origin of await staleOrigins(state, used)) {
    const since = used[origin].since - 1000;
    // Drop the record first: an open tab can sign in with the new login while the browser still clears the old one.
    delete used[origin];
    await saveUsedLogins();
    await callApi(ext.browsingData.remove.bind(ext.browsingData), { since, origins: [origin] }, { cookies: true });
  }
}

function normalizeHostCompare(host) {
  return String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
}

function findCredentialsForChallenge(state, challenger, requestUrl = '') {
  if (!state || state.mode === 'direct') return null;

  const targetHost = normalizeHostCompare(challenger?.host);
  const targetPort = Number(challenger?.port || 0);
  if (!targetHost) return null;

  const matchesEndpoint = (p) => {
    if (!p || !p.username) return false;
    const pHost = normalizeHostCompare(p.host);
    return pHost === targetHost && (!targetPort || Number(p.port) === targetPort);
  };

  if (state.mode === 'fixed') {
    const active = getActiveProfile(state);
    if (matchesEndpoint(active)) {
      return { username: active.username, password: active.password || '', protocol: active.protocol, host: active.host, port: active.port };
    }
    return null;
  }

  if (state.mode === 'rules') {
    const index = getProfilesIndex(state);
    // Prefer the exact profile selected by evaluateRoute for details.url (critical when multiple
    // CrawlHub Residential profiles share proxy.crawlhub.ai:8000 with different country usernames).
    if (requestUrl) {
      try {
        const reqHost = new URL(requestUrl).hostname;
        const route = evaluateRoute(reqHost, {
          mode: 'rules',
          activeProfile: null,
          rules: state.rules,
          profilesById: index,
          bypassList: state.bypassList,
          fallbackProfileId: state.fallbackProfileId,
        });
        if (route.action === 'proxy' && matchesEndpoint(route.profile)) {
          return {
            username: route.profile.username,
            password: route.profile.password || '',
            protocol: route.profile.protocol,
            host: route.profile.host,
            port: route.profile.port,
          };
        }
      } catch {
        // Fall through to endpoint match below
      }
    }
    for (const p of Object.values(index)) {
      if (matchesEndpoint(p)) {
        return { username: p.username, password: p.password || '', protocol: p.protocol, host: p.host, port: p.port };
      }
    }
  }

  return null;
}

async function applyProxySettings(state) {
  if (isFirefox) {
    // Firefox routes per-request via browser.proxy.onRequest using cachedState.
    return;
  }

  if (!ext?.proxy?.settings) return;

  if (state.mode === 'direct') {
    await callApi(ext.proxy.settings.clear.bind(ext.proxy.settings), { scope: 'regular' });
    return;
  }

  if (state.mode === 'fixed') {
    const active = getActiveProfile(state);
    if (!active) {
      await callApi(ext.proxy.settings.clear.bind(ext.proxy.settings), { scope: 'regular' });
      return;
    }
    const bypassList = parseBypassList([
      ...(state.bypassList || []),
      ...(active.bypassList || []),
    ]);
    const config = {
      mode: 'fixed_servers',
      rules: {
        singleProxy: {
          scheme: active.protocol === 'socks4' ? 'socks4'
            : active.protocol === 'socks5' ? 'socks5'
            : active.protocol === 'https' ? 'https'
            : 'http',
          host: active.host,
          port: Number(active.port),
        },
        bypassList,
      },
    };
    await callApi(ext.proxy.settings.set.bind(ext.proxy.settings), { value: config, scope: 'regular' });
    return;
  }

  if (state.mode === 'rules') {
    const pacScript = generatePacScript({
      rules: state.rules,
      profilesById: getProfilesIndex(state),
      bypassList: state.bypassList,
      fallbackProfileId: state.fallbackProfileId,
    });
    const config = {
      mode: 'pac_script',
      pacScript: { data: pacScript },
    };
    await callApi(ext.proxy.settings.set.bind(ext.proxy.settings), { value: config, scope: 'regular' });
  }
}

async function applyWebRtcPolicy(state) {
  const policyApi = ext?.privacy?.network?.webRTCIPHandlingPolicy;
  if (!policyApi) return;

  const shouldProtect = Boolean(state.webrtcProtection) && state.mode !== 'direct';
  try {
    if (shouldProtect) {
      await callApi(policyApi.set.bind(policyApi), { value: 'disable_non_proxied_udp' });
    } else {
      await callApi(policyApi.clear.bind(policyApi), {});
    }
  } catch {
    // Another extension may control privacy settings; keep proxy switching working.
  }
}

async function updateBadge(state) {
  const actionApi = ext?.action;
  if (!actionApi) return;

  try {
    if (state.lastAuthError && state.mode !== 'direct') {
      await callApi(actionApi.setBadgeText.bind(actionApi), { text: '!' });
      await callApi(actionApi.setBadgeBackgroundColor.bind(actionApi), { color: '#dc2626' });
      await callApi(actionApi.setTitle.bind(actionApi), { title: `CrawlHub Proxy: ${state.lastAuthError}` });
      return;
    }

    if (state.mode === 'direct') {
      await callApi(actionApi.setBadgeText.bind(actionApi), { text: '' });
      await callApi(actionApi.setTitle.bind(actionApi), { title: 'CrawlHub Proxy Manager (Direct)' });
      return;
    }

    if (state.mode === 'rules') {
      await callApi(actionApi.setBadgeText.bind(actionApi), { text: 'PAC' });
      await callApi(actionApi.setBadgeBackgroundColor.bind(actionApi), { color: '#0d9488' });
      await callApi(actionApi.setTitle.bind(actionApi), { title: 'CrawlHub Proxy Manager (Auto-Switch Rules)' });
      return;
    }

    const active = getActiveProfile(state);
    const label = active?.country && /^[A-Z]{2}$/.test(active.country) ? active.country : 'ON';
    await callApi(actionApi.setBadgeText.bind(actionApi), { text: label });
    await callApi(actionApi.setBadgeBackgroundColor.bind(actionApi), { color: '#2563eb' });
    await callApi(actionApi.setTitle.bind(actionApi), {
      title: active ? `CrawlHub Proxy: ${active.name}` : 'CrawlHub Proxy Manager',
    });
  } catch {
    // Ignore badge API errors on older contexts.
  }
}

async function applyAll(state) {
  await applyProxySettings(state);
  await applyWebRtcPolicy(state);
  await updateBadge(state);
}

// ---- Firefox per-request proxy handler (async so event-page wake-up never fails open) ----
if (isFirefox && ext?.proxy?.onRequest) {
  ext.proxy.onRequest.addListener(
    async (details) => {
      const state = await ensureState();
      if (!state || state.mode === 'direct') return { type: 'direct' };
      let host = '';
      try {
        host = new URL(details.url).hostname;
      } catch {
        return { type: 'direct' };
      }
      const active = getActiveProfile(state);
      const bypassList = active?.bypassList?.length
        ? parseBypassList([...(state.bypassList || []), ...active.bypassList])
        : (state.bypassList || []);
      const route = evaluateRoute(host, {
        mode: state.mode,
        activeProfile: active,
        rules: state.rules,
        profilesById: getProfilesIndex(state),
        bypassList,
        fallbackProfileId: state.fallbackProfileId,
      });
      if (route.action !== 'proxy' || !route.profile) return { type: 'direct' };
      return resolveFirefoxProxyInfo(route.profile);
    },
    { urls: ['<all_urls>'] }
  );
}

// ---- Cross-browser HTTP/HTTPS Proxy Authentication ----
async function resolveAuthResponse(details) {
  if (!details?.isProxy) return {};

  const now = Date.now();
  const reqId = String(details.requestId || 'unknown');
  const prev = authAttempts.get(reqId);
  const attempts = prev && (now - prev.ts) < 60000 ? prev.count + 1 : 1;
  authAttempts.set(reqId, { count: attempts, ts: now });
  if (authAttempts.size > 100) {
    for (const [k, v] of authAttempts) {
      if (now - v.ts > 60000 || authAttempts.size > 100) authAttempts.delete(k);
    }
  }

  const state = await ensureState();
  const creds = findCredentialsForChallenge(state, details.challenger, details.url || '');
  if (!creds) return {};

  if (attempts > 2) {
    const hostLabel = details.challenger?.host
      ? `${details.challenger.host}:${details.challenger.port}`
      : `${creds.host}:${creds.port}`;
    const errMsg = `Proxy authentication failed for ${hostLabel} (HTTP 407). Check credentials.`;
    const latest = await ensureState();
    if (latest.lastAuthError !== errMsg) {
      cachedState = await saveState({ ...latest, lastAuthError: errMsg });
      await updateBadge(cachedState);
    }
    return { cancel: true };
  }

  await rememberLogin(creds);
  return {
    authCredentials: {
      username: creds.username,
      password: creds.password,
    },
  };
}

if (ext?.webRequest?.onAuthRequired) {
  if (isFirefox) {
    ext.webRequest.onAuthRequired.addListener(
      (details) => resolveAuthResponse(details).catch(() => ({})),
      { urls: ['<all_urls>'] },
      ['blocking']
    );
  } else {
    ext.webRequest.onAuthRequired.addListener(
      (details, callback) => {
        resolveAuthResponse(details)
          .then((res) => callback(res))
          .catch(() => callback({}));
      },
      { urls: ['<all_urls>'] },
      ['asyncBlocking']
    );
  }
}

// ---- Keyboard shortcut: Alt+Shift+P ----
if (ext?.commands?.onCommand) {
  ext.commands.onCommand.addListener(async (command) => {
    if (command !== 'toggle-proxy') return;
    const state = await ensureState();
    if (state.mode !== 'direct') {
      await persistAndApply({ ...state, mode: 'direct', lastAuthError: null });
      return;
    }
    const targetId = state.lastProfileId || state.profiles[0]?.id || '';
    if (targetId === 'crawlhub-residential-live' && state.activeTransientProfile) {
      await persistAndApply({
        ...state,
        mode: 'fixed',
        activeProfileId: targetId,
        lastAuthError: null,
      });
    } else if (targetId && state.profiles.some((p) => p.id === targetId)) {
      await persistAndApply({
        ...state,
        mode: 'fixed',
        activeProfileId: targetId,
        lastAuthError: null,
      });
    }
  });
}

// ---- Lifecycle ----
async function init() {
  const state = await ensureState();
  await applyAll(state);
}

ext.runtime.onInstalled?.addListener((details) => {
  if (details?.reason === 'update') restoreUsedLogins().catch(() => {});
  init().catch(() => {});
});
ext.runtime.onStartup?.addListener(() => {
  init().catch(() => {});
});
init().catch(() => {});

// ---- Message Router for Popup & Options ----
async function handleMessage(msg) {
  const state = await ensureState();

  switch (msg?.type) {
    case 'GET_STATE': {
      let proxyControl = 'controllable';
      let hasHostPermission = true;
      if (!isFirefox && ext?.proxy?.settings?.get) {
        try {
          const info = await callApi(ext.proxy.settings.get.bind(ext.proxy.settings), {});
          proxyControl = info?.levelOfControl || 'controllable';
        } catch {
          proxyControl = 'unknown';
        }
      }
      if (isFirefox && ext?.permissions?.contains) {
        try {
          hasHostPermission = Boolean(await callApi(ext.permissions.contains.bind(ext.permissions), { origins: ['<all_urls>'] }));
        } catch {
          hasHostPermission = true;
        }
      }
      return { ok: true, state, isFirefox, proxyControl, hasHostPermission };
    }

    case 'CONNECT_PROFILE': {
      const profileId = String(msg.profileId || '');
      let nextTransient = state.activeTransientProfile;
      if (msg.transientProfile) {
        nextTransient = msg.transientProfile;
      }
      const exists = profileId === 'crawlhub-residential-live'
        ? Boolean(nextTransient)
        : state.profiles.some((p) => p.id === profileId);
      if (!exists) return { ok: false, error: 'Profile not found.' };

      const next = await persistAndApply({
        ...state,
        mode: 'fixed',
        activeProfileId: profileId,
        lastProfileId: profileId,
        activeTransientProfile: nextTransient,
        lastAuthError: null,
      });
      return { ok: true, state: next };
    }

    case 'DISCONNECT': {
      const next = await persistAndApply({
        ...state,
        mode: 'direct',
        lastAuthError: null,
      });
      return { ok: true, state: next };
    }

    case 'ACTIVATE_RULES': {
      const next = await persistAndApply({
        ...state,
        mode: 'rules',
        lastAuthError: null,
      });
      return { ok: true, state: next };
    }

    case 'UPDATE_STATE': {
      const patch = msg.patch && typeof msg.patch === 'object' ? msg.patch : {};
      const next = await persistAndApply({
        ...state,
        ...patch,
        lastAuthError: patch.lastAuthError !== undefined ? patch.lastAuthError : state.lastAuthError,
      });
      return { ok: true, state: next };
    }

    case 'CONNECT_CRAWLHUB_RESIDENTIAL': {
      const account = state.crawlhub?.account;
      if (!account?.residential?.login || !account?.residential?.password) {
        return { ok: false, error: 'Generate a residential proxy password in CrawlHub Dashboard first.' };
      }
      const prefs = {
        country: String(msg.country || '').trim().toUpperCase(),
        city: String(msg.city || '').trim(),
        sticky: Boolean(msg.sticky),
        sessionId: msg.sticky ? (String(msg.sessionId || '').trim() || generateSessionId(10)) : '',
        sessionMinutes: Number(msg.sessionMinutes || 10),
      };
      const profile = buildCrawlHubResidentialProfile({
        login: account.residential.login,
        password: account.residential.password,
        ...prefs,
      });
      const next = await persistAndApply({
        ...state,
        mode: 'fixed',
        activeProfileId: profile.id,
        lastProfileId: profile.id,
        activeTransientProfile: profile,
        lastAuthError: null,
        crawlhub: {
          ...state.crawlhub,
          resiPrefs: prefs,
        },
      });
      return { ok: true, state: next, profile };
    }

    case 'ROTATE_CRAWLHUB_RESIDENTIAL': {
      const account = state.crawlhub?.account;
      if (!account?.residential?.login || !account?.residential?.password) {
        return { ok: false, error: 'Connect CrawlHub and ensure residential credentials exist first.' };
      }
      const prev = state.crawlhub?.resiPrefs || {};
      const prefs = {
        country: prev.country || '',
        city: prev.city || '',
        sticky: true,
        sessionId: generateSessionId(10),
        sessionMinutes: Number(prev.sessionMinutes || 10),
      };
      const profile = buildCrawlHubResidentialProfile({
        login: account.residential.login,
        password: account.residential.password,
        ...prefs,
      });
      const next = await persistAndApply({
        ...state,
        mode: 'fixed',
        activeProfileId: profile.id,
        lastProfileId: profile.id,
        activeTransientProfile: profile,
        lastAuthError: null,
        crawlhub: {
          ...state.crawlhub,
          resiPrefs: prefs,
        },
      });
      return { ok: true, state: next, profile };
    }

    case 'SYNC_CRAWLHUB': {
      const apiKey = String(msg.apiKey !== undefined ? msg.apiKey : state.crawlhub?.apiKey || '').trim();
      const account = await syncCrawlHubAccount(apiKey);
      // Re-read latest state after network I/O so concurrent mode/profile edits are never overwritten.
      const latest = await ensureState();
      const next = await persistAndApply({
        ...latest,
        crawlhub: {
          ...latest.crawlhub,
          apiKey,
          account,
        },
      });
      return { ok: true, state: next };
    }

    case 'DISCONNECT_CRAWLHUB': {
      const wasLiveResi = state.activeProfileId === 'crawlhub-residential-live';
      const next = await persistAndApply({
        ...state,
        mode: wasLiveResi ? 'direct' : state.mode,
        activeProfileId: wasLiveResi ? '' : state.activeProfileId,
        activeTransientProfile: null,
        crawlhub: {
          ...state.crawlhub,
          apiKey: '',
          account: null,
        },
      });
      return { ok: true, state: next };
    }

    case 'CHECK_IP': {
      const ipInfo = await checkCurrentExitIp();
      const latest = await ensureState();
      if (routeSignature(latest) !== routeSignature(state)) {
        return { ok: false, error: 'The proxy changed during the check. Click Check IP again.' };
      }
      const next = await saveState({
        ...latest,
        lastIpCheck: ipInfo,
        lastAuthError: null,
      });
      cachedState = next;
      await updateBadge(next);
      return { ok: true, ipInfo, state: next };
    }

    default:
      return { ok: false, error: 'Unknown action.' };
  }
}

ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender?.id && ext?.runtime?.id && sender.id !== ext.runtime.id) {
    sendResponse({ ok: false, error: 'Unauthorized message sender.' });
    return false;
  }
  handleMessage(msg)
    .then((res) => sendResponse(res))
    .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  return true;
});
