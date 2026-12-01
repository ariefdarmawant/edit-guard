<img src="docs/brand/edit-guard-logo.svg" alt="Edit Guard logo" width="88">

# Edit Guard

Edit Guard is an Atlassian Forge app for Confluence Cloud: guardrails for the agents and people who edit your pages. It flags page edits that remove a lot of a page, can put the previous version back automatically when an edit wipes a page and tells the editor in a page comment, and gives AI agents MCP tools that change one part of a page at a time and refuse destructive writes. When an agent confirms a destructive change with a reason, nothing is written: Edit Guard keeps it as a proposal until a person approves or declines it. The agent proposes, a person decides. Edit Guard judges the damage an edit does, not who made it.

A new install only flags. Automatic restore is off until an admin turns it on: for the whole site, for one space, or with the space page's demo button.

It is an entry to Atlassian Codegeist 2026, category Apps for Software Teams, bonus Best app with Atlassian MCP.

## Why

AI agents now write to Confluence: through Rovo, through Atlassian's MCP server from clients such as Claude Code, and through third-party apps. When one of them gets a write wrong, a page can lose its body and nobody notices until a reader does. One reported case, in Atlassian Community, is a title-only update through the MCP connector: "Every page that was renamed had its entire body silently deleted." ([thread](https://community.atlassian.com/forums/Atlassian-Remote-MCP-Server/Critical-Defect-Update-API-Rovo-MCP-Connector-Silently-Destroys/td-p/3242194)). The thread asks for a pre-flight check and an automatic snapshot. Page history is the only native recovery.

Checked live (5.5.0, auto-restore on): Claude Code, connected to Atlassian's own MCP server, replaced the body of a test page with an empty paragraph through `updateConfluenceContent`. Edit Guard put the page back 4.8 seconds later and added a page comment that mentions the user.

## What it does

- **Checks page edits it can see**, whoever or whatever made them. Confluence offers no marker for agent writes, so Edit Guard judges the damage, not the author.
- **Flags damaging edits** on the page (a byline item, "Edit Guard: 1 risky edit"), in a review list for the space and in one list for all spaces (Apps, Your apps, Edit Guard in the left sidebar), with what was lost (counts, the titles of removed sections and a short excerpt) and one-click Restore, Compare versions and Dismiss. Each list shows only pages the viewer can open.
- **Flags real losses, not tidying.** On the default Normal sensitivity an edit is flagged when it removes half of the text, one section with 35% of the text, two sections with a quarter of the text, every table, every image of a page that had two or more, a code block with content, or three headings, tables, images or macros (two links count as one). Strict flags at 30% of the text, one section with 15% of the text, or two such items. Turning a table into a list, turning headings into bold text or renaming them, pruning a few dead links or dropping a page's one screenshot is not flagged.
- **Restores wipes automatically, once an admin turns it on.** With automatic restore on, an edit that wipes a page (see "What counts as a wipe") is put back as a new version, usually within a few seconds, and anyone who can edit the page can choose "Keep the edit instead". With it off, the default, a wipe is flagged like any other damaging edit, and the editor always gets a page comment that says so (below).
- **Tells the editor.** After an automatic restore, Edit Guard adds a page comment that mentions the editor, so Confluence notifies them, for example "Edit Guard put back version 11 as version 13. Edit 12 by @Sam removed 92% of text, 2 tables, 1 heading. If that was on purpose, open Edit Guard on this page and choose Keep the edit instead." The comment gives counts only, never the removed text. A wipe Edit Guard leaves in place because automatic restore is off in the space is always commented on too, unless comments are off: "Edit 12 by @Sam emptied this page or removed most of it (92% of text, 2 tables, 1 heading). Edit Guard did not put it back because automatic restore is off in this space. To put the page back, open Edit Guard on this page and choose Restore." Admins can also have flagged edits commented on, or switch comments off. When someone later restores, keeps or dismisses the edit, Edit Guard adds one line to its comment, for example "Update: edit 12 was kept by @Sam."
- **Records who decided.** Restore, Keep and Dismiss record the account and the time, and the byline and the review list show them ("Restored by Sam, 5 min ago"). Settings record who saved them and when, and both settings pages show it.
- **Gives agents tools that change one part of a page.** `get-page` returns an outline of the page's sections. `edit-section` rewrites one section, `append-to-page` adds to the end of the page or of a section, and `replace-text` replaces a phrase. The agent sends only the part it changes, never the whole page back, so it cannot wipe what it did not mean to touch. Edit Guard builds the new page itself from the current version.
- **Checks every agent write before it lands.** All four write tools (the three above and `safe-update-page`, which replaces a whole body) run the same check and refuse a destructive change, saying what would be lost. `edit-section` also refuses a change that drops macros of the section the agent may not have looked at, naming them ("This section holds 1 expand and 1 code block that your new content does not keep").
- **The agent proposes, a person decides.** An agent can repeat a refused call with `confirm_destructive` and a reason. Nothing is written: Edit Guard stores the change as a proposal and the tool answers `proposed`. The page's byline, the space page and the all-spaces page show it as "An AI agent proposes a change": who ran the agent and when, the reason marked "not checked", what it would remove (counts, section titles, an excerpt), the sections it would leave, and "What the page would say": the proposed page's text, up to 1,500 characters, with how many more are not shown. Anyone who can edit the page can **Approve**, which writes the stored change as them, only while the page is still at the version the agent read, or **Decline**, which writes nothing. A page comment mentions the person who ran the agent ("Nothing has been changed") and gets one line when the proposal ends. Readers never see an empty page and watchers get one notification, the comment. One proposal per page waits at a time: the same change sent again (same user, version and body, for example a retry after a lost reply) gets the same proposal back, while a different destructive change answers `review-pending`. Proposals expire after 7 days. This does not depend on the automatic restore setting.

