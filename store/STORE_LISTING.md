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

CrawlHub Proxy Manager is a lightweight, open-source proxy switcher for Chrome, Edge, and Firefox. It works with HTTP, HTTPS, SOCKS5, and SOCKS4 proxies from any provider, with no account required, and adds optional one-click sync for CrawlHub accounts.

What you can do:
- Switch between your proxy profiles in one click, and turn the last one on or off with Alt+Shift+P.
- Paste any common proxy format (http://user:pass@host:port, host:port:user:pass, user:pass@host:port, or host:port) or bulk-import proxy lists.
- Sign in to HTTP and HTTPS proxies automatically, without repeated browser sign-in popups.
- Route specific domains through chosen proxies using Auto-Switch rules (for example *.example.com) while keeping local and bypass domains direct.
- Block WebRTC non-proxied UDP IP leaks automatically while connected to a proxy.
- Verify your live exit IP, country, city, and latency in one click, and copy a ready cURL command for the current tab.
- Optionally connect a CrawlHub API key (ch_mcp_...) from your dashboard to check wallet and residential GB balance, select country, city, and sticky session duration, rotate sticky IPs in one click, and import Static ISP proxies.

Good to know:
- Chrome and Edge cannot sign in to SOCKS5 proxies with a username and password. Use HTTP or HTTPS, or a SOCKS5 proxy that allows your IP.
- The browser uses one login per proxy server at a time, so rules cannot use two countries of the same gateway at once.

Privacy:
- No analytics, no tracking, and no third-party scripts in the extension.
- Profiles, proxy logins, rules, and the optional API key are stored in your browser. The extension sends a proxy login only to its own proxy server. With an HTTPS proxy the login is encrypted on the way; with an HTTP proxy it is not.
- Copy cURL puts the proxy login on your clipboard when you click it. The API key is sent only to crawlhub.ai, when you click Connect key or Refresh.
- Check IP asks crawlhub.ai for your current IP address and its approximate location.

## Single Purpose

Manage the browser's proxy connection: save proxies, switch between them, choose which sites use them, and check the resulting exit IP.

## Remote Code

No. All code is in the package. The extension loads no remote scripts and does not use eval.

## Permission Justifications (for Store Reviewers)

- `proxy`: Required to apply the user's selected proxy server, bypass list, or Auto-Switch PAC script to browser network traffic.
- `webRequest` + `webRequestAuthProvider` (Chrome/Edge) / `webRequestBlocking` (Firefox): Required to supply saved proxy credentials when a configured proxy responds with HTTP 407 Proxy Authentication Required (`details.isProxy === true` only; never touches website authentication).
- `host_permissions: <all_urls>`: Required by browser `webRequest.onAuthRequired` so authenticated proxies work on any website the user visits.
- `privacy`: Required to toggle `webRTCIPHandlingPolicy` (`disable_non_proxied_udp`) while a proxy is active and WebRTC leak protection is on. It is on by default, and the user can turn it off in Settings.
- `browsingData`: Required to make Chrome forget the old proxy login when the user picks another country, rotates the IP, or connects another login on the same proxy server. Without it Chrome keeps the old exit IP. The call names only the proxy server's origin and only the time since that login was first used. Chrome clears cookies for the whole registrable domain of that origin, so it can sign the user out of that proxy provider's website. History, saved passwords, and cookies of other sites are not touched.
- `storage`: Required to persist user-created proxy profiles, domain rules, bypass lists, and preferences locally in `storage.local`.
- `activeTab`: Required only when the user clicks "Copy cURL" or "Use current tab" in the popup to read the active tab's URL/hostname.

## Data Disclosure (Chrome Web Store / Edge)

Chrome counts data that stays on the device too, so tick these types:

- **Personally identifiable information**: with a CrawlHub key, the account email, customer code, and workspace name are loaded from crawlhub.ai and stored in the browser.
- **Authentication information**: proxy usernames and passwords, and the optional CrawlHub API key.
- **Location**: Check IP returns the current IP address, country, and city. The last result is stored in the browser.
- **Financial and payment information**: with a CrawlHub key, the wallet balance. No card data.
- **Web history**: the extension reads the address of the current tab when the user clicks "Copy cURL" or "Use current tab", and the address of a request that a proxy asks a login for. It does not save or send a list of visited sites. Sites that the user adds as rules are stored in the browser.

Not handled: health information, personal communications, user activity (clicks, keystrokes), website content.

Requests the extension makes, all started by a click:
  1. `https://crawlhub.ai/tools/ip.json` on "Check IP".
  2. `https://crawlhub.ai/mcp` on "Connect key" or "Refresh", with the user's own CrawlHub API key.

While a proxy is on, browser traffic goes through the proxy that the user chose, except sites on the bypass list and sites that Auto-Switch rules send direct.

Certifications: data is not sold, not used for anything unrelated to the extension, and not used for creditworthiness or lending.
