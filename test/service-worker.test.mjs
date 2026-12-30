// Runs the real service worker against a fake Chrome whose login memory behaves like Chromium's: one login per proxy
// server, kept across an extension update, forgotten only by browsingData.remove.
import { strict as assert } from 'node:assert';
import test from 'node:test';

const GW = 'https://proxy.crawlhub.ai:8000';
const area = () => {
  const data = {};
  return {
    data,
    get: (keys, cb) => cb(structuredClone(Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, data[k]])))),
    set: (v, cb) => { Object.assign(data, structuredClone(v)); cb?.(); },
    remove: (keys, cb) => { for (const k of [keys].flat()) delete data[k]; cb?.(); },
  };
};
const event = () => { const fns = []; return { fns, addListener: (fn) => fns.push(fn) }; };
let load = 0;

async function boot({ local = area(), session = area() } = {}) {
  const ev = { auth: event(), message: event(), installed: event() };
  const env = { local, session, removed: [], onRemove: null };
  const setting = { get: (_, cb) => cb({ value: 'default', levelOfControl: 'controllable_by_this_extension' }), set: (_, cb) => cb?.(), clear: (_, cb) => cb?.() };
  const act = (_, cb) => cb?.();
  // One object for all boots: browser-api.js keeps the first one it sees.
  globalThis.chrome = Object.assign(globalThis.chrome || {}, {
    runtime: { id: 'x', lastError: null, onMessage: ev.message, onInstalled: ev.installed, onStartup: event() },
    storage: { local, session, onChanged: event() },
    proxy: { settings: setting, onProxyError: event() },
    privacy: { network: { webRTCIPHandlingPolicy: setting } },
    action: { setBadgeText: act, setBadgeBackgroundColor: act, setTitle: act, setBadgeTextColor: act },
    commands: { onCommand: event() },
    webRequest: { onAuthRequired: ev.auth, onCompleted: event(), onErrorOccurred: event() },
    browsingData: { remove: async (opt, types, cb) => { env.removed.push(opt); await env.onRemove?.(); cb?.(); } },
  });
  await import(`../src/background/service-worker.js?load=${++load}`);
  env.send = (msg) => new Promise((done) => { ev.message.fns[0](msg, { id: 'x' }, done); });
  env.connect = (username) => env.send({ type: 'CONNECT_PROFILE', profileId: 'crawlhub-residential-live', transientProfile: { id: 'crawlhub-residential-live', name: 'r', protocol: 'https', host: 'proxy.crawlhub.ai', port: 8000, username, password: username && 'pw' } });
  let n = 0;
  env.signIn = () => new Promise((done) => { ev.auth.fns[0]({ isProxy: true, requestId: String(++n), url: 'https://a.test/', challenger: { host: 'proxy.crawlhub.ai', port: 8000 } }, done); });
  env.update = async () => { for (const fn of ev.installed.fns) fn({ reason: 'update' }); await new Promise((r) => { setTimeout(r, 30); }); };
  return env;
}

test('a tab that signs in while the old login is cleared does not lose its record', async () => {
  const env = await boot();
  await env.connect('us');
  assert.equal((await env.signIn()).authCredentials.username, 'us');
  env.onRemove = () => env.signIn();
  await env.connect('de');
  env.onRemove = null;
  await env.connect('fr');
  assert.equal(env.removed.length, 2, 'the third login must reset the second one');
  assert.deepEqual(env.removed[1].origins, [GW]);
});

test('a login used before an extension update is still reset after it', async () => {
  const first = await boot();
  await first.connect('us');
  await first.signIn();
  const second = await boot({ local: first.local });
  await second.update();
  await second.connect('de');
  assert.equal(second.removed.length, 1);
});

test('stored records never contain the login', async () => {
  const env = await boot();
  await env.connect('secret-user');
  await env.signIn();
  assert.ok(env.session.data.usedProxyLogins[GW]);
  assert.ok(!JSON.stringify([env.session.data, env.local.data.usedProxyLogins]).includes('secret-user'));
});

test('an IP check that ends after the proxy changed is not saved for the new proxy', async () => {
  const env = await boot();
  await env.connect('us');
  const realFetch = globalThis.fetch;
  let reply;
  globalThis.fetch = () => new Promise((done) => { reply = () => done(Response.json({ ip: '198.51.100.7', country: 'US', country_code: 'US' })); });
  try {
    const check = env.send({ type: 'CHECK_IP' });
    while (!reply) await new Promise((r) => { setTimeout(r, 5); });
    await env.connect('de');
    reply();
    assert.equal((await check).ok, false);
    assert.equal((await env.send({ type: 'GET_STATE' })).state.lastIpCheck, null);
  } finally {
    globalThis.fetch = realFetch;
  }
});