## What counts as a wipe

Only a wipe is restored automatically. An edit is a wipe when the page had at least 40 characters of text, the edit removes 90% or more of it, and the page keeps at most a tenth of its images, tables with content and macros with content. Empty panels, empty tables and empty macros left behind do not count as kept, and a new image, table or panel cannot stand in for an old one. An edit that leaves nothing with content on a page that had some is a wipe too.

These are flagged instead of restored, and always commented on unless comments are off:

- **A short note.** A page replaced by 5 to 300 characters of text ("Retired, ask the payments team.") reads as a retirement or a move. The card says "The page was replaced by a short note."
- **Content from elsewhere.** A page replaced by a macro that shows content kept somewhere else (include, excerpt include, Jira, children, page tree, content by label, recently updated, page properties report, attachments, blog posts). Whether the macro points at anything real is not checked.
- **The restore cap.** After 3 automatic restores of the same page within an hour, the next wipe is flagged with the note "Edit Guard stopped restoring this page after 3 restores in an hour." and one comment, so two editors or an editor and an agent cannot fight over the page through Edit Guard.
- **Automatic restore off.** On a flag-only space (the default) every wipe is flagged, and its comment says the page was emptied or mostly removed, that Edit Guard did not put it back because automatic restore is off, and how to restore it from Edit Guard on the page. One comment per wipe.
- **The page changed again first.** With automatic restore on, a wipe that someone edits again before Edit Guard restores it (or during the restore, which Edit Guard then undoes so the newer edit stays) is not put back over the later edit. Its comment says so: "Edit 12 by @Sam emptied this page or removed most of it (92% of text). Edit Guard did not put it back because the page changed again before Edit Guard could restore it. Open Edit Guard on this page to compare the versions, and restore by hand if needed." Edit Guard offers Compare versions and Dismiss for it, not Restore.

These rules apply to edits Edit Guard sees after they are made. Its own tools treat a wipe-shaped change as a wipe either way: refused, and once confirmed, a proposal.

