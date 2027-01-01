# Integrating KPTV with a privately verified MAG gateway

## Task for the local LLM

Work on a branch of the **private gateway checkout that already verifies each box**. Bring in the complete `UI/` directory. Preserve the private changes and keep existing routes available for rollback. This package does not install itself. The following steps describe future changes in that private branch. No new login, device registration service or provider-side screen changes are assumed.

First locate the verified request context, active device registration, catalogue and guide readers, playback authorisation, media delivery enforcement and server shutdown hooks. Record the actual file and function names in the private change description. Confirm that **browser requests to the new portal origin** can use that existing verification path. A verified connection on another origin or inside another player does not establish that fact. If a mapping is missing, continue with isolated test data and leave the live route disabled.

## Mount one portal instance

Use Node.js 24. Instantiate the adapter once per server process. Keep the database in a writable private data directory outside the web root. Use the externally visible HTTPS origin without a path or trailing slash. Every write requires an Origin header matching that configured value. Preserve the real browser Origin through the proxy. If a firmware omits it, resolve compatibility before rollout. The example assumes an ES module at the repository root. An executable copy with its local import adjusted is in [mount.mjs](integration/mount.mjs). Import its mountPilot function or use the example below. The three parameters to `mountPilot` are supplied by your private code. The host router must already have selected the configured pilot origin and applied its normal request protections.

```js
import { createPortal } from "./UI/integration/adapter.js";

export function mountPilot(authorize, provider, handleOtherRequest) {
  const portal = createPortal({
    authorize,
    provider,
    database: process.env.KPTV_PORTAL_DB,
    origin: process.env.KPTV_PORTAL_ORIGIN
  });

  return {
    async route(req, res) {
      try {
        if (await portal.handle(req, res)) return;
        return await handleOtherRequest(req, res);
      } catch {
        if (res.headersSent) return res.destroy();
        res.writeHead(503, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store"
        });
        res.end(JSON.stringify({ error: "Service unavailable" }));
      }
    },
    close: () => portal.close()
  };
}
```

- Example settings are `KPTV_PORTAL_ORIGIN=https://tv.example.test` and `KPTV_PORTAL_DB=/var/lib/kptv/pilot.sqlite`. Use a dedicated pilot database, never the verification database. Define these environment variables in the host or pass equivalent validated configuration directly.
- Invoke `route` with the original Node request and response before generic forwarding, URL rewrites or middleware that consumes the JSON body. Preserve the original paths. Only an explicit `false` result from `handle` permits unrelated routing. Keep reserved portal paths out of legacy fallbacks. Use a 404 handler for unrelated paths on a dedicated pilot host unless they serve approved assets or media.
- The UI entry is `/stalker_portal/c/`. Keep the trailing slash for relative assets and the access recovery screen. Explicit entry files are /stalker_portal/c/index.php and /stalker_portal/c/index.html. The browser API lives at `/api/v1/me/` on the same origin. Keep the adapter, backend, tests, SQLite files and lab servers private. Do not serve the whole repository or `UI/` as a static directory.
- During shutdown stop accepting traffic, drain pending requests, then call `close()`. Start the pilot with one instance and persistent local storage. Confirm how viewer writes remain consistent before scaling across hosts.

The adapter uses `backend/store.js` for viewer state. Offers are disabled. Both `ads.slots.home` and `ads.slots.pause` are null. The general browser contract describes optional campaigns for a future implementation. The adapter does not cache provider data. Disable shared caching for all viewer API responses.

## Map the existing verification result

Implement `async authorize(req)` using the gateway's existing trusted verifier for the current request. For an active device return a fresh server-side context such as this synthetic example.

```json
{
  "tenantId": "operator-test",
  "accountId": "home-27",
  "profileId": "viewer-1",
  "deviceId": "box-a",
  "bindingId": "registration-84"
}
```

| Field | Map to |
|---|---|
| `tenantId` | Stable operator or installation namespace |
| `accountId` | Internal subscription owner |
| `profileId` | Server-selected viewer within that account. Use a stable account-local default if there is one viewer. |
| `deviceId` | Verified hardware registration reference |
| `bindingId` | Durable ID for this device assignment. Keep it through reboot, session refresh and ordinary plan changes. Issue a fresh value when ownership or registration changes. |

