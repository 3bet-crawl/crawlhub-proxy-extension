import { callApi, ext, getActiveTabUrl, openExternalTab, sendRuntimeMessage } from '../lib/browser-api.js';
import {
  COUNTRIES,
  CRAWLHUB_DASHBOARD_BILLING_URL,
  CRAWLHUB_DASHBOARD_KEYS_URL,
  CRAWLHUB_SITE,
  TAG_COLORS,
} from '../lib/constants.js';
import { sanitizeDomainPattern } from '../lib/pac-generator.js';
import { loginConflicts } from '../lib/proxy-logins.js';
import {
  buildCrawlHubResidentialProfile,
  buildCurlCommand,
  parseProxyLine,
} from '../lib/proxy-parser.js';
import { createProfileId, getActiveProfile, sanitizeProfileInput } from '../lib/storage.js';

const COLOR_HEX = Object.fromEntries(TAG_COLORS.map((c) => [c.id, c.hex]));

let currentState = null;
let engineIsFirefox = false;
let proxyControlLevel = 'controllable';
let firefoxHasHostPerm = true;
let activeTab = 'profiles';
let toastTimer = null;

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $('toast');
  el.textContent = String(msg || '');
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

function setAlert(msg) {
  const el = $('alert-banner');
  if (!msg) {
    el.textContent = '';
    el.classList.add('hidden');
  } else {
    el.textContent = String(msg);
    el.classList.remove('hidden');
  }
}

function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (typeof child === 'string') node.appendChild(document.createTextNode(child));
    else if (child) node.appendChild(child);
  }
  return node;
}

function populateCountrySelect() {
  const select = $('resi-country');
  clearNode(select);
  for (const c of COUNTRIES) {
    const label = c.code ? `${c.code} - ${c.name}` : c.name;
    select.appendChild(el('option', { value: c.code, text: label }));
  }
}

function updateSocks5Note() {
  const show = !engineIsFirefox
    && $('pf-protocol').value === 'socks5'
    && $('pf-user').value.trim().length > 0;
  $('socks5-auth-note').classList.toggle('hidden', !show);
}