Text inside editor placeholders is not page content, so moving a page's text into placeholders counts as removing it.

## Settings and turning automatic restore on

Three settings: automatic restore (off by default), page comments (after automatic restores only by default, also on flags, or never) and sensitivity (Normal by default, or Strict).

- **Site default.** A Confluence admin sets it in Confluence administration under Edit Guard. Every space without settings of its own uses it. Saving checks on the server, as the user, that they are a Confluence admin.
- **One space.** A space admin sets it on the space's Edit Guard page (Space apps, Edit Guard). The page says whether the space uses the site default or its own settings, and "Use the site default" drops the space's own.
- **The demo button.** "Add demo pages and turn on automatic restore" on the space page adds four sample pages and turns automatic restore on for that space, keeping its other settings.

Spaces that saved settings before the site default existed keep them.

## How it works

```mermaid
flowchart LR
  E[Page edited by a person, Rovo or an agent] --> T[Forge trigger: updated and snapshotted page events]
  T --> S[Scorer: compare previous and new storage bodies]
  S -->|ignore| X[Nothing]
  S -->|flag| R[Incident record in Forge storage]
  S -->|wipe| A[Restore previous version as a new version]
  A --> R
  R --> B[Page byline panel]
  R --> L[Space review list and settings]
  R --> G[All-spaces review list]
  M[Agent via MCP: get-page outline, edit-section, append-to-page, replace-text, safe-update-page] --> P[Build the new body from the current version]
  P --> S
  M -->|confirmed with a reason| Q[Proposal: stored, not written]
  Q --> B
  Q -->|Approve, as the person, at the version the agent read| W[Page write marked as Edit Guard's own]
```

