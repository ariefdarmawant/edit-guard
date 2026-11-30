# Edit Guard

Edit Guard is an Atlassian Forge app for Confluence Cloud: guardrails for the agents and people who edit your pages. It flags page edits that remove a lot of a page, puts the previous version back automatically when an edit empties a page and tells the editor in a page comment, and gives AI agents MCP tools that change one part of a page at a time and refuse destructive writes unless the agent confirms them with a recorded reason. It judges the damage an edit does, not who made it.

It is an entry to Atlassian Codegeist 2026, category Apps for Software Teams, bonus Best app with Atlassian MCP.

## Why

AI agents now write to Confluence: through Rovo, through Atlassian's MCP server from clients such as Claude Code, and through third-party apps. When one of them gets a write wrong, a page can lose its body and nobody notices until a reader does. One reported case, in Atlassian Community, is a title-only update through the MCP connector: "Every page that was renamed had its entire body silently deleted." ([thread](https://community.atlassian.com/forums/Atlassian-Remote-MCP-Server/Critical-Defect-Update-API-Rovo-MCP-Connector-Silently-Destroys/td-p/3242194)). The thread asks for a pre-flight check and an automatic snapshot. Page history is the only native recovery.

Checked live: Claude Code, connected to Atlassian's own MCP server, replaced the body of a test page with an empty paragraph through `updateConfluenceContent`. Edit Guard put the page back 4.8 seconds later and added a page comment that mentions the user.

## What it does

- **Checks page edits it can see**, whoever or whatever made them. Confluence offers no marker for agent writes, so Edit Guard judges the damage, not the author.
- **Flags damaging edits** on the page (a byline item, "Edit Guard: 1 risky edit"), in a review list for the space and in one list for all spaces (Apps, Your apps, Edit Guard in the left sidebar), with what was lost (counts, the titles of removed sections and a short excerpt) and one-click Restore, Compare versions and Dismiss. Each list shows only pages the viewer can open.
- **Flags real losses, not tidying.** On the default Normal sensitivity an edit is flagged when it removes half of the text, two sections with a quarter of the text, every table, every image of a page that had two or more, or three headings, tables, images or macros (two links count as one). Strict flags at 30% of the text, one section with 15% of the text, or two such items. Turning a table into a list, pruning a few dead links or dropping a page's one screenshot is not flagged.
- **Restores wipes automatically.** If an edit empties the page or removes about 90% of the text, Edit Guard restores the previous version as a new version, usually within a few seconds, and offers "Keep the edit instead". Auto-restore can be switched off per space. A page replaced by a short note with a link ("Moved to ...") is flagged, never restored automatically.
- **Tells the editor.** After an auto-restore, Edit Guard adds a page comment that mentions the editor, so Confluence notifies them, for example "Edit Guard put back version 11 as version 13. Edit 12 by @Sam removed 92% of text, 2 tables, 1 heading. If that was on purpose, open Edit Guard on this page and choose Keep the edit instead." The comment gives counts only, never the removed text. That is the default; space admins can also have flagged edits commented on, or switch comments off.
- **Records who decided.** Restore, Keep and Dismiss record the account and the time, and the byline and the review list show them ("Restored by Sam, 5 min ago"). Settings record who saved them and when.
- **Gives agents tools that change one part of a page.** `get-page` returns an outline of the page's sections. `edit-section` rewrites one section, `append-to-page` adds to the end of the page or of a section, and `replace-text` replaces a phrase. The agent sends only the part it changes, never the whole page back, so it cannot wipe what it did not mean to touch. Edit Guard builds the new page itself from the current version.
- **Checks every agent write before it lands.** All four write tools (the three above and `safe-update-page`, which replaces a whole body) run the same check and refuse a destructive change, saying what would be lost. The agent can repeat the call with `confirm_destructive` and a reason. The write is then made, never auto-restored, and the reason shows in the review list.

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
  M -->|confirmed write with reason| R
