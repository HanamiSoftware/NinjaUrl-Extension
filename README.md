# NinjaURL - Smart NinjaLinks for Builders

## Stop using dumb links

NinjaURL turns ordinary URLs into short, programmable links, with a Chrome Extension designed for fast workflows.

## What it does

### Link creation
- Generate short links through the NinjaURL API.
- Create and manage links from the browser.
- Keep recent links available in the Extension interface.

### Chrome Extension
- One-click shortening from the active tab.
- Side Panel interface for account state and recent links.
- Background Service Worker coordinates API requests and authentication.

### Centralized authentication with NinjaAuth
- The Extension delegates login, session lookup, and logout to the NinjaAuth SDK.
- Ninja Connect owns shared identity and the server-side session.
- The Background Service Worker adapts SDK results to Chrome runtime messages.
- The Side Panel remains a UI client; it does not implement OAuth or own the authentication protocol.

## Current authentication integration status

- NinjaAuth integration is present in V6 on the reviewed `dev` branch. The Background Service Worker resolves the current session through `auth.getSession()` during startup; the profile cache is updated after that lookup and is not used as a cache-first authentication path.
- `chrome.storage.local` stores a user profile for presentation, but `restoreSession()` does not trust that cache: it calls NinjaAuth `getSession()` and propagates operational failures. A cached profile alone is not evidence of a live session.
- The reviewed NinjaAuth SDK source reports version `0.1.0`; V6 loads its local IIFE bundle (`v6/libs/NinjaAuth-iife.global.js`).
- Extension build, Chrome functional tests, and live cookie/CORS end-to-end verification remain open.

See [NinjaAuth Extension Integration](docs/NINJAAUTH-INTEGRATION.md) for the runtime contract and verification checklist, and [Project Status](docs/PROJECT-STATUS.md) for the current V6/V7 boundaries and P0 security finding.

## Architecture principles

- Ninja Connect provides shared identity and broker-side authentication.
- NinjaAuth owns the client-side authentication flow and platform-specific session client calls.
- NinjaURL Workers own the NinjaURL application session, product profile, capabilities, links, and business rules.
- Authentication and application authorization remain separate.

## What's coming

- Expanded public API and developer workflows.
- More advanced link behavior and analytics.
- Further SDK and ecosystem integrations.

## Project status

The MVP is under active development. The priority is to verify the authentication lifecycle, Extension build, and API behavior before declaring a public release.