1. The trigger (`src/guard/on-update.ts`) receives each `avi:confluence:updated:page` and `avi:confluence:snapshotted:page` event, reads the new and previous version through the Confluence REST API v2, and scores the pair.
2. The scorer (`src/score/damage.ts`) compares the storage-format bodies: share of text removed and the counts of images, tables, macros, headings and links before and after. A table counts as lost only when the number of tables drops and its words are mostly gone (see Limits), a lost link counts as half, and deleted sections are judged by headings lost together with the share of text. A heading counts as lost when the page has fewer headings and either its title is gone or its title was kept only as text (bold, say) while the section's own text under it is mostly gone. Renaming headings, or turning them into bold text over their sections, loses none. Titles match ignoring case and leading or trailing punctuation; duplicate titles count by occurrence. Levels are ignore, flag and wipe. Thresholds are named constants, tested against fixtures in `test/fixtures` and the demo pages.
3. A wipe on a space with automatic restore on is restored with the v1 version-restore endpoint. Before each of its writes (auto-restore, manual restore, Keep, an approved proposal), Edit Guard stores a short-lived marker for the version it is about to create, with the message and the expected author. The trigger skips a version as Edit Guard's own only when the marker matches; a version that merely carries the "Restored by Edit Guard" or "Applied an AI agent's change" message is scored like any other edit. A KVS claim with a 120 second TTL makes a restore happen once per incident. A restore is skipped when the damaged version is no longer the latest.
4. After an automatic restore, the app posts one page comment (v2 footer comments, as the app) that mentions the editor. The comment setting decides: only after automatic restores (the default), also on flags, or never; short notes, content from elsewhere, capped wipes and wipes left in place (automatic restore off, or the page changed again before the restore) are commented on unless it is never, and so is every proposal. A failed comment never undoes the restore. When the incident is resolved, the app updates its own comment with one line (v2 `PUT /footer-comments/{id}`); a failed update never fails the action.
5. Incidents live in Forge storage (`src/store/incidents.ts`): page id, version, editor, time, counts, the titles of removed headings (at most 5) and a short excerpt of what was removed (up to 200 characters), and who resolved it and when. Records expire 90 days after the edit. The excerpt and the section titles are cleared when someone restores, keeps or dismisses the edit. Records made before 6.3.0 may also hold an agent's reason, from when a confirmed agent change was written and then put back.
6. Proposals live in Forge storage too (`src/store/proposals.ts`, `src/guard/proposals.ts`): the proposed body in chunks of 32,000 characters (a KVS value holds at most 240 KiB) with a SHA-256 hash checked on every read, the damage report, the agent's reason, who ran the agent and when, the titles of the sections the proposed body has (at most 10), and a preview of what the proposed page would say: its visible text, one line per block, cut to 1,500 characters, with the full length. The preview is made from the body when the proposal is stored, so the card never reads the body. The body and the page's one pending slot expire after 7 days; the record after 14, so it can show as expired. The body is deleted, and the excerpt, section titles and preview cleared, once a proposal is approved, declined or closed. Approve and Decline take the same KVS claim as Restore, so two clicks cannot both act. A proposal reads as stale once the page has a newer version than the one the agent read; approving it then writes nothing.
7. The page byline, the space page, the all-spaces page and the site default page (`src/ui`, UI Kit) read those records and act as the signed-in user. Every list row and every action checks, as that user, that they can view the page. Settings live in Forge storage per space, plus one site default (`src/store/incidents.ts`, `resolveSettings`).
8. The seven MCP tools (`src/mcp/actions.ts`, module `rovo:mcp`) run as the calling user. `get-page` returns the body and an outline: each section's index, level and title. A section is a heading on the top level of the page or directly in a layout cell, and runs to the next heading of the same or a higher level there. A top-level section also ends where a layout with headings in its cells starts, since a layout cannot be split. Headings inside tables and macros belong to the section around them. `edit-section`, `append-to-page` and `replace-text` take only the part that changes and build the full new body on the server (`src/storage/edit.ts`) from the version the agent read. They refuse storage that is not well-formed, so a stray tag cannot swallow the rest of the page. They share one write path with `safe-update-page`: the version check, the damage score of the whole page, the refusal, and a proposal instead of a write once the agent confirms with a reason (only for a user who can edit the page). `replace-text` changes page text only, never tags, attributes, macro parameters, ADF node settings (`ac:adf-attribute`) or code block bodies. Write results carry the new version and one line (with what the change removed, in counts, when it removed anything), never the page body. `list-flagged-edits` also returns proposals with their status (proposed, approved, declined, stale, expired), id, versions and the reason as untrusted text; it never returns excerpts, section titles, the preview or the proposed body.

## Runs on Atlassian

The manifest declares no external egress and no remote. Page bodies are read from Confluence and compared inside the Forge function; nothing is sent to a server outside Atlassian, and Confluence keeps the versions. Edit Guard keeps the incident record above in Forge storage: a short excerpt and the section titles of what an edit removed, for up to 90 days, cleared once someone resolves the edit. A proposal keeps the agent's proposed body for up to 7 days, deleted once it is decided, and a preview of its text (at most 1,500 characters), cleared once it is decided. Only people who can view the page see the preview. Scopes: `read:confluence-content.summary`, `write:confluence-content`, `read:page:confluence`, `write:page:confluence`, `write:comment:confluence`, `read:space:confluence`, `read:confluence-user` (to check that whoever saves the site default is a Confluence admin, and to name the approving person in an approved proposal's version message), `storage:app`.

Data residency: Edit Guard's records are in Forge's key-value store, which Atlassian documents as data residency enabled: held in the same location as your Confluence site, and moved with it.

Removed text and agents: other people's removed text is never sent to agents. `list-flagged-edits` returns no excerpts or section titles, and write results carry counts, not text. A refusal does show the agent a short excerpt of what its own change would remove, from the page it read and is changing.

## Uninstall and data

