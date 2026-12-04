# NinjaAuth Integration — NinjaURL Extension

> Source baseline: `dev` (`7c626d3a41de1bfc441fb900d18ab1c693a1f742`). This revision documents the V6 Background and Side Panel source inspected for the 4 December 2026 alignment; `master` was not revalidated in this pass.

## Responsibility split

- NinjaAuth owns OAuth Authorization Code + PKCE, code exchange, session lookup, and current-session logout.
- The Background Service Worker owns the SDK instance and initialization.
- The Background translates SDK results into Chrome runtime messages and owns the local UI cache.
- The Side Panel is a UI client; it does not implement OAuth or call Auth Worker session routes directly.

## Current Background integration

The Background on the reviewed `dev` branch loads the local NinjaAuth IIFE into its JavaScript runtime, creates one instance with `new NinjaAuth()`, and initializes it once with:

- Extension client ID.
- `chrome.identity.getRedirectURL("auth")`.
- `platform: "extension"`.
- `environment: "production"`.

The same instance is used for login, session lookup, and logout.

### Login

1. Call SDK `login()`.
2. Call SDK `getSession()`.
3. Require an authenticated result and user.
4. Save the user profile in `chrome.storage.local`.
5. Notify the UI with `USER_UPDATED`.

### Restore

1. Call SDK `getSession()` through `restoreSession()` during Background initialization or an explicit Side Panel `RESTORE_SESSION` request.
2. On a successful result, save the returned user profile to `chrome.storage.local` when authenticated; remove the cached profile for an unauthenticated result.
3. Propagate operational errors; do not convert network or server failures into an anonymous session.
4. The separate `getUser()` helper reads the stored profile for presentation, but the current `RESTORE_SESSION` path does not use that cached value to establish authentication.

The profile cache is presentation data. It is not consulted as a substitute for the live `getSession()` lookup in the current restore flow.

### Logout

1. Call SDK `logout()`.
2. Only after successful server confirmation, remove the cached user.
3. Notify the UI with the anonymous session.

If the SDK logout call fails, the current flow does not proceed to remove the cached user.

## Manual smoke checks reported by the project owner

On 4 November 2026, the project owner reported successful manual checks of:

- Login.
- Logout.
- Session recovery from the server.
- UI/session restoration from local storage.

These are owner-reported manual smoke checks, not automated test or CI evidence.

## Remaining integration checks

- [ ] Verify a cache hit makes no `/v1/session` request.
- [ ] Verify a cache miss performs `getSession()` and caches only an authenticated user.
- [ ] Verify a temporary server failure does not erase a cached user.
- [ ] Verify the cache-only result cannot authorize protected operations.
- [ ] Verify a live session check occurs before every protected operation.
- [ ] Verify cookie creation, retention, and clearing in Chrome.
- [ ] Verify credentialed CORS for the exact Extension origin.
- [ ] Verify Service Worker restart and session recovery.
- [ ] Verify login again after logout.

The reviewed SDK source declares `VERSION = "0.1.0"`; V6 consumes a locally bundled IIFE build. The exact source-to-bundle build provenance was not independently verified in this documentation pass.

See the SDK [Test Plan](https://github.com/HanamiSoftware/NinjaAuth-SDK/blob/dev/docs/TEST-PLAN.md) for the full integration matrix.