function switchTab(tabName) {
  activeTab = tabName;
  document.querySelectorAll('.tab').forEach((btn) => {
    const on = btn.dataset.tab === tabName;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('panel-profiles').classList.toggle('hidden', tabName !== 'profiles');
  $('panel-crawlhub').classList.toggle('hidden', tabName !== 'crawlhub');
  $('panel-rules').classList.toggle('hidden', tabName !== 'rules');
}

function renderStatus() {
  const state = currentState;
  const active = getActiveProfile(state);

  const webrtcPill = $('webrtc-pill');
  const webrtcActive = Boolean(state.webrtcProtection) && state.mode !== 'direct';
  webrtcPill.textContent = webrtcActive ? 'WebRTC locked' : (state.webrtcProtection ? 'WebRTC ready' : 'WebRTC off');
  webrtcPill.className = `pill ${webrtcActive ? 'pill-ok' : 'pill-muted'}`;

  let bannerMsg = '';
  if (proxyControlLevel === 'controlled_by_other_extensions') {
    bannerMsg = 'Another browser extension currently controls proxy settings. Disable it to switch proxies here.';
  } else if (proxyControlLevel === 'not_controllable') {
    bannerMsg = 'Proxy settings are locked by browser policy.';
  } else if (state.lastAuthError) {
    bannerMsg = state.lastAuthError;
  } else if (loginConflicts(state).length) {
    bannerMsg = `Your rules use ${loginConflicts(state)[0]} with more than one login. The browser keeps one login per proxy server, so these sites can share one exit IP. Use one country per server in Rules.`;
  }
  setAlert(bannerMsg);
  $('ff-perm-banner').classList.toggle('hidden', !engineIsFirefox || firefoxHasHostPerm);

  const dot = $('status-dot');
  const title = $('status-title');
  const sub = $('status-sub');
  const btnDisconnect = $('btn-disconnect');
  const btnRotate = $('btn-rotate-resi');
  const btnCurl = $('btn-copy-curl');

  if (state.mode === 'fixed' && active) {
    dot.className = 'dot dot-on';
    title.textContent = active.name;
    sub.textContent = `${active.protocol.toUpperCase()} · ${active.host}:${active.port}`;
    btnDisconnect.classList.remove('hidden');
    btnCurl.classList.remove('hidden');
    const canRotate = active.id === 'crawlhub-residential-live' && Boolean(active.meta?.sticky);
    btnRotate.classList.toggle('hidden', !canRotate);
  } else if (state.mode === 'rules') {
    const enabledCount = state.rules.filter((r) => r.enabled !== false).length;
    dot.className = 'dot dot-rules';
    title.textContent = 'Auto-Switch active';
    sub.textContent = `${enabledCount} active domain ${enabledCount === 1 ? 'rule' : 'rules'}`;
    btnDisconnect.classList.remove('hidden');
    btnRotate.classList.add('hidden');
    btnCurl.classList.add('hidden');
  } else {
    dot.className = 'dot dot-off';
    title.textContent = 'Direct connection';
    sub.textContent = 'No proxy active';
    btnDisconnect.classList.add('hidden');
    btnRotate.classList.add('hidden');
    btnCurl.classList.add('hidden');
  }

  const ip = state.lastIpCheck;
  if (ip && ip.ip) {
    $('ip-value').textContent = ip.ip;
    const parts = [];
    if (ip.countryCode) parts.push(ip.countryCode);
    if (ip.city) parts.push(ip.city);
    if (ip.latencyMs) parts.push(`${ip.latencyMs}ms`);
    $('ip-meta').textContent = parts.join(' · ');
  } else {
    $('ip-value').textContent = 'Not checked';
    $('ip-meta').textContent = '';
  }
}

function openProfileForm(profile = null) {
  const form = $('profile-form');
  form.classList.remove('hidden');
  $('form-title').textContent = profile ? 'Edit proxy profile' : 'Add proxy profile';
  $('pf-id').value = profile?.id || '';
  $('pf-paste').value = '';
  $('pf-name').value = profile?.name || '';
  $('pf-protocol').value = profile?.protocol || 'http';
  $('pf-host').value = profile?.host || '';
  $('pf-port').value = profile?.port || '';
  $('pf-user').value = profile?.username || '';
  $('pf-pass').value = profile?.password || '';
  $('pf-country').value = profile?.country || '';
  $('pf-color').value = profile?.color || 'blue';
  updateSocks5Note();
  $('pf-paste').focus();
}

function closeProfileForm() {
  $('profile-form').classList.add('hidden');
  $('profile-form').reset();
  $('pf-id').value = '';
}

function renderProfiles() {
  const state = currentState;
  const searchInput = $('profile-search');
  searchInput.classList.toggle('hidden', state.profiles.length < 4);
  const query = searchInput.value.trim().toLowerCase();

  const container = $('profile-list');
  clearNode(container);

  const filtered = state.profiles.filter((p) => {
    if (!query) return true;
    return p.name.toLowerCase().includes(query)
      || p.host.toLowerCase().includes(query)
      || (p.country || '').toLowerCase().includes(query);
  });

  if (!filtered.length) {
    container.appendChild(el('div', {
      className: 'empty-state',
      text: state.profiles.length
        ? 'No profiles match your filter.'
        : 'No saved proxies yet. Click Add proxy or connect your CrawlHub account.',
    }));
    return;
  }

  for (const p of filtered) {
    const isActive = state.mode === 'fixed' && state.activeProfileId === p.id;
    const hex = COLOR_HEX[p.color] || '#2563eb';
    const addr = `${p.host}:${p.port}${p.username ? ' · auth' : ''}`;

    const item = el('div', { className: `profile-item${isActive ? ' is-active' : ''}` }, [
      el('div', { className: 'profile-main' }, [
        el('span', { className: 'color-tag', style: { backgroundColor: hex } }),
        el('div', { className: 'profile-text' }, [
          el('div', { className: 'profile-title-row' }, [
            el('span', { className: 'profile-name', text: p.name }),
            el('span', { className: 'proto-badge', text: p.protocol }),
            p.country ? el('span', { className: 'proto-badge', text: p.country }) : null,
          ]),
          el('div', { className: 'profile-addr mono', text: addr }),
        ]),
      ]),
      el('div', { className: 'profile-actions' }, [
        el('button', {
          type: 'button',
          className: `btn btn-xs ${isActive ? 'btn-danger-soft' : 'btn-primary'}`,
          text: isActive ? 'Stop' : 'Connect',
          onClick: () => (isActive ? disconnectProxy() : connectProfile(p.id)),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-ghost btn-xs',
          text: 'Edit',
          onClick: () => openProfileForm(p),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-ghost btn-xs',
          text: 'Del',
          onClick: () => deleteProfile(p.id),
        }),
      ]),
    ]);
    container.appendChild(item);
  }
}

function renderCrawlHub() {
  const state = currentState;
  const account = state.crawlhub?.account;
  $('ch-disconnected').classList.toggle('hidden', Boolean(account));
  $('ch-connected').classList.toggle('hidden', !account);

  if (!account) return;

  $('ch-email').textContent = account.profile?.email || 'Connected';
  $('ch-code').textContent = account.profile?.customerCode || '';
  const bal = Number(account.wallet?.balanceUsd ?? 0);
  $('ch-balance').textContent = `$${bal.toFixed(2)}`;
  const remGb = Number(account.residential?.remainingGb ?? 0);
  $('ch-resi-gb').textContent = `${remGb.toFixed(2)} GB`;
  const subs = Array.isArray(account.ispSubscriptions) ? account.ispSubscriptions : [];
  $('ch-isp-count').textContent = String(subs.length);

  const gwPill = $('ch-gw-pill');
  gwPill.textContent = account.residential?.gatewayOnline ? 'Gateway online' : 'Gateway check';
  gwPill.className = `pill ${account.residential?.gatewayOnline ? 'pill-ok' : 'pill-muted'}`;

  const hasPass = Boolean(account.residential?.hasSavedPassword);
  $('ch-no-resi-pass').classList.toggle('hidden', hasPass);
  $('ch-resi-controls').classList.toggle('hidden', !hasPass);

  const prefs = state.crawlhub?.resiPrefs || {};
  $('resi-country').value = prefs.country || '';
  $('resi-city').value = prefs.city || '';
  $('resi-mode').value = prefs.sticky ? 'sticky' : 'rotating';
  $('resi-ttl').value = String(prefs.sessionMinutes || 10);
  $('resi-ttl-wrap').classList.toggle('hidden', !prefs.sticky);

  const ispContainer = $('ch-isp-list');
  clearNode(ispContainer);
  if (!subs.length) {
    ispContainer.appendChild(el('div', {
      className: 'empty-state',
      text: 'No active static ISP proxy subscriptions.',
    }));
    return;
  }

  for (const sub of subs) {
    const first = sub.endpoints?.[0];
    const row = el('div', { className: 'isp-row' }, [
      el('div', { className: 'isp-info' }, [
        el('div', { className: 'isp-title', text: `${sub.location} (${sub.ipAmount} IPs)` }),
        el('div', { className: 'isp-sub', text: `${sub.status} · ${sub.authType === 'ip' ? 'IP whitelist' : 'User/pass'}` }),
      ]),
      el('div', { className: 'row-gap' }, [
        first ? el('button', {
          type: 'button',
          className: 'btn btn-primary btn-xs',
          text: 'Connect',
          onClick: () => connectIspEndpoint(sub, first),
        }) : null,
        sub.endpoints?.length ? el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-xs',
          text: 'Import',
          onClick: () => importIspSubscription(sub),
        }) : null,
      ]),
    ]);
    ispContainer.appendChild(row);
  }
}

