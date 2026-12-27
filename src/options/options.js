import { sendRuntimeMessage } from '../lib/browser-api.js';
import { DEFAULT_BYPASS_LIST } from '../lib/constants.js';
import { sanitizeDomainPattern } from '../lib/pac-generator.js';
import { parseBypassList, parseProxyBulk } from '../lib/proxy-parser.js';
import { createProfileId, RESERVED_PROFILE_IDS, sanitizeProfileInput, serializeExport } from '../lib/storage.js';

let currentState = null;
const $ = (id) => document.getElementById(id);

function showBanner(msg) {
  const el = $('status-banner');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showBanner._t);
  showBanner._t = setTimeout(() => el.classList.add('hidden'), 3500);
}

function clearNode(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function render() {
  if (!currentState) return;
  $('opt-webrtc').checked = Boolean(currentState.webrtcProtection);
  $('opt-bypass').value = (currentState.bypassList || []).join('\n');

  const fallback = $('opt-fallback');
  clearNode(fallback);
  const directOpt = document.createElement('option');
  directOpt.value = 'DIRECT';
  directOpt.textContent = 'Direct connection';
  fallback.appendChild(directOpt);

  for (const p of currentState.profiles) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    fallback.appendChild(opt);
  }
  if (currentState.activeTransientProfile) {
    const opt = document.createElement('option');
    opt.value = currentState.activeTransientProfile.id;
    opt.textContent = currentState.activeTransientProfile.name;
    fallback.appendChild(opt);
  }
  fallback.value = currentState.fallbackProfileId || 'DIRECT';

  const list = $('opt-rules-list');
  clearNode(list);
  if (!currentState.rules.length) {
    const empty = document.createElement('p');
    empty.className = 'muted-note';
    empty.textContent = 'No domain routing rules configured yet. Add rules in the extension popup under Rules.';
    list.appendChild(empty);
    return;
  }

  const nameById = Object.fromEntries(currentState.profiles.map((p) => [p.id, p.name]));
  if (currentState.activeTransientProfile) {
    nameById[currentState.activeTransientProfile.id] = currentState.activeTransientProfile.name;
  }
  for (const r of currentState.rules) {
    const row = document.createElement('div');
    row.className = 'rule-item';

    const left = document.createElement('div');
    left.className = 'rule-left';

    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = r.enabled !== false;
    chk.addEventListener('change', async () => {
      const nextRules = currentState.rules.map((item) =>
        item.id === r.id ? { ...item, enabled: chk.checked } : item
      );
      await updateState({ rules: nextRules }, 'Rule updated.');
    });

    const pat = document.createElement('span');
    pat.className = 'rule-pattern mono';
    pat.textContent = r.pattern;

    const target = document.createElement('span');
    target.className = 'rule-target';
    target.textContent = r.profileId === 'DIRECT' ? 'Direct' : (nameById[r.profileId] || 'Missing profile');

    left.append(chk, pat, target);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn btn-ghost';
    del.textContent = 'Remove';
    del.addEventListener('click', async () => {
      const nextRules = currentState.rules.filter((item) => item.id !== r.id);
      await updateState({ rules: nextRules }, 'Rule removed.');
    });

    row.append(left, del);
    list.appendChild(row);
  }
}

async function load() {
  const res = await sendRuntimeMessage({ type: 'GET_STATE' });
  if (!res?.ok) throw new Error(res?.error || 'Could not load settings.');
  currentState = res.state;
  render();
}

async function updateState(patch, successMsg) {
  const res = await sendRuntimeMessage({ type: 'UPDATE_STATE', patch });
  if (!res?.ok) return showBanner(res?.error || 'Save failed.');
  currentState = res.state;
  render();
  if (successMsg) showBanner(successMsg);
}

$('opt-webrtc').addEventListener('change', () => {
  updateState({ webrtcProtection: $('opt-webrtc').checked }, 'WebRTC setting saved.');
});

