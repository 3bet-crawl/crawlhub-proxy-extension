import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = join(ROOT, 'dist', 'chrome');
const RAW_DIR = join(ROOT, 'store', 'assets', 'raw-shots');
mkdirSync(RAW_DIR, { recursive: true });

function resolveChromeBinary() {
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

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result?.value;
  }
  close() {
    this.ws?.close();
  }
}

async function waitExtId(port) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      for (const t of targets) {
        const m = String(t.url || '').match(/^chrome-extension:\/\/([a-p]{32})\/background\/service-worker\.js/);
        if (m) return m[1];
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Extension failed to load');
}

async function run() {
  const profileDir = mkdtempSync(join(tmpdir(), 'crawlhub-shots-'));
  const port = 19500 + Math.floor(Math.random() * 400);
  const chrome = spawn(resolveChromeBinary(), [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    `--disable-extensions-except=${EXT_DIR}`,
    `--load-extension=${EXT_DIR}`,
    'about:blank',
  ], { stdio: 'ignore' });

  try {
    const extId = await waitExtId(port);
    const popTarget = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(`chrome-extension://${extId}/popup/popup.html`)}`, { method: 'PUT' })).json();
    const pop = new Cdp(popTarget.webSocketDebuggerUrl);
    await pop.connect();
    await pop.send('Page.enable');
    await pop.send('Emulation.setDeviceMetricsOverride', { width: 380, height: 590, deviceScaleFactor: 2, mobile: false });
    await new Promise((r) => setTimeout(r, 500));

    // Seed clean realistic showcase data into local storage
    const demoState = {
      version: 1,
      mode: 'fixed',
      activeProfileId: 'demo-us',
      lastProfileId: 'demo-us',
      activeTransientProfile: null,
      profiles: [
        { id: 'demo-us', name: 'US Residential Sticky', protocol: 'https', host: 'proxy.crawlhub.ai', port: 8000, username: 'crh_demo__cc_us__sid_a1b2__min_30', password: 'demo', country: 'US', color: 'blue', source: 'crawlhub-residential' },
        { id: 'demo-de', name: 'DE Static ISP #1', protocol: 'http', host: '198.51.100.20', port: 8000, username: 'isp_de_01', password: 'demo', country: 'DE', color: 'teal', source: 'crawlhub-isp' },
        { id: 'demo-gb', name: 'UK Datacenter SOCKS5', protocol: 'socks5', host: '203.0.113.44', port: 1080, username: '', password: '', country: 'GB', color: 'amber', source: 'custom' },
      ],
      rules: [
        { id: 'r1', pattern: '*.example.com', profileId: 'demo-us', enabled: true },
        { id: 'r2', pattern: '*.eu-store.example', profileId: 'demo-de', enabled: true },
      ],
      fallbackProfileId: 'DIRECT',
      bypassList: ['localhost', '127.0.0.1', '::1', '*.local', '<local>'],
      webrtcProtection: true,
      crawlhub: { apiKey: '', account: null, resiPrefs: { country: 'US', city: '', sticky: true, sessionId: '', sessionMinutes: 10 } },
      lastIpCheck: { ip: '198.51.100.42', country: 'United States', countryCode: 'US', city: 'Ashburn', latencyMs: 138 },
      lastAuthError: null,
    };

    await pop.eval(`new Promise((r) => chrome.runtime.sendMessage({ type: 'UPDATE_STATE', patch: ${JSON.stringify(demoState)} }, r))`);
    await pop.send('Page.reload');
    await new Promise((r) => setTimeout(r, 600));

    writeFileSync(join(RAW_DIR, 'popup-profiles.png'), Buffer.from((await pop.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    await pop.eval(`document.querySelector('[data-tab="rules"]').click()`);
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(join(RAW_DIR, 'popup-rules.png'), Buffer.from((await pop.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

    await pop.eval(`document.querySelector('[data-tab="crawlhub"]').click()`);
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(join(RAW_DIR, 'popup-crawlhub.png'), Buffer.from((await pop.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    pop.close();

    const optTarget = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(`chrome-extension://${extId}/options/options.html`)}`, { method: 'PUT' })).json();
    const opt = new Cdp(optTarget.webSocketDebuggerUrl);
    await opt.connect();
    await opt.send('Page.enable');
    await opt.send('Emulation.setDeviceMetricsOverride', { width: 1120, height: 780, deviceScaleFactor: 2, mobile: false });
    await new Promise((r) => setTimeout(r, 500));
    writeFileSync(join(RAW_DIR, 'options.png'), Buffer.from((await opt.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    opt.close();
  } finally {
    chrome.kill('SIGTERM');
    await new Promise((r) => { chrome.once('exit', r); setTimeout(r, 1500); });
    try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
  }

  execFileSync('python3', [join(ROOT, 'scripts', 'make-store-screenshots.py')], { stdio: 'inherit' });
  rmSync(RAW_DIR, { recursive: true, force: true });
}

run().catch((err) => { console.error(err); process.exit(1); });