function renderRules() {
  const state = currentState;
  const rulesMode = state.mode === 'rules';
  const toggleBtn = $('btn-toggle-rules');
  toggleBtn.textContent = rulesMode ? 'Active' : 'Enable';
  toggleBtn.className = `btn btn-sm ${rulesMode ? 'btn-danger-soft' : 'btn-primary'}`;

  const select = $('rule-profile');
  clearNode(select);
  select.appendChild(el('option', { value: 'DIRECT', text: 'Direct (bypass proxy)' }));
  for (const p of state.profiles) {
    select.appendChild(el('option', { value: p.id, text: p.name }));
  }
  if (state.activeTransientProfile) {
    select.appendChild(el('option', { value: state.activeTransientProfile.id, text: state.activeTransientProfile.name }));
  }

  const container = $('rules-list');
  clearNode(container);
  if (!state.rules.length) {
    container.appendChild(el('div', {
      className: 'empty-state',
      text: 'No domain routing rules yet. Add a domain pattern like *.example.com above.',
    }));
    return;
  }

  const nameById = Object.fromEntries(state.profiles.map((p) => [p.id, p.name]));
  if (state.activeTransientProfile) {
    nameById[state.activeTransientProfile.id] = state.activeTransientProfile.name;
  }

  for (const rule of state.rules) {
    const targetName = rule.profileId === 'DIRECT'
      ? 'Direct'
      : (nameById[rule.profileId] || 'Missing profile');
    container.appendChild(el('div', { className: 'rule-row' }, [
      el('div', { className: 'rule-main' }, [
        el('div', { className: 'rule-pattern mono', text: rule.pattern }),
        el('div', { className: 'rule-target', text: targetName }),
      ]),
      el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-xs',
        text: 'Remove',
        onClick: () => removeRule(rule.id),
      }),
    ]));
  }
}

