# CrawlHub Proxy Manager

Free, open-source browser proxy switcher for Chrome, Edge, and Firefox. Connect any HTTP, HTTPS, SOCKS4, or SOCKS5 proxy in one click, route specific domains with Auto-Switch PAC rules, block WebRTC IP leaks, and optionally sync your CrawlHub account for residential country/city/sticky rotation and static ISP proxy lists.

Website and documentation: https://crawlhub.ai/tools/proxy-extension/

## Features

- Works with any proxy provider (no account required): HTTP, HTTPS, SOCKS5, and SOCKS4.
- Quick paste & bulk import: paste `http://user:pass@host:port`, `host:port:user:pass`, `user:pass@host:port`, or `host:port`.
- Automatic proxy authentication (`407 Proxy Authentication Required`) with retry-loop protection.
- Auto-Switch domain rules: route specific domains (for example `*.example.com`) through chosen proxies while keeping other sites direct.
- Global bypass list (`localhost`, `127.0.0.1`, `::1`, `*.local`, `<local>`, plus custom domains).
- WebRTC leak protection (`disable_non_proxied_udp` while a proxy is active, restored automatically on disconnect).
- Live Exit IP check (`https://crawlhub.ai/tools/ip.json`) and 1-click Copy cURL for the active tab.
- Keyboard shortcut: `Alt+Shift+P` toggles the active proxy on or off.
- Optional CrawlHub account sync (via revocable `ch_mcp_...` API key): view wallet balance and residential GB remaining, connect CrawlHub Residential with country, city, and sticky session rotation (plus 1-click Rotate IP), and import or connect Static ISP proxies.

## Privacy & Security

- Zero telemetry, zero analytics scripts, and zero third-party tracking inside the extension.
- All profiles, credentials, domain rules, and your optional CrawlHub API key remain in local browser storage (`storage.local`).
- External requests happen only when you explicitly click Connect/Refresh on CrawlHub (`https://crawlhub.ai/mcp`) or Check IP (`https://crawlhub.ai/tools/ip.json`).
- Privacy policy: https://crawlhub.ai/legal/privacy/

## Install from Release ZIP (Unpacked)

1. Download the latest `crawlhub-proxy-manager-chrome-v*.zip` (Chrome / Edge / Brave) or `crawlhub-proxy-manager-firefox-v*.zip` (Firefox) from [GitHub Releases](https://github.com/3bet-crawl/crawlhub-proxy-extension/releases).
2. Extract the ZIP archive.
3. **Chrome / Edge**: open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and select the extracted folder.
4. **Firefox**: open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and choose `manifest.json`.

## Build and Test Locally

Requires Node.js 20+, Python 3 with Pillow (only if regenerating icons), and `zip`.

```bash
npm run icons   # Regenerate icons and store promo tile
npm run build   # Builds dist/chrome, dist/firefox, and release/*.zip
npm test        # Unit tests for parser, PAC generator, domain matching, and CrawlHub API client
npm run test:e2e # End-to-end test in real Google Chrome with local authenticated HTTP proxy
```

## Browser Protocol Notes

- Chromium browsers (Chrome, Edge, Brave) do not natively support username/password authentication on SOCKS5 proxies. Use HTTP/HTTPS or IP-whitelisted SOCKS5 on Chromium, or Firefox for authenticated SOCKS5.

## License

MIT