```

1. The trigger (`src/guard/on-update.ts`) receives each `avi:confluence:updated:page` and `avi:confluence:snapshotted:page` event, reads the new and previous version through the Confluence REST API v2, and scores the pair.
2. The scorer (`src/score/damage.ts`) compares the storage-format bodies: share of text removed and the counts of images, tables, macros, headings and links before and after. A table counts as lost only when the number of tables drops and its words are mostly gone (see Limits), a lost link counts as half, and deleted sections are judged by headings lost together with the share of text. Levels are ignore, flag and wipe. Thresholds are named constants, tested against fixtures in `test/fixtures` and the demo pages.
3. A wipe on a space with auto-restore on is restored with the v1 version-restore endpoint. Before each of its writes (auto-restore, manual restore, Keep), Edit Guard stores a short-lived marker for the version it is about to create, with the message and the expected author. The trigger skips a version as Edit Guard's own only when the marker matches; a version that merely carries the "Restored by Edit Guard" message is scored like any other edit. A KVS claim with a 120 second TTL makes a restore happen once per incident. A restore is skipped when the damaged version is no longer the latest.
4. After an auto-restore, the app posts one page comment (v2 footer comments, as the app) that mentions the editor. The space's comment setting decides: only after auto-restores (the default), also on flags, or never. A failed comment never undoes the restore.
5. Incidents live in Forge storage (`src/store/incidents.ts`): page id, version, editor, time, counts, the titles of removed headings (at most 5) and a short excerpt of what was removed (up to 200 characters), an agent's reason when there is one, and who resolved it and when. Records expire 90 days after the edit. The excerpt and the section titles are cleared when someone restores, keeps or dismisses the edit.
6. The page byline, the space page and the all-spaces page (`src/ui`, UI Kit) read those records and act as the signed-in user. Every list row and every action checks, as that user, that they can view the page. Space admins can add four demo pages to a space from the space page.
7. The seven MCP tools (`src/mcp/actions.ts`, module `rovo:mcp`) run as the calling user. `get-page` returns the body and an outline: each section's index, level and title. A section is a heading on the top level of the page or directly in a layout cell, and runs to the next heading of the same or a higher level there. A top-level section also ends where a layout with headings in its cells starts, since a layout cannot be split. Headings inside tables and macros belong to the section around them. `edit-section`, `append-to-page` and `replace-text` take only the part that changes and build the full new body on the server (`src/storage/edit.ts`) from the version the agent read. They refuse storage that is not well-formed, so a stray tag cannot swallow the rest of the page. They share one write path with `safe-update-page`: the version check, the damage score of the whole page, the refusal unless confirmed with a reason, and the recorded reason. `replace-text` changes page text only, never tags, attributes, macro parameters, ADF node settings (`ac:adf-attribute`) or code block bodies. Write results carry the new version and one line (with what the change removed, in counts, when it removed anything), never the page body. `list-flagged-edits` never returns excerpts or section titles.

## Runs on Atlassian

The manifest declares no external egress and no remote. Page bodies are read from Confluence and compared inside the Forge function; nothing is sent to a server outside Atlassian, and Confluence keeps the versions. Edit Guard keeps the incident record above in Forge storage: a short excerpt and the section titles of what an edit removed, for up to 90 days, cleared once someone resolves the edit. Scopes: `read:confluence-content.summary`, `write:confluence-content`, `read:page:confluence`, `write:page:confluence`, `write:comment:confluence`, `read:space:confluence`, `storage:app`.

## Install and try it

See [docs/install-guide.md](docs/install-guide.md): install link, a 3-minute scenario on demo pages you add from the app's space page, and the optional MCP setup for Claude Code.

Install link: `<INSTALL_LINK>`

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

Demo content: a space admin can click "Add demo pages to this space" on the Edit Guard space page, which creates the four pages of `scripts/demo-pages.json` (bundled into the app) as that admin and skips titles that exist. For maintainers, `node scripts/seed-demo.ts` creates the space "Edit Guard demo" with the same pages (credentials from `ATLASSIAN_SITE`, `ATLASSIAN_EMAIL` and `ATLASSIAN_API_TOKEN`, never printed, safe to run twice).

What was checked on a live site, with timings and raw responses, is recorded in [docs/spikes.md](docs/spikes.md).

## Limits

- Pages restricted so that Edit Guard cannot see them are not protected: no event arrives and the app cannot read them. Adding a restriction that leaves Edit Guard out ends the protection without a warning.
- Deleting, trashing or moving a page is not seen. Edit Guard watches page updates only.
- A wipe padded with filler passes the scorer: empty headings, an empty table or a few lines of junk text can keep an edit under the thresholds.
- A same-size rewrite passes: replacing text with the same amount of different text removes nothing the scorer counts. On Normal, deleting one section passes unless it holds half of the text.
- Moving content counts as removing it. Moving half a page to a child page is flagged, because Edit Guard sees one page at a time.
- How tables are judged: a table counts as removed only when the page has fewer tables after the edit, and then only a missing table whose words are mostly (at least half) not found anywhere on the page, or that had no words at all (only symbols, images or macros). Editing the cells of a table that stays never counts as removing it; text it loses still counts toward the share of text removed. Replacing one table with another in the same edit keeps the count the same, so it is judged by the text alone.
- Auto-restore also puts back content someone removed on purpose. To remove sensitive text for good, choose Keep the edit instead, then delete the older versions that still hold the text from page history (Confluence does not let you delete the current version). Edit Guard's own excerpt of it is cleared when you choose Keep.
- A confirmed agent write is the agent vouching for itself. Edit Guard records the reason the agent gave but does not check it.
- Edits to live docs made in the editor are seen about 10 minutes late, at autosave snapshots.
- Events in the first one to two minutes after an install were not delivered in our checks.
- The agent gate judges damage, not intent. A same-size rewrite, several small edits that each stay under the threshold, and a confirmed destructive write (which needs a reason and is recorded) all pass by design.
- The all-spaces list reads at most five batches of 100 records looking for pages the viewer can open; past that it says older edits may be missing, and each space's own list has them.
- `edit-section`, `append-to-page` and `replace-text` work only on pages whose storage is well-formed XHTML, which is what Confluence stores; on any other page they answer `unsupported` and the agent can fall back to `safe-update-page`. `replace-text` does not match text split by formatting (part of it bold, or in a link). Emptying one section with `edit-section` is judged like any other edit: on Normal it passes unless the section holds half of the text.
- The MCP tools need an org admin to enable "Expose tools to MCP-compatible apps" and Rovo active on the organization. `rovo:mcp` is a Preview module.
- An agent working through Atlassian's MCP server is caught after the write, not before it: Edit Guard cannot stop that server's calls, only check the page update they make. On 5.5.0 that update arrived as an ordinary edit by the user's account, with an empty version message, and a wipe through it was restored in 4.8 seconds. Only Edit Guard's own tools refuse a destructive change before it is written.
- Confluence pages only. No Jira.