function renderAll() {
  if (!currentState) return;
  renderStatus();
  renderProfiles();
  renderCrawlHub();
  renderRules();
}

async function refreshState() {
  const res = await sendRuntimeMessage({ type: 'GET_STATE' });
  if (!res?.ok) throw new Error(res?.error || 'Could not load extension state.');
  currentState = res.state;
  engineIsFirefox = Boolean(res.isFirefox);
  proxyControlLevel = res.proxyControl || 'controllable';
  firefoxHasHostPerm = res.hasHostPermission !== false;
  renderAll();
}

async function connectProfile(profileId) {
  const res = await sendRuntimeMessage({ type: 'CONNECT_PROFILE', profileId });
  if (!res?.ok) return showToast(res?.error || 'Could not connect proxy.');
  currentState = res.state;
  renderAll();
  showToast('Proxy connected.');
}

async function disconnectProxy() {
  const res = await sendRuntimeMessage({ type: 'DISCONNECT' });
  if (!res?.ok) return showToast(res?.error || 'Could not disconnect.');
  currentState = res.state;
  renderAll();
  showToast('Switched to direct connection.');
}

async function deleteProfile(profileId) {
  const nextProfiles = currentState.profiles.filter((p) => p.id !== profileId);
  const patch = { profiles: nextProfiles };
  if (currentState.activeProfileId === profileId) {
    patch.mode = 'direct';
    patch.activeProfileId = '';
  }
  const res = await sendRuntimeMessage({ type: 'UPDATE_STATE', patch });
  if (!res?.ok) return showToast(res?.error || 'Could not delete profile.');
  currentState = res.state;
  renderAll();
  showToast('Profile deleted.');
}

async function saveProfileFromForm(connectAfter = false) {
  const existingId = $('pf-id').value.trim();
  let sanitized;
  try {
    sanitized = sanitizeProfileInput({
      name: $('pf-name').value,
      protocol: $('pf-protocol').value,
      host: $('pf-host').value,
      port: $('pf-port').value,
      username: $('pf-user').value,
      password: $('pf-pass').value,
      country: $('pf-country').value,
      color: $('pf-color').value,
    }, existingId);
  } catch (err) {
    showToast(err.message);
    return;
  }

  const nextProfiles = existingId
    ? currentState.profiles.map((p) => (p.id === existingId ? sanitized : p))
    : [sanitized, ...currentState.profiles];

  const patch = { profiles: nextProfiles };
  if (connectAfter) {
    patch.mode = 'fixed';
    patch.activeProfileId = sanitized.id;
    patch.lastProfileId = sanitized.id;
    patch.lastAuthError = null;
  }

  const res = await sendRuntimeMessage({ type: 'UPDATE_STATE', patch });
  if (!res?.ok) return showToast(res?.error || 'Could not save profile.');
  currentState = res.state;
  closeProfileForm();
  renderAll();
  showToast(connectAfter ? 'Saved and connected.' : 'Profile saved.');
}

