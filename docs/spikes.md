# Spikes S1-S4

Record of what the Forge platform actually did on a development Confluence Cloud site, 2026-11-30. Later tasks read payload paths, endpoint shapes and `asApp`/`asUser` choices from here.

App: Edit Guard, id `ari:cloud:ecosystem::app/a95af27b-5167-48a3-ad26-367b4a3f5107`, environment `development`, one site install (Confluence). App user account `712020:484b5e3c-28ba-4b6b-bbca-db2832c1e2e6` (accountType `app`, display name "Edit Guard").

Status: all spikes done. S1-S3 and the Task 3 checks were made through the app's own calls; the steps that need a person (editor edit, live-doc editor edit, as-user restore, restricted page, S4) were made in a signed-in browser as the site owner, and matched here against `npx forge logs -e development` (05:20-05:40 UTC). Step 5 (edit through Atlassian's MCP server) was skipped then and done on 5.5.0 (see "Atlassian MCP server check"). Raw spike data: `test/fixtures/live/` (scrubbed: context tokens and e-mails removed, site host replaced with `example.atlassian.net`).

## Setup facts

| Fact | Evidence |
|---|---|
| Forge CLI is a project devDependency, `@forge/cli` 16.0.0, run as `npx forge` under Node 24 | `npx forge --version` |
| Templates use runtime `nodejs24.x`, 256 MB, arm64 | official `confluence-content-byline-ui-kit`, `product-trigger`, `webtrigger`, `action-rovo` template manifests |
| `tsconfig.json` must not set `noEmit`: Forge bundles TypeScript with ts-loader, which fails with "TypeScript emitted no output for src/index.ts" | first `forge deploy`. Fix: `outDir: build` (gitignored); typecheck is `npm run typecheck` (`tsc --noEmit`) |
| `app.rovo` is rejected by CLI 16.0.0 | `@forge/manifest` 13.9.1 validation: `app should NOT have additional property 'rovo'`; also absent in 13.10.0-next.3. The manifest reference says it becomes mandatory for `rovo:mcp` apps from 5 Jan 2027 [doc says X, unverified]. Left out; re-check before submission |
| Removing a scope is a major version and needs `forge deploy --approve MAJOR_VERSION_RULE`, then `forge install --upgrade` | deploy of 3.0.0 after dropping `write:confluence-space` and `read:confluence-user` |
| Install warns "You are about to install a development app to a production site" | `forge install` output. Harmless for the spike, but the judged build should be a production deploy |

## What was deployed at 4.4.0 (development)

The current development deploy is 5.7.0. What changed since 4.4.0 (write markers instead of the message-prefix skip, page comments and the `write:comment:confluence` scope, the scorer changes, record expiry, the audit fields, the demo pages button) is in "Part A changes" and "Part B check" below; this section describes 4.4.0.