What stays in Confluence after an uninstall: the page versions Edit Guard wrote (restores, Keep, undo, approved proposals), with their "Restored by Edit Guard" and "Applied an AI agent's change" messages, and the page comments it posted. They are ordinary Confluence content, so they stay until someone deletes them [assumption: not tested on an uninstall].

What goes: Edit Guard's own records in Forge storage (incidents with their excerpts, proposals with their bodies, settings, the site default, short-lived markers and claims). Atlassian documents that on uninstall this data is soft deleted, then kept for the retention period in Atlassian's SOC 2 report, and that a new install can be relinked to it on request within 21 days. The documentation gives no number of days for the final delete. Independently of uninstalling, every incident record expires 90 days after its edit.

## Install and try it

See [docs/install-guide.md](docs/install-guide.md): install link, a 3-minute scenario on demo pages you add from the app's space page, and the optional MCP setup for Claude Code.

Install link: [Install Edit Guard on Confluence](https://developer.atlassian.com/console/install/a95af27b-5167-48a3-ad26-367b4a3f5107?signature=AYABeGX6kFMWoy7nPKlf8vctAKAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBjKCayrb74QAaxNMfJVaN7AAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDAEDHu2rcRKOkKWstwIBEIA7dP4dkMIfY10NoEEf0o117No6BCGb59DgsT6EO7rJEpMbzYatDLVw67%2BgUwDXe1WAIHztlMuJZ6voxhIAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGLnhR7uV%2FyLNXRxs9ywqcRAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMGL9qoUCkUPi4YSqPAgEQgDsZxlfxM2A2u0utNd1wBAG3Q6seaI8%2FEvLdV3NkPX%2FImrAFyePWcKZmOm33Tk7qPG6ErnIIZ8Y1HenZUgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAaanZlK0grBuKqm0wXRPvJUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyRfaL7WwX55g0TpxoCARCAOycfaTVSqHbBIYtAxdL15QoE%2F9xxBjALOSnfaQ6YWALvvqe3FZg35sJYSK9XRIL59KE9ikAhNALeIsGGAgAAAAAMAAAQAAAAAAAAAAAAAAAAAFOzzE69roeiETUM%2FP21CgP%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKPdV%2BNKnPQOllMaXdK9Trp9hEx59GQml2I6Ywrnd%2B2a7m%2FYehrynuMZuiBLSlvMmJJYbqBlPiPybyDKa7cDxWkohY%3D&product=confluence)

## Development

Needs Node 24. Use the project's Forge CLI with `npx forge`, not a globally installed `forge`.

```
npm ci
npm test                 # Vitest unit tests in test/
npm run typecheck
npx forge lint
npx forge deploy -e development
npx forge install -e development -p Confluence -s <your-site>.atlassian.net
npx forge logs -e development
```

After a deploy that changes scopes, run `npx forge install --upgrade`. Removing a scope is a major version and needs `npx forge deploy --approve MAJOR_VERSION_RULE`.

Demo content: a space admin can click "Add demo pages and turn on automatic restore" on the Edit Guard space page, which creates the four pages of `scripts/demo-pages.json` (bundled into the app) as that admin, skips titles that exist, and turns automatic restore on for that space. For maintainers, `node scripts/seed-demo.ts` creates the space "Edit Guard demo" with the same pages (credentials from `ATLASSIAN_SITE`, `ATLASSIAN_EMAIL` and `ATLASSIAN_API_TOKEN`, never printed, safe to run twice).

What was checked on a live site, with timings and raw responses, is recorded in [docs/spikes.md](docs/spikes.md).

## Limits

- A new install restores nothing. Until an admin turns automatic restore on, wipes are flagged like any other damaging edit. Each one still gets a page comment that mentions the editor and says automatic restore is off, unless page comments are set to never.
- Pages restricted so that Edit Guard cannot see them are not protected: no event arrives and the app cannot read them. Edit Guard shows no warning for such a page; adding a restriction that leaves Edit Guard out ends the protection silently.
- Deleting, trashing or moving a page is not seen. Edit Guard watches page updates only.
- Restore needs the old version. An agent or person who also deletes the page's older versions from page history leaves nothing to restore.
- A short note escapes automatic restore by design: a page replaced by 5 to 300 characters of text is flagged and commented on, not restored. Edit Guard's own tools refuse it before it is written.
- Keeping some content escapes automatic restore. Wiping a page's text while keeping its only existing diagram, image or other widget is a flag, not a wipe, and so is an image-only page replaced by one new image. Leaving more than a tenth of the text, or of the images, tables and macros with content, keeps an edit at flag too.
- Content hidden inside an unknown macro is not interpreted. Edit Guard does not know what third-party macros show: a page whose whole text is wrapped in an unknown macro's body scores as no change, and a page whose text is moved into an unknown macro's plain-text body is flagged, not restored.
- The restore cap is per page and soft: two wipes handled at the same moment at the cap can both be restored.
- A same-size rewrite passes: replacing text with the same amount of different text removes nothing the scorer counts. On Normal, deleting one section passes unless it holds 35% of the text.
- Moving content counts as removing it. Moving half a page to a child page is flagged, because Edit Guard sees one page at a time.
- How tables are judged: a table counts as removed only when the page has fewer tables after the edit, and then only a missing table whose words are mostly (at least half) not found anywhere on the page, or that had no words at all (only symbols, images or macros). Editing the cells of a table that stays never counts as removing it; text it loses still counts toward the share of text removed. Replacing one table with another in the same edit keeps the count the same, so it is judged by the text alone.
- Automatic restore also puts back content someone removed on purpose. To remove sensitive text for good, choose Keep the edit instead, then delete the older versions that still hold the text from page history (Confluence does not let you delete the current version). Edit Guard's own excerpt of it is cleared when you choose Keep.
- An agent's reason is its own claim. Edit Guard shows it as "not checked" and never acts on it; a person decides.
- Edit Guard knows its own writes by a short-lived marker that names the version, the exact message and the author. In theory the same account could publish a version with that exact message in the seconds while Keep, Restore or Approve is writing, and that version would be taken for Edit Guard's own and not scored.
- Edits to live docs made in the editor are seen about 10 minutes late, at autosave snapshots.
- Events in the first one to two minutes after an install were not delivered in our checks.
- The agent gate judges damage, not intent. A same-size rewrite and several small edits that each stay under the threshold pass. A confirmed destructive change is not written: it waits as a proposal for a person.
- A proposal applies only to the version the agent read. Any later edit to the page, a typo fix included, means it can no longer be applied: the agent has to read the page again and propose again. Approving needs the right to edit the page; the person who ran the agent can approve their own agent's proposal, since Edit Guard does not ask for a second person. A proposed body can be at most 1,000,000 characters.
- The all-spaces list reads at most five batches of 100 records looking for pages the viewer can open; past that it says older edits may be missing, and each space's own list has them.
- `edit-section`, `append-to-page` and `replace-text` work only on pages whose storage is well-formed XHTML, which is what Confluence stores; on any other page they answer `unsupported` and the agent can fall back to `safe-update-page`. `replace-text` does not match text split by formatting (part of it bold, or in a link). Emptying one section with `edit-section` is judged like any other edit: on Normal it passes unless the section holds half of the text (35% when a subsection heading goes with it) or drops a macro.
- The MCP tools need an org admin to enable "Expose tools to MCP-compatible apps" and Rovo active on the organization. `rovo:mcp` is a Preview module.
- An agent working through Atlassian's MCP server is caught after the write, not before it: Edit Guard cannot stop that server's calls, only check the page update they make. On 5.5.0 that update arrived as an ordinary edit by the user's account, with an empty version message, and a wipe through it was restored in 4.8 seconds. Only Edit Guard's own tools refuse a destructive change before it is written.
- Confluence pages only. No Jira.