async function connectIspEndpoint(sub, endpoint) {
  const existing = currentState.profiles.find(
    (p) => p.host === endpoint.host && Number(p.port) === Number(endpoint.port)
  );
  const profile = sanitizeProfileInput({
    name: existing?.name || `CrawlHub ISP ${sub.country || sub.location} (${endpoint.host})`,
    protocol: endpoint.protocol || 'http',
    host: endpoint.host,
    port: endpoint.port,
    username: endpoint.username || '',
    password: endpoint.password || '',
    country: sub.country || '',
    color: existing?.color || 'teal',
    source: 'crawlhub-isp',
  }, existing?.id || '');
  const nextProfiles = existing
    ? currentState.profiles.map((p) => (p.id === existing.id ? profile : p))
    : [profile, ...currentState.profiles];
  const res = await sendRuntimeMessage({
    type: 'UPDATE_STATE',
    patch: {
      profiles: nextProfiles,
      mode: 'fixed',
      activeProfileId: profile.id,
      lastProfileId: profile.id,
      lastAuthError: null,
    },
  });
  if (!res?.ok) return showToast(res?.error || 'Could not connect ISP proxy.');
  currentState = res.state;
  renderAll();
  showToast('Connected to CrawlHub ISP proxy.');
}

async function importIspSubscription(sub) {
  const byEndpoint = new Map(currentState.profiles.map((p) => [`${p.host}:${p.port}`, p]));
  const updatedMap = new Map(currentState.profiles.map((p) => [p.id, p]));
  const added = [];
  let updatedCount = 0;

  for (let i = 0; i < sub.endpoints.length; i++) {
    const ep = sub.endpoints[i];
    const key = `${ep.host}:${ep.port}`;
    const existing = byEndpoint.get(key);
    if (existing) {
      if (existing.username !== (ep.username || '') || existing.password !== (ep.password || '')) {
        updatedMap.set(existing.id, {
          ...existing,
          username: ep.username || '',
          password: ep.password || '',
        });
        updatedCount++;
      }
      continue;
    }
    const created = sanitizeProfileInput({
      name: `CrawlHub ISP ${sub.country || sub.location} #${i + 1}`,
      protocol: ep.protocol || 'http',
      host: ep.host,
      port: ep.port,
      username: ep.username || '',
      password: ep.password || '',
      country: sub.country || '',
      color: 'teal',
      source: 'crawlhub-isp',
    });
    byEndpoint.set(key, created);
    added.push(created);
  }
  if (!added.length && !updatedCount) {
    showToast('All IPs from this list are already up to date.');
    return;
  }
  const nextProfiles = [...added, ...currentState.profiles.map((p) => updatedMap.get(p.id) || p)];
  const res = await sendRuntimeMessage({
    type: 'UPDATE_STATE',
    patch: { profiles: nextProfiles },
  });
  if (!res?.ok) return showToast(res?.error || 'Import failed.');
  currentState = res.state;
  renderAll();
  const msg = updatedCount && !added.length
    ? `Updated credentials for ${updatedCount} ISP ${updatedCount === 1 ? 'proxy' : 'proxies'}.`
    : `Imported ${added.length} ISP ${added.length === 1 ? 'proxy' : 'proxies'}${updatedCount ? ` (${updatedCount} updated)` : ''}.`;
  showToast(msg);
}

async function removeRule(ruleId) {
  const nextRules = currentState.rules.filter((r) => r.id !== ruleId);
  const res = await sendRuntimeMessage({ type: 'UPDATE_STATE', patch: { rules: nextRules } });
  if (!res?.ok) return showToast(res?.error || 'Could not remove rule.');
  currentState = res.state;
  renderAll();
  showToast('Rule removed.');
}

