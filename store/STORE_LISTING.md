# Store Listing Assets & Copy

Use this copy when submitting CrawlHub Proxy Manager to Chrome Web Store, Microsoft Edge Add-ons, and Firefox Add-ons (AMO).

## Basic Details

- **Name**: CrawlHub Proxy Manager
- **Short Summary (max 132 chars)**:
  Free HTTP, HTTPS, and SOCKS5 proxy switcher with domain rules, WebRTC leak protection, live IP check, and optional CrawlHub sync.
- **Category**: Developer Tools (Chrome/Edge) / Privacy & Security or Web Development (Firefox)
- **Homepage URL**: `https://crawlhub.ai/tools/proxy-extension/`
- **Support URL**: `https://crawlhub.ai/support/`
- **Privacy Policy URL**: `https://crawlhub.ai/legal/privacy/`
- **Source Code URL**: `https://github.com/3bet-crawl/crawlhub-proxy-extension`

## Full Description

CrawlHub Proxy Manager is a lightweight, open-source proxy switcher for Chrome, Edge, and Firefox. It works with any HTTP, HTTPS, SOCKS5, or SOCKS4 proxy provider with no account required, and adds optional one-click sync for CrawlHub accounts.

What you can do:
- Switch between unlimited custom proxy profiles in one click or with Alt+Shift+P.
- Paste any common proxy format (http://user:pass@host:port, host:port:user:pass, user:pass@host:port, or host:port) or bulk-import proxy lists.
- Handle proxy authentication automatically without repeated browser sign-in popups.
- Route specific domains through chosen proxies using Auto-Switch rules (for example *.example.com) while keeping local and bypass domains direct.
- Block WebRTC non-proxied UDP IP leaks automatically while connected to a proxy.
- Verify your live exit IP, country, city, and latency in one click, and copy a ready cURL command for the current tab.
- Optionally connect a CrawlHub API key (ch_mcp_...) from your dashboard to check wallet and residential GB balance, select country, city, and sticky session duration, rotate sticky IPs in one click, and import Static ISP proxies.

Privacy:
- No analytics, no tracking, and no third-party scripts.
- Profiles, proxy credentials, rules, and optional API keys stay strictly in local browser storage.

## Permission Justifications (for Store Reviewers)

- `proxy`: Required to apply the user's selected proxy server, bypass list, or Auto-Switch PAC script to browser network traffic.
- `webRequest` + `webRequestAuthProvider` (Chrome/Edge) / `webRequestBlocking` (Firefox): Required to supply saved proxy credentials when a configured proxy responds with HTTP 407 Proxy Authentication Required (`details.isProxy === true` only; never touches website authentication).
- `host_permissions: <all_urls>`: Required by browser `webRequest.onAuthRequired` so authenticated proxies work on any website the user visits.
- `privacy`: Required to toggle `webRTCIPHandlingPolicy` (`disable_non_proxied_udp`) when the user enables WebRTC leak protection while a proxy is active.
- `storage`: Required to persist user-created proxy profiles, domain rules, bypass lists, and preferences locally in `storage.local`.
- `activeTab`: Required only when the user clicks "Copy cURL" or "Use current tab" in the popup to read the active tab's URL/hostname.

## Data Disclosure (Chrome Web Store / Edge / Firefox)

- Does the extension collect or transmit user browsing history, website content, or analytics? **No.**
- Only explicit user-triggered requests are sent:
  1. `https://crawlhub.ai/tools/ip.json` when the user clicks "Check IP" to display their active exit IP and country.
  2. `https://crawlhub.ai/mcp` when the user enters their own CrawlHub API key and clicks "Connect key" or "Refresh" to sync their account proxies.