- Trigger `page-edits` on `avi:confluence:updated:page` and `avi:confluence:snapshotted:page`, `ignoreSelf: false`, handler `onPageEvent` (`src/guard/on-update.ts`): scores each edit against the previous version, records `flag` and `wipe` edits as incidents, auto-restores wipes (one restore per incident, guarded by a `restore-claim:<id>` KVS key with a 120 s TTL, released once the outcome is recorded or Confluence refused the write, and kept until it expires after a failure that may still land; a restore that raced a newer edit is undone at once), skips versions whose message starts with "Restored by Edit Guard". Confluence and KVS calls are retried on 429 and 5xx within a 10 s wait budget. If a failure that may pass outlasts it before the incident is recorded, the handler returns an `InvocationError` from `@forge/events` so Forge delivers the event again (30 s, doubling, or Confluence's Retry-After, at most 900 s; at most four redeliveries), per developer.atlassian.com/platform/forge/events-reference/product_events/ ("Retry Atlassian app events") [documented; a redelivery has not been observed live].
- Byline item `edit-guard-byline` (UI Kit, `src/ui/byline.tsx`, resolver `ui-resolver`, title from `dynamicProperties` function `byline-properties`): "Edit Guard: N risky edit(s)", "Restored automatically" (latest incident auto-restored, under 24 h old) or "Edit Guard". Panel: what was lost, editor, time, Restore / Compare versions / Dismiss on an open edit, Compare versions / Dismiss once the page changed since, Keep the edit instead / Compare versions after a restore. All Confluence calls as the clicking user.
- Space page `edit-guard-space` (route `edit-guard`, `src/ui/space-page.tsx`, same resolver): incident table (Restore / Compare / Dismiss on open rows) and the two space settings (space admins only, checked with `GET /wiki/api/v2/spaces/{id}/operations` as the user).
- The spike byline `spike-byline`, its resolver and `src/frontend/spike-byline.tsx` are gone.
- MCP tools (`src/mcp/actions.ts`), all run as the calling user and are listed in `rovo:mcp` module `edit-guard-mcp`: actions `get-page` (GET), `safe-update-page` (UPDATE), `list-flagged-edits` (GET), `restore-page` (UPDATE). The spike handler `spikeGetPage` is gone. A destructive write the agent confirmed stores `agent-intent:<pageId>:<version>` (30 min TTL) before the PUT; the trigger records that version with `agentReason` and never auto-restores it. The review list and page panel show the agent's reason. `safe-update-page` answers `written-over-newer-edit` (with a message to check the page) when Confluence wrote a version other than baseVersion + 1, and treats a 408 like a 5xx: the outcome is unknown and the intent is kept.
- Scopes (major version 4 dropped `read:confluence-content.all`, which no call used): `read:confluence-content.summary` (page events, `forge lint` rule permission-scope-required), `write:confluence-content` (v1 restore `POST /wiki/rest/api/content/{id}/version`, classic scope per the v1 docs), `read:page:confluence` (v2 page reads and page operations), `write:page:confluence` (v2 `PUT /pages/{id}`), `read:space:confluence` (v2 spaces by key and space operations), `storage:app` (KVS). Per-endpoint scopes read from the v2 OpenAPI spec (`openapi-v2.v3.json`, `x-atlassian-oauth2-scopes`) and the v1 Content versions docs. Deployed with `--approve MAJOR_VERSION_RULE`, then `forge install --upgrade` (install now on 4); the Claude Code MCP connection kept working without re-authentication.
- The spike web trigger is removed (manifest, code, and the URL now answers HTTP 424). Spike space `EGSPIKE` (id 4292621) and its pages stay for the owner steps.

Spike pages: `EG Spike page` 4423681, `EG Spike auto-restore page` 4456449, `EG Spike restricted` 4292913, `EG Spike live doc` 4587535 (live doc), `EG Spike live doc (query)` 4227088 (ordinary page, see S1 live docs).

## S1 events

Tried: through the (now removed) web trigger, as the app: created 3 pages, REST `PUT /wiki/api/v2/pages/{id}` edits (small append, half the body, wipe to `<p></p>`, refill), v1 restores, a round trip on a page the owner created (`Getting started in Confluence from Jira`, 4260003, owner's personal space), and a live doc. Owner: editor edits on a page, a live doc and a restricted page. Not tried in the spike: an edit through Atlassian's MCP server (owner step 5, done later on 5.5.0, see "Atlassian MCP server check").

Result (15 app-driven events, 4 owner-driven events; samples in `test/fixtures/live/event-*.json`):

| What | Where it lives | Observed |
|---|---|---|
| Page id | `event.content.id` | string, e.g. `"4423681"` |
| Version number | `event.content.version.number` | number |
| Editor | `event.content.version.by.accountId` (also `accountType`); top-level `event.atlassianId` is the same account | app writes show the app account, `accountType: "app"` |
| Space | `event.content.space.id` (**number**, `4292621`), `.key`, `.name` | v2 REST gives `spaceId` as a **string** (`"4292621"`). Task 4 must `String()` the event value before comparing or keying |
| Event time | `event.eventCreatedDate` (ISO) | present on every event |
| How the version was made | `event.updateTrigger` | `"edit_page"` for REST PUT and for a publish in the editor, `"revert"` for a restore (app or user), `"snapshot_live_page"` for a live-doc autosave. Absent on created/initialized/started |
| Version message | not in the payload | `content.version` has `by`, `collaborators`, `number`, `when` only. The message must be read from v2 |
| Body | not in the payload | fetched separately (S1 bodies) |
| Self marker | `event.selfGenerated` | **`false` even for the app's own REST writes and restores** (all 15 events). Not usable to recognise the app's writes |
| Agent marker | **none**. In the spike no agent write was recorded; the write through Atlassian's MCP server on 5.5.0 ("Atlassian MCP server check") was a version by the user's account with an empty version message | an editor publish by the owner (v7, v8 of 4423681) has the same `updateTrigger: "edit_page"` and the same payload keys as the app's REST PUT; only the account differs. An agent writing as a user looks like that user |
| Delivery delay | `eventCreatedDate` vs write time | 1-3 s once running |

Owner editor edits on 4423681 (the owner's account, accountType `atlassian`):

| Step | Version | Event | Notes |
|---|---|---|---|
| 1a, publish with no content change, ~05:22:30 | 7 | `updated:page`, `edit_page`, eventCreatedDate 05:22:27.253 (2.8 s before the log line) | **A publish without changes still makes a new version and an event.** Body text length 146 before and after (only lengths were logged). The handler must score it as no change and ignore it |
| 1b, publish with one added sentence, ~05:22:55 | 8 | `updated:page`, `edit_page` | text 146 -> 179 |
| 3, byline as-user restore, 05:23:19 | 9 | `updated:page`, `revert`, `version.by` = the owner | v2 message "Restored by Edit Guard (spike)"; the loop guard skipped it |

Restricted page (owner step 4): after the owner restricted "EG Spike restricted" (4292913) to himself alone and published an edit at ~05:24:40, **no event reached the app at all** (no `spike-event` between 05:23:22 and 05:37:23). See S2 for the restore side.

Events lost right after install: none of the 8 writes made between 05:10:48 and 05:11:02 UTC (about one to two minutes after `forge install`) produced an event, then and later; every write from 05:12:14 on did. Likely subscription propagation after install [inferred from timing; not documented]. Consequence: the install guide tells people to wait a couple of minutes before testing, and the same may apply after `forge install --upgrade`.

Live docs:
- `POST /wiki/api/v2/pages` with `"subtype": "live"` in the body creates a live doc (`subtype: "live"` in the response). `?subtype=live` as a query parameter is ignored and makes an ordinary page.
- Creation fired `avi:confluence:initialized:page` and `avi:confluence:started:page` (both version 1, `content.subtype: "live"`), not `created:page`.
- REST PUT edits on the live doc made numbered versions (2, 3) and fired `avi:confluence:updated:page` with `updateTrigger: "edit_page"`; a v1 restore worked (version 4, `"revert"`).
- Editor sessions (owner step 2): typing at 05:25:28 and leaving at 05:26:34 made **no** version of its own. Emptying the doc at 05:26:50 produced version 5, message "Autosaved", by the owner, created 05:27:21.757 (about 30 s after the edit). Its event was `avi:confluence:snapshotted:page` with `updateTrigger: "snapshot_live_page"`, `content.subtype: "live"`, and **eventCreatedDate 05:37:21.431, ten minutes after the version**. No `updated:page` fired for it. The trigger read v5 (text 0) and v4 (text 242) as the app, so the wipe was visible to the scorer.
- `published:page` was not seen (nobody published a live doc).
- Consequence: editor edits in live docs are caught, but about 10 minutes late, and only the autosave snapshots are seen (intermediate typing can be folded into one version). By then someone may have edited again, so the spec's rule "restore only when the damaged version is still the latest" matters most here.

## S1 bodies

Working call: `GET /wiki/api/v2/pages/{id}?version={n}&body-format=storage` as the app, HTTP 200, from the trigger, for both the current and the previous version, on every event. Response keys: `id, status, title, spaceId, parentId, parentType, position, authorId, ownerId, lastOwnerId, createdAt, version, body, _links`. `version` = `{number, message, minorEdit, authorId, createdAt, ncsStepVersion}`; `body.storage` = `{representation: "storage", value}`. An older version has `status: "historical"`. Unknown version: HTTP 404 `{"errors":[{"status":404,"code":"NOT_FOUND","title":"Cannot find version [99] for page with id [4423681]"}]}`. Sample: `test/fixtures/live/page-v2-version.json`.

The v1 fallback `GET /wiki/rest/api/content/{id}?status=historical&version=n&expand=body.storage,version` is **gone**: HTTP 410, "This deprecated endpoint has been removed." Use v2 only.

`GET /wiki/api/v2/pages/{id}/versions` lists numbers, messages and authors but no body.

## S2 restore

`POST /wiki/rest/api/content/{id}/version` with `{"operationKey":"restore","params":{"versionNumber":N,"message":"Restored by Edit Guard (spike)","restoreTitle":false}}`:

| Case | Identity | Result |
|---|---|---|
| App-created page 4423681, v5 -> restore v3 | asApp | HTTP 200, new version 6, `by.accountType: "app"`, message kept, body = v3 (226 chars of storage) |
| From the trigger: page 4456449 wiped (v4), trigger restored v3 | asApp | HTTP 200, new version 5 about 3-4 s after the wipe write. One restore only |
| Page the owner created, 4260003 (owner's personal space): app appended a line (v2), restored v1 (v3) | asApp | HTTP 200; v3 storage is byte-identical to v1 (sha256 prefix `19734ede47870055` both) |
| Live doc 4587535, restore v1 | asApp | HTTP 200, version 4 |
| Restricted page | asApp | **App-side read failed; app restore not attempted.** The app cannot set a restriction that excludes itself (`PUT .../restriction`: 400 "Provided ContentRestrictions evicts current user (you)"). When the owner restricted 4292913 to himself alone in the Share dialog (removing "Edit Guard - Can edit", which was there because the app created the page), the app got no event for his edit and its app-side read failed: the byline's guard threw "page 4292913 is not in space EGSPIKE" (it reads the page as the app and got no page back), `forge logs` 05:24:58 |
| Restricted page, as the clicking user | asUser | **Unverified.** The spike's app-side guard threw before the as-user restore ran, so whether a user who can see the page can restore it through the app was never tested |
| Page 4423681 v8 -> restore v7, byline button | asUser | HTTP 200, new version 9, `by.accountType: "atlassian"` (the clicking owner), message "Restored by Edit Guard (spike)", 05:23:19. The as-user restore on the restricted page was not reached because the app-side guard runs first |

Response shape: top-level `number` (the new version), `message`, `by` (full user, `accountType`), `when`, `content`, plus `ncsStepVersion`, `confRev`. Matches what Task 3's `restoreVersion` reads. Sample: `test/fixtures/live/restore-v1.json`.

## S3 loop guard

- Every restore fires `avi:confluence:updated:page` with `updateTrigger: "revert"`, the app as `version.by`, and **no message in the payload**. The trigger reads the message from v2 (`version.message` = "Restored by Edit Guard (spike)").
- Real loop test: restored the auto-restore page to its **empty** version as the app (v6, empty body, previous version full). That is exactly the shape that triggers an auto-restore. The trigger logged `[spike-loop-guard] skipped own restore {"pageId":"4456449","version":6,...}` and made no second restore (one `spike:auto-restore` record in total). The guard also skipped the app's own restores on 4423681 v6, 4292913 v3, 4260003 v3, 4456449 v5 and 4587535 v4 (`forge logs`).
- The as-user restore (v9 of 4423681, author = owner) also carried the message, and the guard skipped it (`[spike-loop-guard]` at 05:23:22). An author-based guard would have missed it.
- `selfGenerated` is `false` for app writes (S1), so `ignoreSelf: true` probably would not drop them either [not tested; inferred]. Do not rely on it.

## Task 3 live checks

| Task 3 assumption (from docs) | Live result | Change needed |
|---|---|---|
| v2 page-at-version shape: `spaceId`, `title`, `version.{number,message,authorId}`, `body.storage.value` | matches; extra fields `ncsStepVersion`, `status: "historical"` | none. Two tests added in `test/client.test.ts` parse the recorded responses (`test/fixtures/live/`) |
| v1 restore returns a `Version` with top-level `number` = the new version | matches (6 after restoring v3 over v5) | none |
| KVS `query()` order ascending by key | keys written `m,b,10,z,a,2,k` came back `10,2,a,b,k,m,z`, the same in one page and in pages of 2 (cursor) | none; byte-wise ascending, so the inverted-timestamp space key gives newest first |
| `kvs.set(..., {keyPolicy: 'FAIL_IF_EXISTS'})` refuses a second write | throws `ForgeKvsError`, `code: "KEY_CONFLICT"`, message "Provided key already exists and cannot be overwritten"; stored value stays the first | none (`put` re-reads on any error). Task 4 may test `code === 'KEY_CONFLICT'` to skip the re-read |
| v1 content GET as a fallback for old bodies | HTTP 410, removed | none in code (Task 3 uses v2 only); the plan's fallback no longer exists |

The fixtures in `test/fixtures/api/` keep their hand-written values; their `_comment` now says the shape was checked live.

## S4 MCP

Deployed: action `get-page` (`actionVerb: GET`, input `pageId`, reads the page as the calling user) in `rovo:mcp` module `edit-guard-mcp`. **Passed**: at 05:39:34 UTC Claude Code listed one tool, `mcp__edit-guard__get-page_development`, and calling it on 4423681 returned `{"title":"EG Spike page","version":9,"storage":"<h2 ...>Runbook</h2>..."}`; the function logged the call at 05:39:41 as the owner's account.

Steps a judge repeats (as done on the demo site):
1. Rovo active on the org (admin overview shows Rovo settings and credits).
2. https://admin.atlassian.com > the site > Connected apps (`/s/<siteId>/user-connected-apps`) > Edit Guard > TOOLS, "Expose tools to MCP-compatible apps": was **Disabled** by default; "Enable tools", confirm. One app-wide switch, not per tool. A development install shows "DEV" and notes "Enable app sharing to see all details".
3. `claude mcp add --transport http edit-guard https://mcp.atlassian.com/forge/a95af27b-5167-48a3-ad26-367b4a3f5107` (registers in local scope, this project folder only; add `--scope user` to use it everywhere).
4. `claude mcp login edit-guard` (or `/mcp` in a session): browser consent "Claude Code is requesting access to Edit Guard", pick the site, permissions "Read, Write, and Search". `claude mcp get edit-guard` then shows Connected. `--no-browser` cannot finish in a non-interactive shell.
5. Ask for the tool. Its name carries the **environment suffix**: `get-page_development` here. A production install will give a different name (presumably no suffix or `_production` [unverified]). The install guide and any prompt or doc that names a tool must use the production name, checked after the production deploy.

Security note: the action payload contains `contextToken` next to the inputs. The spike logged the whole payload once (05:39:41, token expired since); the handler now logs only the page id and the account id. Real actions must never log the raw payload.

## Owner steps

Done 2026-11-30, 05:22-05:39 UTC (results file above). Step 5 (edit through Atlassian's MCP server) was skipped then and done on 5.5.0 the same day ("Atlassian MCP server check").

## Decisions

(a) **Auto-restore: kept.** The app can restore as itself from the trigger (S2): on app-created pages, on a page the owner created, and on a live doc, within about 4 s of the damaging write, with the body byte-identical to the restored version. Pages restricted so the app cannot see them give no event and no read, so they are outside the safety net (product limit below). The one-click restore as the user works (S2) and stays as the manual path.

(b) **Loop-guard key: the version message** (spec default), read from v2 `version.message` for `content.version.number`, prefix "Restored by Edit Guard". Not the author: the app account also authors non-restore writes, and the as-user restore (v9) carried the user as author yet was correctly skipped by message. Not `selfGenerated` (always false) and not `updateTrigger: "revert"` alone (a person's manual restore is also a revert [assumption]). Proven by the restore-to-empty test in S3.

(c) **MCP: kept.** The `rovo:mcp` tool was called from Claude Code on the demo site on day 1 (S4). Tool names carry the environment suffix (`_development`); the install guide, the video script and any tool-name references must use the production name after the production deploy.

(d) **Live docs: in.** API edits make numbered versions and fire `updated:page` within seconds. Editor edits make "Autosaved" versions about 30 s after the edit and fire `avi:confluence:snapshotted:page` (`snapshot_live_page`) about 10 minutes after that. The main trigger subscribes to `avi:confluence:updated:page` and `avi:confluence:snapshotted:page`, and treats `initialized`/`started` as creation. The install guide says editor damage in live docs is caught after about 10 minutes.

## Task 4 check

Run 2026-11-30 in a signed-in browser as the owner against development 3.2.0 (trigger `page-edits`, handler `onPageEvent`). Times are UTC; log lines from `npx forge logs -e development`.

| Step | Page history | Log line |
|---|---|---|
| Wipe: select all, delete, publish, empty message | v10 by the owner, 05:55:27.939 | 05:55:32.272 `{"pageId":"4423681","version":10,"level":"wipe","action":"auto-restored"}` |
| Auto-restore | v11 by "Edit Guard", 05:55:31.839 (3.9 s after the wipe), message `Restored by Edit Guard (edit 10 removed 100% of text, 1 table, 1 heading)` | same invocation, 05:55:34.312 `{"action":"spike-cleanup","deleted":40,"done":true}` |
| Loop guard on the app's own restore (Review Focus 3) | no further version | 05:55:35.748 `{"pageId":"4423681","version":11,"level":"ignore","action":"own-restore"}` |
| Small edit: one word appended | v12 by the owner, 05:56:05.852; still the latest 10 s later | 05:56:08.949 `{"pageId":"4423681","version":12,"level":"ignore","action":"ignored"}` |
| Second wipe, after the race fix | v13 wipe 06:06:11.322, v14 by "Edit Guard" 06:06:15.991 (4.7 s after the wipe) | `auto-restored`, then `own-restore`, no error. Confirmed the KVS claim (`FAIL_IF_EXISTS` with a TTL) works live |

No `"action":"error"` lines. Page: "EG Spike page" (4423681). The one-off spike cleanup deleted 40 `spike:*` keys on the first event and set `cleanup:spike-v1`; no cleanup line followed on later events. Not exercised live: auto-restore off, `changed-since`, retries, redelivery (covered by `test/on-update.test.ts`).

## Task 5 check

Run 2026-11-30 in a signed-in browser as the owner against development 3.4.0, page "EG Spike page" (4423681). Times are UTC; log lines from `npx forge logs -e development`. Every step behaved as the resolver tests say; no error lines in the logs (last 20 min).

| Step | What the UI showed | Page history / log |
|---|---|---|
| 1. Byline on open | Title "Restored automatically" (Confluence appends "(Development)"). Panel: green "Restored automatically" box naming edit 13, the editor as a display name, what was lost, removed text, Keep the edit instead / Compare versions | none |
| 2. Flag edit (two paragraphs deleted) | Title "Edit Guard: 1 risky edit"; card "Removed 87% of text", "Needs review", "Edit 15 by <owner's display name>, just now", removed text, Restore / Dismiss | v15 06:23:34 |
| 3. Restore (byline) | "Restored. The page is back to how it was before edit 15. Reload the page to see it." and Reload page | v16 06:24:12 by the owner, "Restored by Edit Guard (edit 15 removed 87% of text)"; `manual-restore` restored, v16 `own-restore` |
| 4. Space page (Space apps > Edit Guard) | Heading and explainer; table newest first with page link and edit number, editor (avatar and name), when, what was lost with excerpt, status, actions; edits 15 (Restored), 13 and 10 (Restored automatically) with Keep the edit instead; settings: toggle on, Normal, Save disabled | none |
| 5. Keep on edit 15 (after a manual restore) | "Edit 15 is back on the page. Reload the page to see it."; row "Edit kept" | v17 06:24:54 "Restored by Edit Guard (kept edit 15 on request)"; `keep-edit` kept, v17 `own-restore`, no new incident |
| 6. Keep on edit 13 (page changed since its restore) | "The page has changed since Edit Guard restored it, so the edit was not put back. Use the page history if you still want it." | no new version; `keep-edit` changed-since |
| 7. Flag edit, then a one-word edit, then Restore; then Dismiss | "The page has changed since this edit, so Edit Guard did not restore it." Card switched to "Changed since" with the note box, Compare versions / Dismiss. Dismiss: "Dismissed. The page stays as it is." | v22 flagged, v23 ignored, no restore version; `manual-restore` changed-since, `dismiss` dismissed |
| 8. Settings (off + Strict, then back) | "Settings saved." both times; values persisted across a reload | `settings` saved twice |
| 9. Wipe, auto-restore, Keep at once | Text back, "Restored automatically"; Keep clicked immediately: "Edit 18 is back on the page." (not busy) | wipe v18 06:26:26.032, auto-restore v19 by Edit Guard 06:26:28.459 (2.4 s), v20 06:26:57 "Restored by Edit Guard (kept edit 18 on request)", no further restore |
| 10. Cleanup | full text restored by the owner via REST from v16 | v21 ~06:27, logged `ignored` |

Verified live by this run (were assumptions in Task 5):
- **Byline title function**: `dynamicProperties` receives the page id at `payload.extension.content.id`; the title changed with the page's incidents (steps 1, 2, 3).
- **Space page context**: the resolver found the space from the `confluence:spacePage` context (the list and settings loaded for EGSPIKE, step 4).
- **Compare URL**: `/wiki/pages/diffpagesbyversion.action?pageId=4423681&selectedPageVersions=12&selectedPageVersions=13` redirects to the version-history compare view of v12 and v13. (The Browser pane blocked the new-tab popup; the URL was opened directly.)
- **UI Kit `User` component** shows the display name and avatar with the current scopes (no `read:confluence-user`).
- **Space admin check**: `GET /wiki/api/v2/spaces/{id}/operations` as the user lists `administer` on `space` for the owner (space admin); saving passed both times. A non-admin refusal was not exercised live (needs a second user; covered by `test/resolvers.test.ts`).
- **Claim release**: Keep right after an auto-restore (step 9, about 30 s later) was not refused as busy.

Copy fix after the run (3.5.0): the auto-restore sentence read "put back version 12 16 min ago". It now reads "Edit 13 by <name>, 16 min ago, removed .... Edit Guard put back version 12, so nothing was lost." (`src/ui/copy.ts`, `test/copy.test.ts`).

Still unverified: an as-user restore on a page restricted away from the app (such a page produces no event, so it never has an incident to act on).

## Task 6 check

Run 2026-11-30 from Claude Code as the MCP client (`claude -p ... --allowedTools mcp__edit-guard`, non-interactive) against development 4.0.0 (4.1.0 and 4.2.0 for the last two rows), page "EG Spike page" (4423681). Times are UTC; log lines from `npx forge logs -e development`.

Tool names Claude Code listed: `mcp__edit-guard__get-page_development`, `mcp__edit-guard__safe-update-page_development`, `mcp__edit-guard__list-flagged-edits_development`, `mcp__edit-guard__restore-page_development`.

| Step | Tool result | Page history / log |
|---|---|---|
| (a) get-page | `{"title":"EG Spike page","spaceId":"4292621","version":23,"truncated":false,...}` | 06:54:01 `mcp-get-page` ok |
| (b) ordinary edit: one paragraph appended, baseVersion 23 | `{"status":"written","version":24}` | 06:54:36 `mcp-safe-update` written, level ignore, `caller: known`; 06:54:40 v24 `ignored` |
| (c) wipe (`<p></p>`), no confirmation | `{"status":"refused","level":"wipe","lost":{"images":0,"tables":1,"macros":0,"headings":1,"links":0},"textRemovedRatio":1,"excerpt":"...","summary":"100% of text, 1 table, 1 heading","hint":"... confirm_destructive: true and a reason ..."}` | 06:55:01 `mcp-safe-update` refused; no new version |
| (d) same wipe, `confirm_destructive: true`, reason "Task 6 check: clearing the spike page on purpose." | `{"status":"written","version":25}` | 06:55:26 `mcp-safe-update` written, level wipe; 06:55:29 v25 trigger `duplicate` (the tool recorded first); no restore |
| Not auto-restored | get-page at 06:55:40 and 06:58:52: still v25, body `<p />` | no `auto-restored` line |
| Review list | list-flagged-edits (EGSPIKE): incident `4423681:25`, status open, `agentReason` as given. The space page (Space apps > Edit Guard) showed the row once with "AI agent's reason: ..." | 4.0.0 listed the incident twice (the tool's and the trigger's `at` differ, so the losing put wrote a second index key); fixed in 4.1.0 (index the stored record, dedupe lists), listed once after |
| restore-page `4423681:25` | `{"status":"restored","message":"Restored. The page is back to how it was before edit 25. ...","restoredVersion":26}`; get-page v26 has the pre-wipe body | 06:59:02 `manual-restore` restored; 06:59:05 v26 `own-restore` |

Verified live by this run (were assumptions): the action context carries `principal.accountId` (logged as `caller: known`); the v2 PUT as the user with `version.number = baseVersion + 1` writes the next version; removing a scope did not require re-authenticating the MCP connection. Not exercised live: the trigger-first order of a confirmed write (unit-tested both orders in `test/actions.test.ts` and `test/on-update.test.ts`), a 409 from a stale PUT (the v2 spec documents 409 only for spaces that need approval; the tool re-reads the version to tell conflict from refusal), truncation of a body over 200,000 characters.

## Part A changes (judge tweaks, 2026-11-30)

Deployed to development as **5.0.0** (major: new scope `write:comment:confluence`). The site install is still on 4 ("Outdated app" in `npx forge install list`) until the owner approves the update; none of the items below runs on the site before that.

Verified live on 5.0.0 by the controller in the owner's browser: a wipe was auto-restored in about 8 s; the footer comment was posted by the app account, the mention rendered, and Confluence delivered "Edit Guard mentioned you in a comment" to the editor; a wipe published with the restore prefix and no marker was scored and restored. Version authors (`GET /wiki/api/v2/pages/{id}/versions`): auto-restores are authored by the app's own account (the same account that authors the comments), manual restores and Keep by the clicking user. The rest is unit-tested:

- Loop guard: a version whose message starts with "Restored by Edit Guard" is skipped only when a `write-marker:<pageId>:<version>` key (10 min TTL, 1 h once matched) written before each Edit Guard write matches its message hash and its author (the app's own account for auto-restores, learned from the first restore response's `by`; the clicking user for manual restores and Keep); otherwise it is scored and logged `prefix-without-marker` (fix round 1; 5.0.0 keyed the marker by message only).
- Page comment as the app (v2 `POST /wiki/api/v2/footer-comments`, scope from `x-atlassian-oauth2-scopes` in openapi-v2.v3.json) that mentions the editor with `<ac:link><ri:user ri:account-id="..." /></ac:link>`. Whether Confluence sends a mention notification for an app-authored comment is not documented [unverified]. Event log lines carry `notify: posted|failed|duplicate`.
- Records written before 5.0.0 have no TTL and do not expire (no backfill: only development demo data predates it).
- Incidents and index keys expire 90 days after the incident time (KVS TTL; KVS may return a key up to 48 h past its TTL, so reads also check the time). Restored, kept and dismissed incidents drop the excerpt and section titles.

## Part B changes (judge tweaks, 2026-11-30)

Unit-tested when written; the live results are in "Part B check" below.

- Fixes from the Part A re-review: a restore found behind a lost response at a raced version re-binds its marker to that version; a user write marker without an account id matches no author; move stubs ignore zero-width characters (U+200B to U+200D, U+2060, U+FEFF) and a `ri:url` to `mailto:`, `tel:` or `#...` is not a link elsewhere.
- Byline and space list show removed section titles and who restored, kept or dismissed an edit and when; the byline lists the page's decisions of the last 24 hours (at most 3). An agent's reason reads "The agent gave this reason (not checked): ...". Restore, Keep, the auto-restore box and the page comment name both versions ("put back version 11 as version 13").
- Space settings gain the `notify` toggle ("Comment on the page and mention the editor").
- "Add demo pages to this space" (space admins only, the same `administer` space operation check as the settings): creates the four pages of `scripts/demo-pages.json`, bundled into the function, as the user with v2 `POST /wiki/api/v2/pages`, after a title lookup with v2 `GET /wiki/api/v2/spaces/{id}/pages?title=` [scopes `write:page:confluence` and `read:page:confluence`, already granted; no scope change]. That a duplicate title in a space is refused by Confluence is an assumption [unverified live]; the button relies on it only for two clicks at the same moment.

- Restore and Keep (byline, space page, and MCP `restore-page` through the same handler) refuse when the call carries no account id ("Edit Guard could not tell who you are, so nothing was changed. Reload the page and try again."; MCP: sign in again): a user write marker without one matches no author, so the write would be scored as anyone's and a Keep auto-restored again. Resolver calls carried the account id in every live check (`caller: known`), so this is a guard, not an observed case.

## Part B check (live, 2026-11-30)

Checked by the controller in the owner's browser on development 5.2.0, with the space's comment setting off except where a comment is quoted below (no mention e-mails to the owner's inbox).

- Space page settings: the toggle "Comment on the page and mention the editor" is there, and so is "At both levels, an edit that removes every image or every table on a page is flagged too."
- Demo button, in a space that already had the four pages: "The 4 demo pages are already in this space, so nothing was added." In a space without them: "Added 4 demo pages to this space: Payments incident runbook, Orders API reference, New engineer onboarding, Release notes 2.4." The pages land under the space home page (v2 `POST /wiki/api/v2/pages` with no `parentId`).
- Cutting the new runbook from "Mitigation" down (edit 2): page comment "Edit Guard flagged edit 2 by @user: it removed 58% of text, 3 headings. Review it from Edit Guard on this page."; byline card "Removed 58% of text, 3 headings", "Removed sections: Mitigation, Customer communication, After the incident", with Restore, Compare versions and Dismiss.
- Restore from that card: "Put back version 1 as version 3, so the page is as it was before edit 2." Recent decisions then read "Edit 2: Restored by <user>, just now. Put back version 1 as version 3."
- A page with no incidents: the byline card says "No risky edits recorded on this page."
- Space list: resolved rows show "Kept by <user>" and "Put back version 5 as version 7" and no removed text; open and changed-since rows keep the removed text.

Earlier, on 5.1.0 (fix round 1 of Part A), also live:

- The forged-message attack (a wipe, then an empty version published with the computed "Restored by Edit Guard (edit N removed ...)" message) ended `changed-since`, with the "flagged" comment and no "put back" comment.
- Keep held: no second restore in the 25 s watched after it.
- The mention notification for the app's comment was delivered.

Not checked live: the no-account-id refusal above, the demo button's admin gate as a non-admin, a create that fails part way, and the "put back version X as version Y" wording of the auto-restore comment (comments stayed off for auto-restores).

## Noise cut (2026-11-30)

Deployed to development as **5.4.0** (minor: one new module, no scope change; the site install on 5 shows Up-to-date, no approval needed). Unit-tested; not yet checked live (see the end of this section). Why: a judge named false alarms as the main design cost, since each flag posted a comment that mentions the editor.

Scorer (`src/score/damage.ts`, named constants with a reason each):

- How tables are judged (as changed in fix round 1, below): a table can count as lost only when the number of tables drops. Of a drop by n, at most n tables are lost: first missing tables whose words are mostly (at least half, `TABLE_LOST_TEXT_RATIO` 0.5) not found in the after-version, then, for the rest of n, tables that had no words (only symbols, images or macros). A kept table never counts, however its cells changed; text it lost counts in the text ratio. This applies wherever a lost table counts: every table lost, the structural count, and a table or image lost with 25% of the text. `analyzeStorage` records which blocks sit in each table (`tableBlocks`). The after-version's words are matched once each, the text outside tables first, so words the kept prose shares cannot stand in for a deleted table.
- A lost link is half a structural loss, rounded down after summing (`LINK_LOSS_WEIGHT`).
- "Lost every image" flags only on a page that had 2 or more (`LOST_ALL_IMAGES_MIN`).
- Section rule (`SECTION_LOSS`): 2 headings lost with 25% of the text flags at both levels; strict also flags 1 heading with 15%.
- Cases, on the demo pages (`test/score.test.ts`, "noise cut"): a table turned into a bullet list with the same text, 3 dead links removed, the only image removed: ignore at both levels. The API reference table deleted with its text, 6 links removed, every image of a page with 2 or more removed, 2 of the 6 runbook sections deleted (Detection and Triage, 33% of text): flag at both levels. 1 runbook section (Triage, 15.5%): ignore on normal, flag on strict. Wipe and move-stub tests unchanged.
- One existing test changed: "flags a table flattened to plain text" now expects ignore (the same words survive, so the table is not lost). No other expectation moved.
- The install-guide scenario still holds: cutting the runbook from "Mitigation" down is 58% of text, 3 headings, flagged on normal.

Page comments (`src/store/incidents.ts`, `src/guard/notify.ts`):

- `notify: boolean` is replaced by `comments: 'auto-restores' | 'all' | 'off'`, default `'auto-restores'`. `shouldComment`: 'auto-restores' comments only after a completed auto-restore (a restore that found the page changed, or raced an edit, posts nothing); 'all' also on flags (the 5.3.0 behaviour); 'off' never.
- Old stored settings: `notify: false` reads as 'off', `notify: true` (or no field) as 'auto-restores'. Saving writes `comments` only; a save that sends `notify` is refused like any malformed setting.
- Event log lines carry `notify` only when a comment was attempted, so flag lines on a default space no longer show `notify: posted`.

All-spaces page (`confluence:globalPage`, key `edit-guard-all-spaces`, title "Edit Guard", `src/ui/global-page.tsx`):

- Lists edits of every space, newest first, with the space name and key, and the space page's actions; no settings. The resolver knows the page by its module key (`context.moduleKey`) and gives it the scope `allSpaces`.
- Same read as `list-flagged-edits` with no space: `listViewable` in `src/ui/viewable.ts`, now shared by both (the `recent:` index through `store.listPage`). No new index. Limit 100 like the space list, at most 5 reads of 100, with "Some older edits are not listed here" when that cap stops it.
- Every row passes the as-user view check (a failed check leaves the row out). Every action from this page re-checks the incident's page as the user first; a page the user cannot view is answered as not found, with no write and no permission call.
- Space names: one as-user v2 `GET /wiki/api/v2/spaces?ids=...&limit=n` per 100 ids [`ids` and the scope `read:space:confluence` from the v2 reference page; the response fields `key` and `name` are an assumption, unverified live]. If it fails, the rows still list, marked "Unknown space".

Checked live by the controller on 5.4.0:

- The all-spaces page is in the left sidebar under Apps > Your apps > "Edit Guard (Development)" (not the top navigation, as the guide first said). It listed rows from both test spaces with their space names, newest first, with Restore, Keep the edit instead, Compare and Dismiss as each status allows, and no settings. So `context.moduleKey` reaches the resolver and the spaces call returns names.
- On the EGSPIKE runbook, with the space on the default comments setting: deleting only Triage logged level `ignore`; deleting Detection and Triage logged level `flag`, action `flagged`, and no page comment was posted.

Not checked live: the new sensitivity and comments copy on the space page, and the legacy `notify: false` space reading as "Never".

### Fix round 1 (review)

Deployed to development as **5.5.0** (minor, no scope change). Unit-tested; not yet checked live.

- A kept table whose cells were rewritten counted as lost on 5.4.0 (the reviewer's case: one table kept, a row "Open / Alice" changed to "Closed / Bob", flagged at both levels with 0% of text removed). Now only a drop in the number of tables can lose one (rule above).
- A deleted table with no words (only "-" or a check mark, or only images or macros) scored ignore on 5.4.0, counted as text-less. Now it counts as lost when the number of tables drops.
- Tests: the reviewer's case at both levels, a kept table with every cell rewritten, one table deleted while another is kept with new cells (1 lost), deleted tables of symbols, an image or a macro (lost, flag at both levels), a kept word-less table (not lost). The brief's cases still pass (table to a bullet list: ignore; table deleted with its text: flag).
- Known edge: a drop in the count is matched to tables by their words, so if a table with words is turned into a list on a page that also has a word-less table that stays, the word-less table is counted as lost.

## Atlassian MCP server check (5.5.0, 2026-11-30)

Owner step 5, run by the controller on development 5.5.0. Claude Code connected to Atlassian's official MCP server (`https://mcp.atlassian.com/v2/mcp`) called `mcp__atlassian__updateConfluenceContent` and replaced the body of "Payments incident runbook" (a test page in a spike space) with an empty paragraph.

| Time (UTC) | Version | By | What |
|---|---|---|---|
| 10:17:53.108 | 8 | the user's account | the empty body; version message empty |
| 10:17:57.932 | 9 | the app's account | "Restored by Edit Guard (edit 8 removed 100% of text, 6 headings)", 4.8 s after the wipe |

Edit Guard then posted the page comment "Edit Guard put back version 7 as version 9. Edit 8 by @user removed 100% of text, 6 headings. If that was on purpose, open Edit Guard on this page and choose Keep the edit instead."

What this settles: an edit through Atlassian's MCP server reaches Edit Guard as an ordinary page update by the user's account, with no marker that an agent made it, and is checked and restored like any other. Restore times recorded so far: 2.4 to 4.8 s.

## Edit tools (2026-11-30)

Deployed to development as **5.6.0** (minor: new actions and functions, no scope change; the site install stayed Up-to-date on 5, no approval), then fix round 1 as **5.7.0** (minor, no scope change, Up-to-date on 5).

- Actions in `rovo:mcp` module `edit-guard-mcp`: `edit-section`, `append-to-page`, `replace-text` (all `UPDATE`). `get-page` gains `sections` (index, level, title cut to 120 characters) and the input `outlineOnly`.
- The three edit tools build the new body on the server from the version read, then write through the write path `safe-update-page` shares (`guardedWrite` in `src/mcp/actions.ts`): version check, whole-page score, refusal unless confirmed with a reason, intent record, agent edit message. Log action names: `mcp-edit-section`, `mcp-append-to-page`, `mcp-replace-text` (`mcp-safe-update` unchanged).
- Storage is read with the scorer's lexer, moved to `src/storage/tokens.ts`; the scorer's analysis was compared with the previous code on every fixture, the demo pages and 40,000 random and cut inputs, and matched.
- The edit tools refuse a page that is not well-formed XHTML (`unsupported`) and agent storage that is not (`invalid`, with the first problem, for example "<br> is never closed: write it as <br/>"). Every fixture, the demo pages and the two live page bodies in `test/fixtures` pass the check, and so did the runbook on the live site.

Live results on 5.6.0, run by the controller from Claude Code on the same test page ("Payments incident runbook", after the restore above at version 9):

| Check | Result |
|---|---|
| Tool list | 7 tools, each with the `_development` suffix (`mcp__edit-guard__edit-section_development` and so on); no reconnect needed after the deploy |
| get-page `outlineOnly: true` | 6 sections, no storage |
| edit-section "Triage" | written as v10; the storage outside the Triage section byte-identical to v9 |
| replace-text "thirty minutes" without `all` | `ambiguous`, count 3; with `all: true`: written as v11, `replaced: 3` |
| edit-section "Rollback" | `no-match`, nothing written |
| edit-section index 0 to "Moved to the new runbook." | `refused`, wipe, "98% of text, 5 headings" |
| the same, confirmed with a reason | written as v12; listed open with the agent's reason; not auto-restored after 20 s |
| restore-page | v13, 6 sections back |

Not exercised live at 5.6.0: append-to-page, a stale baseVersion, a page made in the editor with layouts and macros.

On 5.7.0, from Claude Code: append-to-page after "After the incident" wrote v14 (section 5); edit-section "Detection" wrote v15 with "Section 1 was changed (removed 13% of text)"; the stricter storage check accepted four pages saved in the editor (a spike page, a live doc, an onboarding page, an auto-restore test page): replace-text answered `no-match`, never `unsupported`. Still not exercised live: a stale baseVersion, and an editor page with a layout, an expand macro and a code block.

### Fix round 1 (review), 5.7.0

Unit-tested; not yet checked live.

- A top-level section swallowed a following top-level `ac:layout` that holds sections: editing the section before it deleted the layout with its sections, and appending to it landed after the layout. A top-level section now also ends where a top-level element with section headings in it starts (a layout cannot be split); a layout with no headings stays part of the section before it. Fixture `test/fixtures/edit-mixed.xml` and the reviewer's repro.
- replace-text matched inside `ac:adf-attribute` (a panel's type "warning" became "caution", and the count was inflated). The edit tools now skip `ac:adf-attribute` text; the scorer still counts it.
- The storage check also refuses tag names that differ in case (`<P>x</p>`), `]]>` in text, a bare `&` in an attribute value and an attribute written twice.
- edit-section and replace-text say in the written result what the change removed, when it removed anything: "Section 2 was changed (removed 7% of text). The page is now version 10."
- The append-to-page action description broke "safe-update-page" across a folded YAML line ("safe-update- page"); rewrapped without breaking on hyphens.

## Round 2 core (C1 to C10), 5.9.0 (development, 2026-11-30)

Unit-tested; checked live by the controller on 5.9.0 (below). Part D rewrites the user docs, so the Product limits below are partly out of date: the padding point (now: a wipe keeps at most 10% of the content-bearing structure, empty panels and tables do not count), the "confirmed agent write is the agent vouching for itself" point and the third agent-gate case (now: a confirmed change goes to a person; a confirmed wipe is put back until a person keeps it, where the space restores automatically).

- **C1** (superseded by "Proposals", below: a confirmed change is no longer written) A confirmed destructive write is handled like anyone's (src/guard/on-update.ts): wipe restored when auto-restore is on, else flagged open; always commented on unless comments are off. The tool returns `held-for-review` for a confirmed wipe it expects to be put back, otherwise `written` with a review sentence (src/mcp/actions.ts). When the tool records first and the wipe stays, the trigger's duplicate path posts the comment.
- **C2/C3** Wipe rule in src/score/damage.ts; content-bearing structure in src/score/stats.ts (`ContentStructure`). A body macro counts as kept only with the same name, parameters and text; a macro with no body counts only with parameters (or for children, attachments, pagetree, recently-updated, blog-posts, contributors), and a new one (include, Jira) keeps the edit at flag. The judges' cases 1a to 1d (empty info panel, empty table, one new image, bare Jira macro) now score wipe; 2a (the whole page wrapped in an unknown macro body) still scores ignore, a limit for the docs. A wipe leaving 5 to 300 visible characters is `flag` with `stub: true`. Old tests changed by C3: the `ninety-five-percent-removed` fixture (65 characters left) is now a flag, and the round 1 "finding 3" cases with 5 or more visible characters (mailto, tel, anchor links with words) are now flags; the 4.5 MB performance case wipes to `<p />`.
- **C4** `ac:placeholder` is non-content (src/storage/tokens.ts). An unclosed non-content tag no longer hides structure: its opener is dropped and the page read again.
- **C5** Removing, or emptying, a code or noformat macro with content flags at both levels.
- **C6** src/guard/cap.ts: 3 auto-restores of a page within 60 minutes, then the next wipe is flagged with the note and at most one cap comment per page per hour. Counted with one KVS key per restore (`auto-restored:<pageId>:<incidentId>`, 1 h TTL) and a prefix query, not a read-modify-write counter. Two wipes racing at the cap can both be restored (soft cap).
- **C7** Comment references in `comment:<incidentId>`; the follow-up is `PUT /wiki/api/v2/footer-comments/{id}` as the app with the next version number. Its scope in openapi-v2.v3.json is `write:comment:confluence`, already granted, so no manifest change. Whether Confluence accepts the app updating its own comment with version 2 is unverified live.
- **C8** edit-section compares the macros of the replaced range with the new body (decorative toc, anchor and status left out). A confirmed change the scorer alone would ignore is recorded and commented on by the tool, since the trigger never sees it.
- **C9** list-flagged-edits returns `agentReason: { text, note }`; the four write tools and Dismiss refuse a caller with no account id; every UI action checks the page as the user before saying anything about an incident.

**Live on 5.9.0 (controller, 2026-11-30).** A confirmed agent wipe through safe-update-page returned `held-for-review` as v16; the app auto-restored it as v17 5.5 s later; the comment said a person decides. The byline showed the reason marked "(not checked)" and "Keep the agent's change"; Keep wrote v18 as the user and it was not restored again after 25 s. The comment was updated to version 2 with "Update: edit 16 was kept by @user", so C7's version assumption (a new comment is version 1, the update writes 2) holds live. A wipe leaving one empty info panel was auto-restored. "Retired, ask the payments team." was flagged with the short-note comment.

**Fix round 1 (review), 5.10.0 (development).**
- Images are matched by `ri:filename` or `ri:url`, tables by their text and images (src/score/stats.ts), so a new tiny image or new "x" tables no longer keep a wipe at flag.
- Only named macros that show content kept elsewhere (include, excerpt-include, jira, children, pagetree, contentbylabel, recently-updated, detailssummary, attachments, blog-posts) can lower a wipe to flag; that flag is marked `elsewhere`, always commented on unless comments are off, and the card says "The page was replaced by a macro that shows content from elsewhere." Unknown body-less macros count as nothing kept. Whether an include or Jira macro points at anything real is not checked.
- Controller ruling (the held-for-review part is superseded by "Proposals", below): an agent's confirmed change is never lowered by the short-note rule, the exemption or the restore cap; if it is wipe-shaped it is held (auto-restored where the space restores automatically) and the tool says `held-for-review`. The write tools answer `review-pending` to a new confirmed destructive write while an agent change on the page waits for a person: an open incident with a reason, or an auto-restored one less than 24 hours old (there is no button to decline an auto-restored change, so without a limit the page would stay blocked for the 90 days the record lives).
- A must-tell comment no longer shares the per-page cap comment; a failed comment reference is logged (`comment-ref`, ids and status); the C8 tool comment needs a recorded incident; the follow-up line runs after the claim is given back and waits at most 3 s; C8 treats a filled body macro replaced by an empty one as dropped; text inside `ac:adf-attribute` does not count towards the short-note minimum.

**Fix round 2 (review), 5.11.0 (development).**
- Regression from fix round 1, fixed: a page whose only content was a macro outside the named list (draw.io, view-file, an app's macro) scored wipe on every save, because that macro counted before the edit and not after. Every content-bearing macro now counts on both sides, matched by signature (name and parameters, and text for body macros), so a diagram edit or an unchanged save is not a wipe and a new macro still does not stand in for an old one.
- A table counts as kept when at least half of its cells survive (a kept table with an edited cell is kept; new "x" tables are not).
- Text inside `ac:adf-attribute` is left out of the removed share and every text floor.
- The comment update reads Edit Guard's stored comment reference right before the PUT and, on a 409, once more before a single retry; a late update never moves the stored version back. The app has no comment read scope, so Confluence's own version is not read.

**Fix round 3 (review), 5.12.0 (development).** The diagram-only page held live on 5.11.0 (saved unchanged and diagram edited both logged `ignore`).
- Table matching is linear: no work when the after-version has no tables, one index of the cells that sit in exactly one before-table (a cell shared by several, such as "N/A", identifies none), one pass per after-table. 4.5 MB of tables sharing a cell, wiped to a paragraph, one table or 200 KB of tables, each scores in under 2 s (it was 4.3 s to 13.1 s).
- A table is kept only when at least half of its identifying cells survive and at least one of them is not a header cell (first row or th): a reused header row alone keeps nothing.
- Fix round 4: a one-row table has no header row (all its cells are data) unless its cells are th, so an unchanged one-row table kept while the prose is deleted is a flag again, not a short note.
- For the emptied check, a body-less macro counts only when the page had one of that name: a diagram edited in place is still there, a new macro of another name is not.
- For Part D's docs: wiping the text of a page while keeping its only pre-existing diagram or widget is a flag, not a wipe.

## Round 2 settings, default, demo, docs (D1 to D5), 6.0.0 (development, 2026-11-30)

Live on 6.2.0 after the owner approved the upgrade (install on major 6):
- The site settings page is at Confluence administration, Settings, Apps, "Edit Guard". Before any save it showed the built-in default (auto-restore off). Saving as the owner, a Confluence admin, answered "Site default saved. Spaces without their own settings use it." and showed "Last changed by" with the owner's name, so the `administer` on `application` check works live.
- The demo space page said "This space uses the site default, set by a Confluence admin." with auto-restore off. The demo button answered "The 4 demo pages are already in this space, so nothing was added. Edit Guard also turned on automatic restore in this space, so a wiped page is put back at once." After a reload the page said "This space has its own settings."
- In the spike space (own settings, auto-restore on), a fourth wipe of the test runbook within the hour was flagged, not restored, with the comment "Edit Guard stopped restoring this page after 3 restores in an hour."
- Not checked live: a wipe in a space on the flag-only default (no spare space without its own settings), and what a user who is not a Confluence admin sees on the site settings page (needs a second account).

- **D1 site default.** `confluence:globalSettings` module `edit-guard-site-settings` (src/ui/site-settings.tsx). The Forge module reference says the module "adds a link to the left navigation menu in Confluence global settings" and states no admin rule [checked 2026-11-30]; global settings is the Confluence administration area, so the link is expected to show to Confluence admins only [assumption, not tested]. The resolver does not rely on that: `setSiteSettings` checks as the user with v1 `GET /wiki/rest/api/user/current?expand=operations` for `administer` on `application`. The Cloud v1 reference lists the `operations` field and the scopes (classic `read:confluence-user`, granular `read:content-details:confluence`) but not that targetType; developers report it on the Atlassian developer community [unverified live]. Any failure of the check refuses the save ("could not check your permissions"), so the page is safe before the scope is approved. Storage: `site-settings` key; a space's own `settings:<spaceId>` wins; both read in parallel per event (src/store/incidents.ts `resolveSettings`). "Use the site default" deletes the space key.
- **D1 approval.** Adding `read:confluence-user` is a scope change: `npx forge lint` reports MAJOR_VERSION_RULE ("Change due to scope modification"). Adding the global settings module alone does not (lint without the scope: no issues). Deployed as 6.0.0 with `--approve MAJOR_VERSION_RULE` (the developer's acknowledgment). The existing development install stays on 5.12.0 until it is upgraded with `npx forge install --upgrade -e development` and the site admin approves the new permission; until then none of D1 to D3 is live there.
- **D2** `DEFAULT_SETTINGS.autoRestore` is false. Stored space settings are read as before (every stored record carries `autoRestore`, checked back to the first commit), so spaces that saved settings keep them.
- **D3** The demo button saves auto-restore on as the space's own settings, with the sensitivity and comments in force (its own or the site default), as the clicking user. Only a space whose own saved settings already restore counts as already on (nothing written); auto-restore inherited from the site default is saved as the space's own (fix round 1), so turning the site default off later leaves the demo space restoring. A failed save makes the result `partial` and says to turn it on below. Button renamed "Add demo pages and turn on automatic restore".
- **Copy:** the auto-restore sentence no longer says "so nothing was lost" (a restore does not bring back deleted attachments); it says the edit is still in the page history.

**Documentation-sourced facts the README, install guide and devpost state** [Atlassian docs, checked 2026-11-30; not observed]:
- Forge KVS is data residency enabled: its data "is held in the same location as the host Atlassian app" and moves with that app when an admin migrates the site's data. Source: https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/
- Uninstall lifecycle, same page: on uninstall the data is "soft deleted", then kept for the rest of the retention period in Atlassian's SOC 2 report; a new install can be relinked to it if requested within 21 days of the uninstall; the page states no date or number of days for the final delete.
- `confluence:globalSettings` "adds a link to the left navigation menu in Confluence global settings"; no admin rule is stated. Source: https://developer.atlassian.com/platform/forge/manifest-reference/modules/confluence-global-settings/
- v1 `GET /wiki/rest/api/user/current`: classic scope `read:confluence-user`, granular `read:content-details:confluence`; an `expand` parameter and an `operations` field on users; the `administer`/`application` value is not listed there. Source: https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-users/
- Not from Atlassian docs: that pages and comments Edit Guard wrote stay after an uninstall (our assumption, stated as such in the docs).

**Live facts behind the round 2 docs** (controller, development): 5.5.0 Atlassian MCP wipe restored in 4.8 s (above). 5.9.0 confirmed agent wipe held and put back in 5.5 s, Keep the agent's change not re-restored, comment update line, empty info panel wipe restored, short note flagged (Round 2 core, above). 5.10.0: a confirmed agent short note "Retired." was held for review and put back; a second confirmed wipe right after returned `review-pending` and wrote nothing. 5.11.0: a diagram-only page saved unchanged and with the diagram edited both scored ignore.

## Proposals (P1 to P5), 6.4.0 (development, 2026-12-01)

Deployed twice from the same commit: 6.3.0 and 6.4.0 hold the same code (a verbose rerun of a deploy whose first attempt failed with a transient BundlerError also went through). Major version 6, no scope change, so no install upgrade or approval is needed.

Replaces the write-then-revert flow of round 2 for Edit Guard's own tools. Unit-tested (test/actions.test.ts "proposals", test/resolvers.test.ts, test/incidents.test.ts "ProposalStore", test/notify.test.ts, test/copy.test.ts, test/on-update.test.ts).

**Live on 6.4.0 (controller, 2026-12-01).** On the spike runbook at version 27:
- `safe-update-page` to "Retired." was refused with the proposal hint.
- Confirmed with a reason, it returned `proposed` (id `4554797:27:137f7d03`), and no new version was written.
- The same call again returned `review-pending`.
- `list-flagged-edits` showed the proposal with status `proposed` and `agentReason { text, note }`.
- The byline read "Edit Guard: 3 risky edits, 1 proposed change". The card showed "An AI agent proposes a change", "Nothing has been changed on the page", the reason "(not checked)", the removed sections, "It would leave no sections.", Approve and Decline.
- Approve wrote version 28, "Applied an AI agent's change, approved by Tinkers through Edit Guard", which was not restored after 25 s. So the display name lookup and the trigger's marker skip work live.
- The comment updated to "Update: approved by @user, now version 28."

On 6.4.0 the same call again returned `review-pending`; since fix round 1 (6.5.0) the same caller, base version and body get their own proposal back (below).

**Live on 6.5.0 (controller, 2026-12-01).**
- A confirmed `edit-section` that removed 28% of the text was written as an ordinary edit (version 31): below the destructive threshold, as designed.
- A confirmed `safe-update-page` to "Retired." returned `proposed` (`4554797:31:648164be`). The identical call again returned `proposed` with the same id, and nothing else was stored.
- Decline from the space review page answered "Declined. Nothing was written, and the page stays as it is.", and the row read "Declined by <user>, just now". `list-flagged-edits` showed status `declined` with `resolvedBy` and `resolvedAt`.

Not checked live: stale, a flag-only space, the all-spaces section, a second account.

- **P1 Stored, not written.** A destructive change (flag or wipe, wipe-shaped changes counted as wipes, dropped macros as flags) that any of the four write tools gets with `confirm_destructive: true` and a reason is stored as a proposal; the tool answers `{ status: 'proposed', proposalId, message }` and never calls the page update (src/mcp/actions.ts `propose`). It does not read the auto-restore setting. Only a user whose page operations include `update` can propose (checked as them before anything is stored), so a viewer's agent cannot leave proposals and comments. A proposed body over 1,000,000 characters is refused as `rejected`.
- **Storage** (src/store/proposals.ts). The record `proposal:<pageId>:<baseVersion>:<hex8>` holds page, space, base version, the damage report (counts, removed headings, excerpt), the reason, the caller, the time, the tool, the proposed body's section titles (at most 10) and a SHA-256 of the body. The body is in chunks `proposal-body:<id>:<n>` of 32,000 UTF-16 units, never splitting a surrogate pair. Forge's documented limit is 240 KiB per value and 500 characters per key (https://developer.atlassian.com/platform/forge/limits-kvs-ce/, read 2026-11-30); JSON writes a control character as six bytes, so a chunk is at most 192,000 bytes. Reassembly needs every chunk and a matching hash, else the body reads as missing. TTLs: body and slot 7 days, record and its index keys 14 days (so it can show as expired), all counted from the proposal time. The body is deleted, and the excerpt, section titles and outline cleared, when a proposal leaves `proposed`.
- **One pending proposal per page**: `proposal-slot:<pageId>` written with FAIL_IF_EXISTS. A second confirmed change answers `review-pending` (message unchanged). A held slot whose proposal expired, or whose base version is no longer the page's version, is closed (`expired` or `stale`, under the proposal's claim so an approval in flight wins) and the new proposal takes the slot. Ordinary (non-destructive) writes are not held up; one that lands makes the pending proposal stale.
- **Status** (src/guard/proposals.ts `proposalStatus`): stored `proposed` reads as `expired` after 7 days and as `stale` when the page's current version (from the as-user view check, v2 `GET /pages/{id}` `version.number`) is not the base version. Stored statuses: proposed, approved, declined, stale, expired.
- **P2 Approve** (src/ui/resolvers.ts `approveProposal`): needs an account id; the proposal must be in the caller's scope and its page viewable as the user. Under the claim `restore-claim:proposal:<id>`: read the page as the user; not at the base version means stale (comment updated), unless that newer version is this approval's own write behind a lost response (version base+1, approve prefix, marker hash and author match), which is then recorded as approved. Otherwise: read and verify the body, look up the user's name (v1 `GET /wiki/rest/api/user/current`, `read:confluence-user`, already granted), store a write marker for base+1 bound to the message "Applied an AI agent's change, approved by <name> through Edit Guard" (without a name: "...through Edit Guard, approved by the author of this version") and the user, 1 h TTL, then v2 `PUT /pages/{id}` as the user with version base+1. A 4xx drops the marker; 403/404 answer not-permitted; a moved page marks it stale. A 5xx or timeout keeps the marker and the claim (the write may have landed). The trigger treats "Applied an AI agent's change" like "Restored by Edit Guard": skipped only when the marker matches message and author, otherwise scored like any edit (tested both event orders, and a copied message by another author is restored).
- **P2 Decline**: edit right checked as the user, status `declined` with who and when, nothing written, slot freed.
- **P3 Comment**: posted as the app unless the space's comments setting is `off` (whatever else it is), once per proposal (notification claim `notified:proposal:<id>`), reference in `comment:proposal:<id>`. "An AI agent working for @user proposes a change to this page that would remove <counts>. Nothing has been changed. Approve or decline it from Edit Guard on this page." Never page text, section titles or the reason. One line added on approve, decline or stale (src/guard/comment-update.ts, shared with the incident follow-up).
- **P4** `list-flagged-edits` returns `{ edits, proposals }`; each proposal: proposalId, pageId, spaceId, title, baseVersion, currentVersion, appliedVersion, status, level, lost (counts), textRemovedRatio, at, accountId, resolvedBy, resolvedAt, `agentReason: { text, note }`. No body, excerpt, removed or kept section titles. No `get-proposal` tool: list-flagged-edits with a space filter answers the same question, and a new action would change the tool list every client caches.
- **Removed**: agent intents (`agent-intent:` keys, the trigger's intent branch, the agent exemption from the restore cap, the agent wording in incident comments), `held-for-review`, `AGENT_CONFIRMED_MESSAGE`. Incidents with `agentReason` recorded before this version still display as before.
- **UI**: byline cards (src/ui/proposal-card.tsx) with Approve and Decline for people who can edit the page (as-user page operations), "Edit Guard: 1 proposed change" in the byline title (from the slot, no Confluence call), recent proposal decisions under "Recent decisions"; the space page and all-spaces page list proposals above the edits.
- **Scopes**: unchanged.

**Fix round 1 (review), 6.5.0 (development).** Unit-tested; not checked live.
- An approval that landed behind a 5xx or timeout is no longer recorded the opposite way. Before the PUT the record stores `applying { version, messageHash, by, at }`. Every closer records `approved` (with the comment's approved line) when that version of the page, read as the user, carries that message by that user: Approve's next click, Decline, `closeProposal` when the agent proposes again, and the readers' staleness check (byline, review pages, `list-flagged-edits`). This works without the 1 h write marker. A failed read other than 403/404 refuses the close instead of guessing.
- The slot records when it was taken. A slot whose proposal record is not there yet is taken over only after 120 s (`PROPOSAL_SLOT_GRACE_MS`), so a concurrent call still storing its body keeps it.
- The proposal record is written after its body chunks and its index keys, so a failed write never leaves a record without them.
- A retried call after a lost reply (same user, base version and body hash) gets its own `proposed` result and id back, not `review-pending`, and no second comment.
- The byline title reads one `inc:<pageId>:` prefix query (as before proposals), the `proposal-slot:<pageId>` key and, when a slot exists, one `proposal:<id>` record. Never a body, never the page's proposal list, no Confluence call (tested). The 10 s title load seen once on 6.4.0 is not explained by these reads [assumption: a cold start after the deploy; not measured].

**Fix round 2 (review), 6.6.0 (development).** Unit-tested; not checked live.
- The readers' check (`settleApplied`) takes the proposal's decision claim, as `closeProposal` does. While Approve or Decline holds the claim it records nothing. Every path adds the "Update: approved" comment line only when its own write recorded the approval, so the line is added once (test: a reader opens the byline and `list-flagged-edits` while Approve's PUT is in flight).
- Approve answers a clean error and gives the claim back when only a read failed before the page write (current page, landed check, body). The claim stays only from the write until Confluence said it did not land. Approve's and Decline's expiry branches answer an error instead of throwing when the landed check cannot read the page.
- The landed check reads the version's details only: v2 `GET /pages/{id}/versions/{n}` (operationId `getPageVersionDetails`, scope `read:page:confluence`, already granted; response `DetailedVersion`: number, authorId, message, no body; from openapi-v2.v3.json, read 2026-12-01) [unverified live].

## Round 3 (F1 to F3), 6.7.0 (development, 2026-12-01)

Minor version 6.7.0, manifest unchanged, so no scope change and no install upgrade or approval. Unit-tested (test/score.test.ts "proposalPreview", test/copy.test.ts "proposalPreviewCopy", test/actions.test.ts "F1", test/resolvers.test.ts "what the proposed page would say", test/notify.test.ts "round 3", test/on-update.test.ts "F2"); not checked live.

- **F1 Approve is not blind.** When a proposal is stored, `propose` (src/mcp/actions.ts) also stores `preview` (src/score/preview.ts): the proposed page's visible text from the scorer's own blocks (`visibleBlocks`: no tags, macro parameters, `ac:placeholder` or `ac:adf-attribute` text), whitespace collapsed, one line per heading, paragraph, list item, table cell or code body, cut to 1,500 characters, with the full length and a count of images and body-less macros. The card (byline, space page, all-spaces page) shows "What the page would say" in the quote box and "and N more characters" when cut; "The page would be empty."; "The page would have no text, only images or macros." when only those are left; "A preview is not available for this proposal." for proposals stored before 6.7.0. The card never reads the chunked body. The preview is page content: only rows that passed the as-user view check carry it; `updateProposal` cannot change it and deletes it when the proposal leaves `proposed`; `list-flagged-edits` and the MCP results never include it.
- **F2 A wipe left in place is always told.** A flagged wipe in a space with automatic restore off (not at the restore cap) gets the comment kind `left` (src/guard/notify.ts `commentKind`), posted under every comments setting except off: "Edit N by @editor emptied this page or removed most of it (<counts>). Edit Guard did not put it back because automatic restore is off in this space. To put the page back, open Edit Guard on this page and choose Restore." One per incident (the existing notification claim, also on the duplicate path). The cap's one comment per page per hour is unchanged. A wipe that changed before the auto-restore (`changed-since`, auto-restore on) still follows the comments setting.
- **F3** devpost: we found no app that restores a page automatically, right after a damaging edit. README and the install guide did not make the claim.

**Fix round 1 (review), 6.8.0 (development, 2026-12-01).** Manifest unchanged, no scope change. Unit-tested; not checked live.
- A wipe Edit Guard did not put back because the page changed again before the auto-restore (`changed-since`), or during it with the restore undone (`restore-raced` with an undo), gets the comment kind `changed` under every comments setting except off, once per incident: "Edit N by @editor emptied this page or removed most of it (<counts>). Edit Guard did not put it back because the page changed again before Edit Guard could restore it. Open Edit Guard on this page to compare the versions, and restore by hand if needed." It does not say "choose Restore": for a `changed-since` incident the panel and the lists offer Compare versions and Dismiss only (src/ui/byline.tsx, src/ui/review-table.tsx), and the resolver refuses Restore. A raced restore that later edits kept on the page (no undo) is still a plain flag that follows the setting.
- The card shows at most 60 preview lines; the lines past the cap count towards "and N more characters", formatted with separators ("2,700").
- The page comments help text on the space and site settings names the wipe left in place (automatic restore off, the restore limit reached, or the page edited again first).
- Install guide "What Edit Guard keeps" and the devpost privacy paragraph name the pending proposal's body and preview.

## Round 4 (S1, S2), development 6.9.0 to 6.11.0 (2026-12-01)

Manifest unchanged throughout, so no scope change and no install upgrade or approval. Unit-tested (test/score.test.ts "round 4", test/copy.test.ts "round 4 sensitivity copy"); not checked live. The fixes come from the judge's own cases against `scoreEdit` and the review of the first two cuts. The rule as it now stands (src/score/damage.ts `headingLoss`):

- **Lost headings = min(the drop in the number of headings with text, the gone headings).** A heading is gone when its title is gone, or when it is no longer a heading (its title kept only as text) and its section's own body, up to the next heading, is gone: at least half of its words, in characters, missing from the after-version. The words the page is missing are shared out over every place each word was, so the result does not depend on section order.
- **Titles** match as whole blocks (a heading at any level, or a visible block of its own), ignoring case, whitespace and leading or trailing punctuation, so "**Detection:**" keeps "Detection". Text in `ac:adf-attribute`, `ac:placeholder` or inside a longer block does not keep a title. Duplicate titles count by occurrence; a paragraph that was already there does not stand in for a deleted heading.
- **Not counted:** renames (the count does not drop), headings turned into bold text over an intact section, a heading still a heading whose body was emptied (as `edit-section` leaves it), headings with no text. **Counted:** a section deleted with its heading, and a section whose body was deleted while its title was left as bold text.
- **Removed sections** names gone titles, those whose section body is gone first, then the rest, no more than the lost headings, in page order: Alpha renamed and Beta deleted names Beta.
- **S2:** `SECTION_LOSS.normal` adds 1 lost heading with 35% of the text. One section holding 44% deleted flags at both levels, also when its title is left as bold text; one runbook section (about 15%) passes on Normal and flags on Strict; 34% with one heading passes on Normal.
- Word counts run only when they decide something (a heading kept as text, or more gone titles than lost headings). 4.5 MB generated page: wipe 193 ms, half the sections deleted 288 ms, every heading demoted 375 ms, every section body deleted under a bold title 315 ms.
- Versions: 6.9.0 counted renames as lost; 6.10.0 capped lost headings by the drop in count, which let a section body deleted under a bold title pass; 6.11.0 is the rule above.
- Settings copy (src/ui/copy.ts `SENSITIVITY_OPTIONS`, `SENSITIVITY_HELP`, now used by the settings form), README, install guide and devpost updated. Same-size rewrites still pass.

## Product limits (for the install guide)

- **Deleting, trashing or moving a page is not seen.** The trigger subscribes to `updated:page` and `snapshotted:page` only (manifest.yml). Adding a restriction that leaves Edit Guard out ends the protection silently (see the next point).
- **Leftovers no longer hide a wipe; real content still does (round 2, C2).** A wipe keeps at most 10% of the before's content-bearing structure; empty panels, tables and macros do not count as kept. Still flags, not wipes: more than 10% of the text left, a short note of 5 to 300 characters (C3), a page's only existing diagram or widget kept with the text deleted, an image-only page replaced by one new image (fix round 3, G3).
- **Auto-restore puts back content someone removed on purpose.** To remove sensitive text for good: choose Keep the edit instead, then delete the older versions that hold the text from page history (the current version cannot be deleted). Keep clears Edit Guard's excerpt and section titles (src/store/incidents.ts, `RESOLVED`).
- **An agent's reason is its own claim (round 2, C1).** It is shown as not checked and never acted on: a confirmed change is a proposal and waits for a person (Proposals, above).
- **Pages the app cannot see are not protected.** If a page is restricted to specific people and Edit Guard is not among them (Confluence lists "Edit Guard - Can edit" in the Share dialog for pages the app created; for other restricted pages it is presumably absent unless added [assumption, not tested]), observed: the app gets **no event** for edits, and an **app-side read of the page fails**. A manual one-click restore as the user (who can see the page) is **unverified**: the spike's app-side guard threw before it ran. Fix for the user: add Edit Guard to the page's restrictions. Owner step 4; S1 and S2.
- **An edit can still go unrecorded if Confluence or KVS stays down for minutes.** The trigger retries within 10 s, then asks Forge to redeliver the event up to four times over about 7.5 minutes (30, 60, 120, 240 s). If every attempt fails, the edit is not recorded and one `error` line is logged with `retryCount: 4`. An error after the incident is recorded is not redelivered; the incident stays open for a person.
- **Live docs edited in the editor are checked about 10 minutes late**, and only at autosave snapshots (S1 live docs).
- **Right after install (and probably after an upgrade), wait a couple of minutes**: events for writes in the first one to two minutes were never delivered (S1).
- **The agent gate judges damage, not intent.** `safe-update-page` scores what a change removes, the same way the trigger does. Three cases pass by design:
  - Replacing text with the same amount of other text scores as no damage, so a rewrite that changes the meaning is written.
  - Several smaller edits that each remove less than the threshold are not refused, even when together they remove most of the page.
  - An agent can set `confirm_destructive` with a reason without being refused first. Since the proposals change that only stores the change for a person to approve or decline; nothing is written.
- **The MCP tools need an org admin** to enable "Expose tools to MCP-compatible apps" on the app in admin.atlassian.com (off by default), and Rovo active (S4).

## Carry-over for later tasks

- Task 4: `String(event.content.space.id)`; `Incident.at` from `event.eventCreatedDate`; skip own restores by message; ignore `selfGenerated`; subscribe to `snapshotted:page` too; a no-change publish (S1, v7) is a new version and must score as no change.
- Task 4: **no agent marker observed; the design must not rely on one** (spec: judge the damage, never the author). No agent write was recorded in the spikes.
- Task 5: resolvers must not depend on an app-side read before an as-user restore (on a page restricted away from the app, that read fails and would block a restore the user may be allowed to make). Read and restore as the user, and check the as-user restore on a restricted page live.
- Actions: never log the raw payload (it carries `contextToken`).
- The judged build should be deployed to production, not development.

## Spike leftovers to clean

Do these when the real modules land (Task 4 onwards), before the demo:
1. Done: the spike modules and code are gone (byline and resolver in Task 5, trigger in Task 4, `spikeGetPage` replaced by the real MCP tools in Task 6).
2. Done: the `spike:*` KVS keys. The Task 4 handler's one-off cleanup deleted 40 keys on 2026-11-30 at 05:55 UTC (Task 4 check); the cleanup code was removed in Task 4 fix round 1. Its flag key `cleanup:spike-v1` (a timestamp, no user data) stays in KVS; nothing reads it. `forge logs` for the development environment hold expired context tokens from the spike (05:10-05:17 events, the 05:39:41 get-page call) and can hold user identifiers; they cannot be deleted by the app and age out. Never paste development logs into tracked files or tickets.
3. Delete or archive the space "Edit Guard spike" (`EGSPIKE`, id 4292621) with its pages, including "EG Spike restricted", which is now restricted to the owner alone (the app was removed from it). If the space is kept for the demo, either delete that page or add Edit Guard back to its restrictions, so it does not show as an unprotected page.
4. The round-trip on the owner's page "Getting started in Confluence from Jira" (4260003) left two extra versions (app edit v2, restore v3) in its history; content is identical to v1. Nothing to do unless the history matters for the demo.
5. Done in Task 6: `read:confluence-content.all` dropped (major version 4); every remaining scope has a caller (see "What is deployed now").
6. The `edit-guard` MCP server registered in the owner's local Claude Code config for this project: `claude mcp remove edit-guard -s local` after the demo, or keep it for the video.
7. Done in Task 4: the trigger subscribes to `updated:page` and `snapshotted:page` only (`created`, `initialized`, `started`, `published` dropped).
8. The development install on the test site: deploy to production and install the production version before judging (tool names then lose the `_development` suffix; re-check S4 there).
