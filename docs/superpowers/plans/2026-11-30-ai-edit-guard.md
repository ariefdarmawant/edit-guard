# AI-Edit Guard Implementation Plan

**Goal:** A Forge app for Confluence Cloud that flags damaging page edits from any source, restores the previous version in one click (automatically for wipes), and gives AI agents MCP tools that refuse destructive writes unless the agent confirms with a logged reason.

**Architecture:** A pure damage scorer compares two storage-format bodies. A Forge event trigger runs it on every page update and live-doc snapshot, records incidents in Forge KVS, and restores wipes through the Confluence version API. UI Kit modules (page byline, space page) show incidents and offer restore; `action` functions exposed through `rovo:mcp` give agents safe read and write tools over the same core.

**Tech Stack:** Atlassian Forge (Node 22 runtime), TypeScript, `@forge/api`, `@forge/kvs`, `@forge/resolver`, `@forge/react` (UI Kit), Vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-ai-edit-guard-design.md` (research behind it: `docs/research/`).

## Global Constraints

- Confluence pages only (published pages and live docs); Jira, blog posts, whiteboards, databases and comments are out.
- Judge the damage, never the author; do not claim an edit came from AI.
- No page copies stored by the app; versions come from Confluence history. No egress: the app keeps "Runs on Atlassian".
- Auto-restore only on level `wipe`, only when the space setting is on (default on), only when the damaged version is still the latest, always announced with a one-click "Keep the edit instead".
- Every app restore sets the version message `Restored by Edit Guard (edit <n> removed <summary>)`; edits carrying that prefix are never flagged.
- Excerpts are shown only to users who can view the page.
- `safe_update_page` refuses levels `flag` and `wipe` unless called with `confirm_destructive: true` and a non-empty `reason`; confirmed writes are recorded with the reason.
- Develop on a `forge site provision` demo site. `rovo:mcp` is Preview; also define `app.rovo` metadata.
- Copy: plain words, no em dashes. Product name in UI: "Edit Guard".
- TDD with Vitest for all logic; spikes (Task 1) are exploratory and exempt. No Claude or AI attribution in files or commits; commit as the repo-local author; never push, never deploy to a site other than the owner's demo site without his yes.
- Deadline: Devpost submission 22 Dec 2026, 12:00 PT. If time runs short, cut in this order: Task 8, the strict/normal presets, per-space settings (one site-wide setting), filters in the review list. The MCP tools stay.

## Prerequisites (owner, before Task 1)

- An Atlassian account, `npm i -g @forge/cli`, and `forge login` run by the owner in his own terminal (the API token never passes through an agent).
- A demo site from `forge site provision` (Confluence included), with the owner as site and org admin.

## File Structure

| Path | Responsibility |
|---|---|
| `manifest.yml` | Modules, scopes, trigger, UI modules, actions, `rovo:mcp`, `app.rovo` |
| `src/score/stats.ts` | `storageStats`: counts text and structure in a storage-format body |
| `src/score/damage.ts` | `scoreEdit`: compares two bodies into a `DamageReport` |
| `src/confluence/client.ts` | REST wrappers: read a version, read current, restore a version |
| `src/store/incidents.ts` | Incident records and per-space settings in KVS |
| `src/guard/on-update.ts` | Trigger handler: score, record, auto-restore, loop guard |
| `src/guard/restore.ts` | `restoreIfLatest`: the one restore path every caller uses |
| `src/ui/resolvers.ts` | Resolver functions for the UI modules |
| `src/ui/byline.tsx`, `src/ui/space-page.tsx` | UI Kit views |
| `src/mcp/actions.ts` | `get_page`, `safe_update_page`, `list_flagged_edits`, `restore_page` |
| `test/fixtures/*.xml` | Storage-format before/after pairs |
| `docs/spikes.md`, `docs/install-guide.md`, `README.md` | Spike findings, judge install guide, overview |

## Review Focus

1. The same update event delivered twice (Forge retries async events): exactly one incident and at most one restore. Test in Task 4.
2. Someone edits the page after the damage but before the handler runs, or before a user clicks Restore: never overwrite the newer edit; the incident stays open with "changed since". Tests in Task 4 and Task 5.
3. The app's own restore fires a new update event: it is recognised by the version message and never flagged or restored again. Test in Task 4.
4. A user without view permission opens the space review list: the row shows no excerpt or title. Test in Task 5.
5. Very large pages (near 5 MB) and macro-heavy pages: scoring stays under 2 s and does not throw on unknown macros or malformed storage. Test in Task 2.

---

### Task 1: Scaffold and spikes S1-S4

**Files:**
- Create: `manifest.yml`, `package.json`, `tsconfig.json`, `vitest.config.ts`, `src/index.ts`, `docs/spikes.md`

**Interfaces:**
- Produces: `docs/spikes.md` with one section per spike: what was tried, the raw evidence (event payload excerpt, HTTP status, response shape), and the decision. Later tasks read their Forge-specific details (payload paths, endpoint shapes, `asApp` or `asUser`) from this file.

- [ ] **Step 1: Scaffold** with `forge create` (UI Kit template, Confluence), switch to TypeScript, add Vitest with one passing smoke test, `forge deploy` and `forge install` to the demo site. Commit `chore: forge app skeleton`.
- [ ] **Step 2: S1 events.** Subscribe to `avi:confluence:updated:page` and `avi:confluence:snapshotted:page` with scope `read:confluence-content.summary`; log the full payload for: a normal edit, an edit through the REST API, an edit through Atlassian's remote MCP server from Claude Code (if available), a live-doc edit. Record in `docs/spikes.md`: where page id, version number, editor and `updateTrigger` live (docs say `content.id`, `content.version.number`, `content.version.by`), whether anything marks agent writes, and whether live docs create numbered versions.
- [ ] **Step 3: S1 bodies.** From the trigger, fetch the current and previous version bodies in storage format (v2 `GET /wiki/api/v2/pages/{id}` with `body-format=storage` and `version`, or the v1 content endpoint if v2 lacks a body at a version). Record the working calls and scopes.
- [ ] **Step 4: S2 restore and S3 loop guard.** Call v1 `POST /wiki/rest/api/content/{id}/version` with `{"operationKey":"restore","params":{"versionNumber":N,"message":"Restored by Edit Guard (spike)","restoreTitle":false}}` first `asApp()` from the trigger, then `asUser()` from a resolver, on a page the app did not create and on a restricted page. Record which works, the resulting version's author and message, and whether the restore fires an update event carrying the message.
- [ ] **Step 5: S4 MCP.** Add one `action` (`get_page`, `actionVerb: GET`) and a `rovo:mcp` module listing it, plus `app.rovo` metadata; deploy; as admin enable external exposure; connect Claude Code to `https://mcp.atlassian.com/forge/<appId>`; call the tool. Record every admin and client step a judge would repeat.
- [ ] **Step 6: Decide** in `docs/spikes.md`, per the spec's section 10: (a) auto-restore kept or dropped (S2), (b) loop-guard key = version message (default) or author, (c) MCP kept or switched to Rovo actions behind a small `rovo:agent` (S4 fails if the tool cannot be called from Claude Code by the end of day 2), (d) live docs in or out. Commit `docs: spike findings and decisions`.

### Task 2: Damage scorer

**Files:**
- Create: `src/score/stats.ts`, `src/score/damage.ts`, `test/score.test.ts`, `test/fixtures/` (pairs named `<case>.before.xml` / `<case>.after.xml`)

**Interfaces:**
- Produces:
  - `type StorageStats = { textChars: number; images: number; tables: number; macros: number; headings: number; links: number }`
  - `storageStats(storage: string): StorageStats` (text excludes markup and whitespace runs; images = `ac:image`; tables = `table`; macros = `ac:structured-macro`; headings = `h1`-`h6`; links = `a` and `ac:link`)
  - `type Level = 'ignore' | 'flag' | 'wipe'`
  - `type DamageReport = { level: Level; textRemovedRatio: number; lost: Omit<StorageStats, 'textChars'>; excerpt: string }` (`lost` counts only decreases; `excerpt` is up to 200 chars of the largest removed text run)
  - `scoreEdit(before: string, after: string, sensitivity: 'normal' | 'strict'): DamageReport`
- Initial thresholds (the builder may tune them, but every named test below must keep passing): `wipe` when `before.textChars >= 40` and after has under 10% of the text (90% or more removed) and no images or tables left. `flag` (normal) when `textRemovedRatio >= 0.5`, or any table or image is lost together with at least 25% of text, or 3 or more structural elements are lost in total. Strict lowers 0.5 to 0.3 and 3 to 2.

- [ ] **Step 1: Write the failing tests** in `test/score.test.ts` over fixtures: `typo-fix`, `section-rewrite`, `reorder-sections`, `add-content` give `ignore`; `half-deleted`, `table-and-image-removed` give `flag`; `body-emptied` (after = `<p />`, the community-thread failure), `ninety-five-percent-removed` give `wipe`; `section-rewrite` under `strict` still gives `ignore`; `forty-percent-removed` is `ignore` under normal and `flag` under strict; `storageStats` on `macros-heavy` counts macros without throwing on unknown macro names; malformed storage (unclosed tags) does not throw; a generated 4.5 MB body scores in under 2 s (Review Focus 5); `excerpt` of `half-deleted` contains its removed paragraph.
- [ ] **Step 2: Run** `npx vitest run test/score.test.ts`. Expected: FAIL (modules not found).
- [ ] **Step 3: Implement** `storageStats` with a single linear tag scan (no DOM library; storage is XHTML with `ac:`/`ri:` namespaces) and `scoreEdit` per the thresholds above.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: damage scorer for page edits`.

### Task 3: Confluence client and incident store

**Files:**
- Create: `src/confluence/client.ts`, `src/store/incidents.ts`, `test/client.test.ts`, `test/incidents.test.ts`

**Interfaces:**
- Consumes: endpoint shapes and the `asApp`/`asUser` decision from `docs/spikes.md`.
- Produces:
  - `type PageVersion = { pageId: string; spaceId: string; title: string; version: number; message: string; authorId: string; storage: string }`
  - `getPageVersion(pageId: string, version: number, as: 'app' | 'user'): Promise<PageVersion>`
  - `getCurrent(pageId: string, as: 'app' | 'user'): Promise<PageVersion>`
  - `restoreVersion(pageId: string, version: number, message: string, as: 'app' | 'user'): Promise<{ newVersion: number }>`
  - `canView(pageId: string): Promise<boolean>` (as user)
  - `type Incident = { id: string; pageId: string; spaceId: string; version: number; prevVersion: number; editorId: string; at: string; report: DamageReport; status: 'open' | 'restored' | 'auto-restored' | 'kept' | 'dismissed' | 'changed-since'; restoredVersion?: number; agentReason?: string }` (id = `${pageId}:${version}`, which makes recording idempotent)
  - `type SpaceSettings = { autoRestore: boolean; sensitivity: 'normal' | 'strict' }` (default `{ autoRestore: true, sensitivity: 'normal' }`)
  - `IncidentStore` with `put(i: Incident): Promise<boolean>` (false when the id already exists), `get(id)`, `update(id, patch)`, `listBySpace(spaceId, limit: number)`, `openForPage(pageId)`, `getSettings(spaceId)`, `setSettings(spaceId, s)`; a KVS implementation and an in-memory implementation for tests, both passing the same test suite.

- [ ] **Step 1: Write the failing tests:** client functions map a recorded v2/v1 response (from the spike evidence) into `PageVersion`, send the restore body from Task 1 Step 4, and turn a 403 into `NotPermitted` and a 404 into `NotFound` errors; the store's shared suite: `put` twice with the same id returns `true` then `false`, `listBySpace` returns newest first and respects `limit`, `openForPage` returns only `open` and `changed-since`, settings default as above.
- [ ] **Step 2: Run** `npx vitest run test/client.test.ts test/incidents.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with `@forge/api` `requestConfluence` (mocked in tests via `vi.mock`) and `@forge/kvs` (keys `inc:<id>`, a per-space index `space:<spaceId>` capped at 500 ids, `settings:<spaceId>`).
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: confluence client and incident store`.

### Task 4: Update handler and restore path

**Files:**
- Create: `src/guard/on-update.ts`, `src/guard/restore.ts`, `test/on-update.test.ts`
- Modify: `manifest.yml` (trigger on `avi:confluence:updated:page`, plus `avi:confluence:snapshotted:page` if Task 1 kept live docs; scopes from the spikes)

**Interfaces:**
- Consumes: `scoreEdit` (Task 2); client and `IncidentStore` (Task 3).
- Produces:
  - `RESTORE_PREFIX = 'Restored by Edit Guard'`
  - `restoreIfLatest(incident: Incident, as: 'app' | 'user', how: 'auto' | 'manual'): Promise<'restored' | 'changed-since'>`: restores `prevVersion` only if the current version equals `incident.version`, sets the message per Global Constraints, sets status `auto-restored` or `restored` with `restoredVersion`; otherwise marks it `changed-since`.
  - `onPageUpdate(event: unknown, deps?: { client; store }): Promise<void>` (deps injectable for tests)

- [ ] **Step 1: Write the failing tests** with the in-memory store and a fake client: a normal edit records nothing; a `flag` edit records one `open` incident; a `wipe` with auto-restore on restores and records `auto-restored` with `restoredVersion`; auto-restore off leaves it `open`; the same event twice gives one incident and one restore call (Review Focus 1); a newer version present at handling time gives `changed-since` and no restore (Review Focus 2); an event whose version message starts with `RESTORE_PREFIX` records nothing (Review Focus 3); version 1 (no previous) records nothing; a restore that throws `NotPermitted` leaves the incident `open` and logs one structured line.
- [ ] **Step 2: Run** `npx vitest run test/on-update.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the handler (read payload paths from `docs/spikes.md`; skip if `RESTORE_PREFIX`; fetch previous and current; score with the space's sensitivity; `put` the incident and stop if it already existed; auto-restore per Global Constraints).
- [ ] **Step 4: Run** the same command. Expected: PASS. Then deploy and do one manual wipe on the demo site; note the result in `docs/spikes.md` under "Task 4 check".
- [ ] **Step 5: Commit** `feat: flag and auto-restore damaging edits`.

### Task 5: Page byline and space review page

**Files:**
- Create: `src/ui/resolvers.ts`, `src/ui/byline.tsx`, `src/ui/space-page.tsx`, `test/resolvers.test.ts`
- Modify: `manifest.yml` (`confluence:contentBylineItem`, `confluence:spacePage`, resolver function)

**Interfaces:**
- Consumes: `IncidentStore`, `restoreIfLatest`, `canView`.
- Produces resolver definitions: `pageStatus({ pageId })` returns `{ open: Incident[]; lastAuto?: Incident }`; `restore({ incidentId })`; `keepEdit({ incidentId })` (restores the damaged version back as the user and marks `kept`); `dismiss({ incidentId })`; `spaceList({ spaceId, limit })` returns rows with `title` and `excerpt` blanked when `canView` is false; `getSettings` / `setSettings({ spaceId, settings })` (only space admins may set; check with the user's permissions).

- [ ] **Step 1: Write the failing tests** for the resolvers with fakes: `restore` on a page changed since returns `changed-since` and does not write (Review Focus 2); `keepEdit` after an auto-restore puts the edit back and marks `kept`; `spaceList` blanks title and excerpt for a page the user cannot view (Review Focus 4); `setSettings` by a non-admin is refused.
- [ ] **Step 2: Run** `npx vitest run test/resolvers.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the resolvers and the two UI Kit views. Byline title: "Edit Guard" with the open count, or "Restored automatically" after a wipe; panel: what was lost (counts and excerpt), editor, time, buttons Restore / Keep the edit instead / Dismiss. Space page: table of incidents (page, editor, time, what was lost, status, actions) and the two settings.
- [ ] **Step 4: Run** the tests; then deploy and click through flag, restore, keep and dismiss on the demo site. Expected: PASS and the clicks behave as the tests say.
- [ ] **Step 5: Commit** `feat: page byline and space review list`.

### Task 6: MCP gatekeeper

**Files:**
- Create: `src/mcp/actions.ts`, `test/actions.test.ts`
- Modify: `src/confluence/client.ts`, `test/client.test.ts`, `manifest.yml` (four `action` modules and the `rovo:mcp` module listing them, `app.rovo` metadata; or, if Task 1 switched to Rovo, a `rovo:agent` with the same four actions)

**Interfaces:**
- Consumes: client, `scoreEdit`, `IncidentStore`, `restoreIfLatest`.
- Adds to `src/confluence/client.ts`: `updatePage(pageId: string, storage: string, baseVersion: number, message: string, as: 'user'): Promise<{ newVersion: number }>` (v2 `PUT /wiki/api/v2/pages/{id}` with version `baseVersion + 1`; a 409 becomes a `Conflict` error).
- Produces action functions (inputs as the action schema; results are JSON the agent reads):
  - `get_page({ pageId })` returns `{ title, version, storage }`
  - `safe_update_page({ pageId, storage, baseVersion, confirm_destructive?, reason? })` returns `{ status: 'written', version } | { status: 'refused', level, lost, textRemovedRatio, excerpt, hint } | { status: 'conflict', currentVersion }`
  - `list_flagged_edits({ spaceId?, limit? })` returns incidents the user can view
  - `restore_page({ incidentId })` returns the result of `restoreIfLatest` as the user
  - Confirmed destructive writes record an incident with `agentReason` and status `open`; the trigger later sees the same version and does not duplicate it (same id).

- [ ] **Step 1: Write the failing tests:** an ignore-level change writes; a wipe without confirmation is refused with lost counts and a `hint` naming `confirm_destructive` and `reason`; `confirm_destructive: true` with an empty reason is still refused; with a reason it writes and records `agentReason`; `baseVersion` older than current returns `conflict` and writes nothing; `list_flagged_edits` omits pages the user cannot view.
- [ ] **Step 2: Run** `npx vitest run test/actions.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**; tool `description`s tell the agent to read with `get_page` and pass `baseVersion`, and that destructive changes need a stated reason.
- [ ] **Step 4: Run** the tests; then from Claude Code on the demo site: a normal edit writes, a wipe is refused, a confirmed wipe writes and appears in the review list. Expected: PASS and the three calls behave as described.
- [ ] **Step 5: Commit** `feat: safe edit tools for AI agents`.

### Task 7: Judge install, demo content and submission docs

**Files:**
- Create: `docs/install-guide.md`, `scripts/seed-demo.ts`, `README.md`, `docs/devpost.md`, `docs/video-script.md`

**Interfaces:**
- Consumes: everything above; Task 1's recorded admin and client steps for MCP.

- [ ] **Step 1: Seed script.** `scripts/seed-demo.ts` creates a space "Edit Guard demo" with four realistic pages (runbook, API reference with a table and code macro, onboarding with images, release notes), using the owner's own credentials from environment variables he sets; it never prints them. The owner runs it (agents never handle his API token). Expected: four pages exist.
- [ ] **Step 2: Install guide** for judges: install link, the 3-minute sample scenario (edit a seeded page to wipe it, watch it restore, flag a half deletion, restore from the review list), the optional MCP section with every step from Task 1, and known limits (published pages and live docs per Task 1, no Jira).
- [ ] **Step 3: Clean-site check.** On a second fresh demo site, follow only the guide. Expected: every step works as written; fix the guide where it does not.
- [ ] **Step 4: README, Devpost text and video script** (under 5 minutes: the problem with the community-thread example, the wipe and auto-restore, the review list, the agent refused then confirming, how it works, "Runs on Atlassian"). Category: Apps for Software Teams; bonus: Best app with Atlassian MCP (or Best Rovo agents if Task 1 switched).
- [ ] **Step 5: Commit** `docs: install guide, demo seed and submission text`.

### Task 8 (optional, cut first): Explain what an edit removed

**Files:**
- Create: `src/score/explain.ts`, `test/explain.test.ts`
- Modify: `manifest.yml` (`llm` module, Claude Haiku), `src/ui/byline.tsx`

**Interfaces:**
- Produces: `explainEdit(report: DamageReport, beforeExcerpt: string): Promise<string>` returning one plain sentence; on any LLM error it returns the counts-only sentence the UI already shows.

- [ ] **Step 1: Write the failing tests** with `@forge/llm` mocked: a normal response is trimmed to one sentence; an error returns the fallback sentence.
- [ ] **Step 2: Run** `npx vitest run test/explain.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**; call it only when a user opens the panel, cache the sentence on the incident.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: one-sentence explanation of removed content`.