All five values must be nonempty strings. Never take them from a browser profile selector, MAC query parameter, IP address or unverified header. Additional private fields needed by the provider may stay in the server-side context. Return only the expected content fields from provider methods. Never spread the context into a browser response or log.

Return `null` when unauthenticated. For a blocked binding throw an error carrying numeric `status: 403`. A temporary verification failure should fail closed as a service error. Do not replace it with a sample viewer. Keep the existing gateway in charge of session renewal, revocation, concurrency and protection of state-changing requests.

## Implement the four provider methods

Use the exact field names in [CONTRACT.md](CONTRACT.md). The adapter calls JavaScript methods. These names do not specify new upstream HTTP paths.

| Method | Existing gateway operation and expected return |
|---|---|
| `catalogue(ctx)` | Read permitted channels and movies. Return the bootstrap `catalogue` object with both category lists. Assign contiguous zero-based UI indexes after filtering. Preserve stable prefixed keys for history and tuning. |
| `series(ctx)` | Return the bootstrap `series` array with entitled seasons and episodes. Return an empty array for a package without series. |
| `schedule(ctx, keys, fromMs, toMs)` | Return the bare array of authorised events overlapping the window. Use epoch milliseconds and the same channel keys as the catalogue. Include an event when `start < toMs && end > fromMs`. |
| `resolve(ctx, kind, key, format)` | Check current binding, item rights and stream limits at tune time. Return an authorised `{url, format, loop: false}` for the requested item. Keep provider credentials out of returned URLs. |

Use approved media and artwork URLs reachable by the box. A relative URL beginning with `/` resolves at the pilot origin, so arrange a matching route there. The adapter does not make an upstream player or CDN enforce revocation. Confirm enforcement at the actual media service, including existing streams.

## Boot sequence and verification

1. The MAG opens the portal directory. Static assets load, then the browser requests `GET /api/v1/me/bootstrap`. Inspect the status and response shape. Allow a maximum of 8 seconds for the total response and 2 seconds for the guide within that budget. The browser times out after 10 seconds.
2. The gateway resolves the device. The adapter returns the authorised catalogue, series, guide, viewer state and ad inventory. An empty package should still allow Settings. A listings outage must not grant access to additional items.
3. Favourite a channel. Verify `PATCH /api/v1/me/state` increments the revision and survives reload. A stale revision must return HTTP 409 with the current snapshot for that same binding.
4. Tune a channel and open a movie. Verify `POST /api/v1/me/playback` requests the correct stable key. Check actual playback separately from a successful API response.
5. Block the test device. On the next API 401 or 403 the UI should stop playback and show the access screen. Measure the independent media cutoff delay even if the UI makes no further requests.

## Pilot checklist

Run the [local regressions](README.md#verify-changes) first. Record lab, private staging and physical-box evidence separately.

- [ ] Two approved boxes on one account have independent favourites, recent channels, settings and resume positions. Revoking one leaves the other usable.
- [ ] A third package sees only its own titles. Denied or expired requests reveal no subscriber data. Reassignment does not recover the prior viewer's history.
- [ ] Confirm empty, VOD-only and large catalogues, long category lists, guide rollover, unavailable titles, timeout recovery and stream limits. Check the actual UI after a package change.
- [ ] On MAG254 and a newer target, record firmware, cold boot time, HTTPS certificate support, session persistence, remote arrows, OK, Back, favourites, numeric tuning, and Settings. Verify the actual HTTP methods and origin headers received from each box.
- [ ] Test live HLS or MP4 and movie and episode MP4, including audio, seek, resume, channel changes, grant renewal and stop. The current player uses HTML video. Document any required native player work before rollout.
- [ ] Verify only the pilot origin and enrolled test boxes receive this UI. Keep test logs free of credentials, media grants and raw device identifiers.

**Rollback.** Disable the pilot routing rule and restore the previous approved portal for the pilot devices. Drain the handler, close the adapter, invalidate pilot-only grants through the existing controls and retain the pilot database for recovery under the normal retention policy. Verify the original portal still boots and plays on an approved test box. Leave device registrations and unrelated routes intact.