$('btn-save-bypass').addEventListener('click', () => {
  const list = parseBypassList($('opt-bypass').value);
  updateState({ bypassList: list }, `Saved ${list.length} bypass entries.`);
});

$('btn-reset-bypass').addEventListener('click', () => {
  updateState({ bypassList: [...DEFAULT_BYPASS_LIST] }, 'Bypass list reset to defaults.');
});

$('opt-fallback').addEventListener('change', () => {
  updateState({ fallbackProfileId: $('opt-fallback').value }, 'Auto-Switch fallback updated.');
});

$('btn-bulk-import').addEventListener('click', async () => {
  const text = $('bulk-input').value.trim();
  if (!text) return showBanner('Paste at least one proxy line first.');

  const proto = $('bulk-proto').value;
  const color = $('bulk-color').value;
  const prefix = $('bulk-prefix').value.trim();
  const { items, errors } = parseProxyBulk(text, proto);

  if (!items.length) {
    $('bulk-report').textContent = errors.length
      ? `0 imported. Line ${errors[0].line}: ${errors[0].message}`
      : 'No valid proxy lines found.';
    return;
  }

  const added = items.map((p, idx) => sanitizeProfileInput({
    ...p,
    name: prefix ? `${prefix} #${idx + 1}` : `${p.host}:${p.port}`,
    color,
    source: 'bulk-import',
  }));

  await updateState({ profiles: [...added, ...currentState.profiles] }, `Imported ${added.length} proxies.`);
  $('bulk-input').value = '';
  $('bulk-report').textContent = errors.length
    ? `Imported ${added.length}. Skipped ${errors.length} invalid ${errors.length === 1 ? 'line' : 'lines'} (first: line ${errors[0].line}).`
    : `Imported ${added.length} proxies.`;
});

$('btn-export-json').addEventListener('click', () => {
  const includePasswords = $('opt-export-pass').checked;
  const payload = serializeExport(currentState, { includePasswords });
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `crawlhub-proxy-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showBanner('Backup downloaded.');
});

$('input-import-json').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.profiles)) {
      throw new Error('Invalid backup file.');
    }
    const existingIds = new Set(currentState.profiles.map((p) => p.id));
    const idMap = new Map();
    const importedProfiles = [];
    for (const raw of parsed.profiles) {
      try {
        const rawId = typeof raw?.id === 'string' ? raw.id.trim() : '';
        const needsNewId = !rawId || RESERVED_PROFILE_IDS.has(rawId) || existingIds.has(rawId);
        const assignedId = needsNewId ? createProfileId() : rawId;
        const clean = sanitizeProfileInput(raw, assignedId);
        existingIds.add(clean.id);
        if (rawId) idMap.set(rawId, clean.id);
        importedProfiles.push(clean);
      } catch {
        // Skip invalid entry
      }
    }
    const importedRules = Array.isArray(parsed.rules)
      ? parsed.rules
          .map((r) => {
            const rawTarget = String(r?.profileId || 'DIRECT');
            const mappedTarget = rawTarget === 'DIRECT'
              ? 'DIRECT'
              : (idMap.get(rawTarget) || (existingIds.has(rawTarget) && !RESERVED_PROFILE_IDS.has(rawTarget) ? rawTarget : ''));
            return {
              id: createProfileId(),
              pattern: sanitizeDomainPattern(r?.pattern),
              profileId: mappedTarget,
              enabled: r?.enabled !== false,
            };
          })
          .filter((r) => r.pattern && r.profileId)
      : [];

    const patch = {
      profiles: [...importedProfiles, ...currentState.profiles],
      rules: [...importedRules, ...currentState.rules],
    };
    if (Array.isArray(parsed.bypassList)) {
      patch.bypassList = parseBypassList(parsed.bypassList);
    }
    await updateState(patch, `Restored ${importedProfiles.length} profiles and ${importedRules.length} rules.`);
  } catch (err) {
    showBanner(err instanceof Error ? err.message : 'Could not read backup JSON.');
  } finally {
    e.target.value = '';
  }
});

load().catch((err) => showBanner(err.message));