function wireEvents() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btn-open-options').addEventListener('click', () => ext.runtime.openOptionsPage());
  $('btn-open-bypass').addEventListener('click', () => ext.runtime.openOptionsPage());

  $('btn-grant-ff-perm').addEventListener('click', async () => {
    try {
      const granted = await callApi(ext.permissions.request.bind(ext.permissions), { origins: ['<all_urls>'] });
      firefoxHasHostPerm = Boolean(granted);
      renderStatus();
      showToast(granted ? 'Permission granted.' : 'Permission was not granted.');
    } catch {
      showToast('Could not request permission.');
    }
  });

  $('btn-disconnect').addEventListener('click', () => disconnectProxy());

  $('btn-rotate-resi').addEventListener('click', async () => {
    const btn = $('btn-rotate-resi');
    btn.disabled = true;
    try {
      const res = await sendRuntimeMessage({ type: 'ROTATE_CRAWLHUB_RESIDENTIAL' });
      if (!res?.ok) return showToast(res?.error || 'Could not rotate IP.');
      currentState = res.state;
      renderAll();
      showToast('Rotated to a new sticky IP session.');
    } finally {
      btn.disabled = false;
    }
  });

  $('btn-check-ip').addEventListener('click', async () => {
    const btn = $('btn-check-ip');
    btn.disabled = true;
    btn.textContent = 'Checking...';
    try {
      const res = await sendRuntimeMessage({ type: 'CHECK_IP' });
      if (!res?.ok) {
        showToast(res?.error || 'IP check failed.');
      } else {
        currentState = res.state;
        renderAll();
        showToast(`Exit IP: ${res.ipInfo.ip}`);
      }
    } finally {
      btn.disabled = false;
      btn.textContent = 'Check IP';
    }
  });

  $('btn-copy-curl').addEventListener('click', async () => {
    const active = getActiveProfile(currentState);
    if (!active) return;
    const tabUrl = await getActiveTabUrl();
    const cmd = buildCurlCommand(active, tabUrl || 'https://crawlhub.ai/tools/ip.json');
    try {
      await navigator.clipboard.writeText(cmd);
      showToast('Copied cURL command.');
    } catch {
      showToast('Clipboard copy failed.');
    }
  });

  $('btn-toggle-add').addEventListener('click', () => {
    const form = $('profile-form');
    if (form.classList.contains('hidden')) openProfileForm(null);
    else closeProfileForm();
  });

  $('btn-cancel-form').addEventListener('click', () => closeProfileForm());

  $('pf-paste').addEventListener('input', (e) => {
    const raw = e.target.value.trim();
    if (!raw) return;
    try {
      const parsed = parseProxyLine(raw, $('pf-protocol').value);
      if (!parsed) return;
      $('pf-protocol').value = parsed.protocol;
      $('pf-host').value = parsed.host;
      $('pf-port').value = String(parsed.port);
      $('pf-user').value = parsed.username;
      $('pf-pass').value = parsed.password;
      if (!$('pf-name').value.trim()) {
        $('pf-name').value = `${parsed.host}:${parsed.port}`;
      }
      updateSocks5Note();
    } catch {
      // Wait until the user finishes pasting or typing.
    }
  });

  $('pf-protocol').addEventListener('change', updateSocks5Note);
  $('pf-user').addEventListener('input', updateSocks5Note);
  $('profile-search').addEventListener('input', renderProfiles);

  $('profile-form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveProfileFromForm(false);
  });
  $('btn-save-connect').addEventListener('click', () => saveProfileFromForm(true));

  // CrawlHub account events
  $('btn-ch-open-keys').addEventListener('click', () => openExternalTab(CRAWLHUB_DASHBOARD_KEYS_URL));
  $('btn-ch-billing').addEventListener('click', () => openExternalTab(CRAWLHUB_DASHBOARD_BILLING_URL));
  $('link-ch-signup').addEventListener('click', (e) => {
    e.preventDefault();
    openExternalTab(`${CRAWLHUB_SITE}/start/`);
  });

  $('ch-key-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('btn-ch-connect');
    const apiKey = $('ch-api-key').value.trim();
    btn.disabled = true;
    btn.textContent = 'Connecting...';
    try {
      const res = await sendRuntimeMessage({ type: 'SYNC_CRAWLHUB', apiKey });
      if (!res?.ok) return showToast(res?.error || 'Connection failed.');
      currentState = res.state;
      $('ch-api-key').value = '';
      renderAll();
      showToast('CrawlHub account synced.');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Connect key';
    }
  });

  $('btn-ch-sync').addEventListener('click', async () => {
    const btn = $('btn-ch-sync');
    btn.disabled = true;
    try {
      const res = await sendRuntimeMessage({ type: 'SYNC_CRAWLHUB' });
      if (!res?.ok) return showToast(res?.error || 'Refresh failed.');
      currentState = res.state;
      renderAll();
      showToast('Account refreshed.');
    } finally {
      btn.disabled = false;
    }
  });

  $('btn-ch-signout').addEventListener('click', async () => {
    const res = await sendRuntimeMessage({ type: 'DISCONNECT_CRAWLHUB' });
    if (!res?.ok) return showToast(res?.error || 'Could not disconnect.');
    currentState = res.state;
    renderAll();
    showToast('CrawlHub API key removed.');
  });

  $('resi-mode').addEventListener('change', () => {
    $('resi-ttl-wrap').classList.toggle('hidden', $('resi-mode').value !== 'sticky');
  });

  $('btn-resi-connect').addEventListener('click', async () => {
    const country = $('resi-country').value;
    const city = $('resi-city').value.trim();
    const sticky = $('resi-mode').value === 'sticky';
    const sessionMinutes = Number($('resi-ttl').value || 10);
    if (city && !country) {
      showToast('Select a country before entering a city.');
      return;
    }
    const res = await sendRuntimeMessage({
      type: 'CONNECT_CRAWLHUB_RESIDENTIAL',
      country,
      city,
      sticky,
      sessionMinutes,
    });
    if (!res?.ok) return showToast(res?.error || 'Could not connect residential proxy.');
    currentState = res.state;
    renderAll();
    showToast('Connected to CrawlHub Residential.');
  });

  $('btn-resi-save').addEventListener('click', async () => {
    const account = currentState.crawlhub?.account;
    if (!account?.residential?.login || !account?.residential?.password) {
      return showToast('Residential credentials are not ready.');
    }
    try {
      const built = buildCrawlHubResidentialProfile({
        login: account.residential.login,
        password: account.residential.password,
        country: $('resi-country').value,
        city: $('resi-city').value.trim(),
        sticky: $('resi-mode').value === 'sticky',
        sessionMinutes: Number($('resi-ttl').value || 10),
      });
      const saved = { ...built, id: createProfileId() };
      const res = await sendRuntimeMessage({
        type: 'UPDATE_STATE',
        patch: { profiles: [saved, ...currentState.profiles] },
      });
      if (!res?.ok) return showToast(res?.error || 'Could not save profile.');
      currentState = res.state;
      renderAll();
      showToast('Saved to Profiles.');
    } catch (err) {
      showToast(err.message);
    }
  });

  // Rules events
  $('btn-toggle-rules').addEventListener('click', async () => {
    if (currentState.mode === 'rules') {
      await disconnectProxy();
    } else {
      const res = await sendRuntimeMessage({ type: 'ACTIVATE_RULES' });
      if (!res?.ok) return showToast(res?.error || 'Could not enable Auto-Switch.');
      currentState = res.state;
      renderAll();
      showToast('Auto-Switch enabled.');
    }
  });

  $('btn-rule-current-site').addEventListener('click', async () => {
    const url = await getActiveTabUrl();
    if (!url) return showToast('Open a website tab first.');
    try {
      const host = new URL(url).hostname;
      $('rule-pattern').value = host.startsWith('www.') ? `*.${host.slice(4)}` : host;
    } catch {
      showToast('Could not read current tab domain.');
    }
  });

  $('rule-quick-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pattern = sanitizeDomainPattern($('rule-pattern').value);
    const profileId = $('rule-profile').value;
    if (!pattern) return showToast('Enter a valid domain pattern (for example *.example.com).');
    if (!profileId) return showToast('Select a target proxy.');

    const rule = { id: createProfileId(), pattern, profileId, enabled: true };
    const res = await sendRuntimeMessage({
      type: 'UPDATE_STATE',
      patch: { rules: [rule, ...currentState.rules] },
    });
    if (!res?.ok) return showToast(res?.error || 'Could not add rule.');
    currentState = res.state;
    $('rule-pattern').value = '';
    renderAll();
    showToast('Rule added.');
  });
}

populateCountrySelect();
wireEvents();
refreshState().catch((err) => setAlert(err.message));
