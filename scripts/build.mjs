import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const DIST = join(ROOT, 'dist');
const RELEASE = join(ROOT, 'release');

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;

function ensureIcons() {
  const expected = ['icon-16.png', 'icon-32.png', 'icon-48.png', 'icon-128.png'];
  const missing = expected.some((name) => !existsSync(join(SRC, 'icons', name)));
  if (missing) {
    execFileSync('python3', [join(ROOT, 'scripts', 'generate-icons.py')], { stdio: 'inherit' });
  }
}

function buildTarget(target, manifestName) {
  const outDir = join(DIST, target);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  for (const folder of ['background', 'icons', 'lib', 'options', 'popup']) {
    cpSync(join(SRC, folder), join(outDir, folder), { recursive: true });
  }

  const manifest = JSON.parse(readFileSync(join(SRC, 'manifests', manifestName), 'utf8'));
  manifest.version = version;
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  mkdirSync(RELEASE, { recursive: true });
  const zipName = `crawlhub-proxy-manager-${target}-v${version}.zip`;
  const zipPath = join(RELEASE, zipName);
  rmSync(zipPath, { force: true });
  execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: outDir, stdio: 'inherit' });

  console.log(`Built dist/${target} and release/${zipName}`);
}

ensureIcons();
buildTarget('chrome', 'manifest.chrome.json');
buildTarget('firefox', 'manifest.firefox.json');
