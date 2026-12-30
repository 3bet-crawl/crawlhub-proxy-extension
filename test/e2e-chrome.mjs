import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = join(ROOT, 'dist', 'chrome');

const EXPECTED_USER = 'crawlhub_e2e';
const EXPECTED_PASS = 'p@ss_e2e_99';
const SECOND_USER = 'crawlhub_e2e_second';
const authFor = (user) => 'Basic ' + Buffer.from(`${user}:${EXPECTED_PASS}`).toString('base64');

function startAuthProxyServer() {
  const seen = { challenges: 0, authorizedUrls: [] };
  const server = http.createServer((req, res) => {
    const auth = req.headers['proxy-authorization'];
    const user = [EXPECTED_USER, SECOND_USER].find((u) => auth === authFor(u));
    if (!user) {
      seen.challenges += 1;
      res.writeHead(407, {
        'Proxy-Authenticate': 'Basic realm="CrawlHub E2E Proxy"',
        'Content-Type': 'text/plain',
      });
      res.end('Proxy Auth Required');
      return;
    }
    seen.authorizedUrls.push(req.url);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ proxied: true, url: req.url, user }));
  });

  return new Promise((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolvePromise({ server, port, seen });
    });
  });
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolvePromise, reject) => {
      this.ws.addEventListener('open', resolvePromise, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolvePromise, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolvePromise(msg.result);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, { resolvePromise, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval error');
    }
    return res.result?.value;
  }

  async close() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.close();
    }
  }
}

async function waitForJson(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function resolveChromeBinary() {
  if (process.env.CHROME_BIN && existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
  const pwRoot = join(homedir(), '.cache', 'ms-playwright');
  if (existsSync(pwRoot)) {
    const dirs = readdirSync(pwRoot).filter((d) => d.startsWith('chromium-')).sort().reverse();
    for (const d of dirs) {
      for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const candidate = join(pwRoot, d, sub);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return 'google-chrome';
}

async function waitForExtensionId(debugPort, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const targets = await waitForJson(`http://127.0.0.1:${debugPort}/json/list`, 3000);
    for (const t of targets) {
      const m = String(t.url || '').match(/^chrome-extension:\/\/([a-p]{32})\/background\/service-worker\.js/);
      if (m) return m[1];
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Timed out waiting for unpacked extension service worker to load.');
}

async function openTab(debugPort, url) {
  const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  assert.ok(res.ok, `Failed to open tab ${url}: HTTP ${res.status}`);
  return await res.json();
}

async function run() {
  const proxy = await startAuthProxyServer();
  const profileDir = mkdtempSync(join(tmpdir(), 'crawlhub-ext-e2e-'));
  const debugPort = 19222 + Math.floor(Math.random() * 1000);

  const chromeBin = resolveChromeBinary();
  const chrome = spawn(chromeBin, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${debugPort}`,
    `--disable-extensions-except=${EXT_DIR}`,
    `--load-extension=${EXT_DIR}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let chromeStderr = '';
  chrome.stderr.on('data', (d) => { chromeStderr += String(d); });

  try {
    const extId = await waitForExtensionId(debugPort);
    console.log(`Loaded unpacked extension in real Chrome: ${extId}`);

    // 1. Open Options page and verify UI + clear bypass list so 127.0.0.1 proxy tests cleanly
    const optionsTarget = await openTab(debugPort, `chrome-extension://${extId}/options/options.html`);
    const optCdp = new CdpSession(optionsTarget.webSocketDebuggerUrl);
    await optCdp.connect();
    await optCdp.send('Page.enable');
    await optCdp.send('Emulation.setDeviceMetricsOverride', { width: 1120, height: 800, deviceScaleFactor: 2, mobile: false });
    await new Promise((r) => setTimeout(r, 700));

    const optHeading = await optCdp.eval(`document.querySelector('h1')?.textContent`);
    assert.equal(optHeading, 'CrawlHub Proxy Manager');

    // Test bulk import via real Options UI
    await optCdp.eval(`(() => {
      const ta = document.getElementById('bulk-input');
      ta.value = 'http://demo:pw@proxy.crawlhub.ai:8000\\n198.51.100.20:8080:ispuser:isppass';
      document.getElementById('bulk-prefix').value = 'Demo Proxy';
      document.getElementById('btn-bulk-import').click();
    })()`);
    await new Promise((r) => setTimeout(r, 400));
    const bulkReport = await optCdp.eval(`document.getElementById('bulk-report').textContent`);
    assert.match(bulkReport, /Imported 2 proxies/);

    await optCdp.close();

    // 2. Open Popup page and drive the real Popup UI
    const popupTarget = await openTab(debugPort, `chrome-extension://${extId}/popup/popup.html`);
    const popCdp = new CdpSession(popupTarget.webSocketDebuggerUrl);
    await popCdp.connect();
    await popCdp.send('Page.enable');
    await popCdp.send('Emulation.setDeviceMetricsOverride', { width: 380, height: 580, deviceScaleFactor: 2, mobile: false });
    await new Promise((r) => setTimeout(r, 700));

    // Verify SOCKS5 auth warning on Chromium
    await popCdp.eval(`(() => {
      document.getElementById('btn-toggle-add').click();
      const proto = document.getElementById('pf-protocol');
      proto.value = 'socks5';
      proto.dispatchEvent(new Event('change'));
      const user = document.getElementById('pf-user');
      user.value = 'someuser';
      user.dispatchEvent(new Event('input'));
    })()`);
    const socksNoteHidden = await popCdp.eval(`document.getElementById('socks5-auth-note').classList.contains('hidden')`);
    assert.equal(socksNoteHidden, false, 'Chromium SOCKS5 auth warning should be visible');

    // Use Quick Paste to fill authenticated local HTTP proxy, then click Save and connect
    const proxyLine = `http://${EXPECTED_USER}:${encodeURIComponent(EXPECTED_PASS)}@127.0.0.1:${proxy.port}`;
    await popCdp.eval(`(() => {
      document.getElementById('pf-name').value = 'US Residential E2E';
      document.getElementById('pf-country').value = 'US';
      const paste = document.getElementById('pf-paste');
      paste.value = ${JSON.stringify(proxyLine)};
      paste.dispatchEvent(new Event('input'));
    })()`);
    const filledHost = await popCdp.eval(`document.getElementById('pf-host').value`);
    const filledPort = await popCdp.eval(`document.getElementById('pf-port').value`);
    const filledPass = await popCdp.eval(`document.getElementById('pf-pass').value`);
    assert.equal(filledHost, '127.0.0.1');
    assert.equal(filledPort, String(proxy.port));
    assert.equal(filledPass, EXPECTED_PASS);

    await popCdp.eval(`document.getElementById('btn-save-connect').click()`);
    await new Promise((r) => setTimeout(r, 500));

    // Verify Chrome's REAL proxy.settings and WebRTC privacy policy
    const applied = await popCdp.eval(`(async () => {
      const p = await new Promise((r) => chrome.proxy.settings.get({}, r));
      const w = await new Promise((r) => chrome.privacy.network.webRTCIPHandlingPolicy.get({}, r));
      return { proxy: p.value, webrtc: w.value };
    })()`);
    assert.equal(applied.proxy.mode, 'fixed_servers');
    assert.equal(applied.proxy.rules.singleProxy.host, '127.0.0.1');
    assert.equal(applied.proxy.rules.singleProxy.port, proxy.port);
    assert.equal(applied.webrtc, 'disable_non_proxied_udp');

    // 3. Navigate a real browser tab through the authenticated proxy!
    const testTab = await openTab(debugPort, 'http://crawlhub-e2e-check.invalid/verify-fixed');
    const tabCdp = new CdpSession(testTab.webSocketDebuggerUrl);
    await tabCdp.connect();
    await new Promise((r) => setTimeout(r, 1200));
    const bodyText = await tabCdp.eval(`document.body?.innerText || ''`);
    const parsedBody = JSON.parse(bodyText);
    assert.equal(parsedBody.proxied, true);
    assert.equal(parsedBody.user, EXPECTED_USER);
    assert.ok(proxy.seen.challenges >= 1, 'Proxy should have issued a 407 challenge');
    assert.ok(proxy.seen.authorizedUrls.some((u) => u.includes('/verify-fixed')), 'Proxy should have received authorized fixed request');
    console.log(`Verified real Chrome traffic routed through authenticated HTTP proxy (407 auto-handled): ${bodyText}`);

    // 3b. A second login on the SAME proxy server must be used at once (country change and Rotate IP only change the
    // username). Chrome remembers the first login, so this fails when the extension does not reset it. Then back again.
    const visit = async (path) => {
      await tabCdp.send('Page.navigate', { url: `http://crawlhub-e2e-check.invalid/${path}` });
      await new Promise((r) => setTimeout(r, 1200));
      return JSON.parse(await tabCdp.eval(`document.body?.innerText || ''`)).user;
    };
    await popCdp.eval(`(() => {
      document.getElementById('btn-toggle-add').click();
      document.getElementById('pf-name').value = 'Second login E2E';
      const paste = document.getElementById('pf-paste');
      paste.value = ${JSON.stringify(proxyLine.replace(EXPECTED_USER, SECOND_USER))};
      paste.dispatchEvent(new Event('input'));
      document.getElementById('btn-save-connect').click();
    })()`);
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(await visit('second-login'), SECOND_USER, 'the new proxy login must replace the remembered one');
    await popCdp.eval(`[...document.querySelectorAll('.profile-item')].find((i) => i.textContent.includes('US Residential E2E')).querySelector('.btn-primary').click()`);
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(await visit('first-login-again'), EXPECTED_USER, 'switching back must use the first login again');
    console.log('Verified a new login on the same proxy server replaces the one Chrome remembers.');

    // 4. Test Auto-Switch domain rules (PAC mode) in real Chrome!
    await popCdp.eval(`(() => {
      document.querySelector('[data-tab="rules"]').click();
    })()`);
    await new Promise((r) => setTimeout(r, 250));
    await popCdp.eval(`(() => {
      document.getElementById('rule-pattern').value = '*.pac-e2e.invalid';
      const sel = document.getElementById('rule-profile');
      const opt = [...sel.options].find((o) => o.textContent === 'US Residential E2E');
      sel.value = opt.value;
      document.getElementById('rule-quick-form').dispatchEvent(new Event('submit', { cancelable: true }));
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    await popCdp.eval(`document.getElementById('btn-toggle-rules').click()`);
    await new Promise((r) => setTimeout(r, 400));

    const pacApplied = await popCdp.eval(`new Promise((r) => chrome.proxy.settings.get({}, (v) => r(v.value)))`);
    assert.equal(pacApplied.mode, 'pac_script');
    assert.ok(pacApplied.pacScript.data.includes('*.pac-e2e.invalid'));

    // Navigate to PAC-matched domain and verify authenticated proxy receives it
    await tabCdp.send('Page.enable');
    await tabCdp.send('Page.navigate', { url: 'http://app.pac-e2e.invalid/verify-pac' });
    await new Promise((r) => setTimeout(r, 1200));
    const pacBody = JSON.parse(await tabCdp.eval(`document.body?.innerText || ''`));
    assert.equal(pacBody.proxied, true);
    assert.ok(proxy.seen.authorizedUrls.some((u) => u.includes('/verify-pac')), 'PAC rule should route matched domain through auth proxy');
    console.log('Verified real Chrome Auto-Switch PAC routing with automatic proxy authentication.');

    // 5. Disconnect and verify proxy + WebRTC reset cleanly
    await popCdp.eval(`document.getElementById('btn-disconnect').click()`);
    await new Promise((r) => setTimeout(r, 400));
    const cleared = await popCdp.eval(`(async () => {
      const p = await new Promise((r) => chrome.proxy.settings.get({}, r));
      const w = await new Promise((r) => chrome.privacy.network.webRTCIPHandlingPolicy.get({}, r));
      return { proxyMode: p.value.mode, webrtc: w.value };
    })()`);
    assert.notEqual(cleared.proxyMode, 'fixed_servers');
    assert.notEqual(cleared.proxyMode, 'pac_script');
    assert.equal(cleared.webrtc, 'default');
    console.log('Verified Disconnect clears proxy settings and restores WebRTC default policy.');

    await tabCdp.close();
    await popCdp.close();
  } finally {
    chrome.kill('SIGTERM');
    await new Promise((r) => {
      chrome.once('exit', r);
      setTimeout(r, 1500);
    });
    proxy.server.close();
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // ignore temp dir cleanup race
    }
    if (chromeStderr && process.env.DEBUG_CHROME) console.error(chromeStderr);
  }
}

run().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
