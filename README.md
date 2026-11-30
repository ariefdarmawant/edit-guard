# Edit Guard

Edit Guard is an Atlassian Forge app for Confluence Cloud. It flags page edits that remove most of a page, puts the previous version back automatically when an edit empties a page, and gives AI agents MCP tools that refuse destructive writes unless the agent confirms them with a recorded reason.

It is an entry to Atlassian Codegeist 2026, category Apps for Software Teams, bonus Best app with Atlassian MCP.

## Why

AI agents now write to Confluence: through Rovo, through Atlassian's MCP server from clients such as Claude Code, and through third-party apps. When one of them gets a write wrong, a page can lose its body and nobody notices until a reader does. One reported case, in Atlassian Community, is a title-only update through the MCP connector: "Every page that was renamed had its entire body silently deleted." ([thread](https://community.atlassian.com/forums/Atlassian-Remote-MCP-Server/Critical-Defect-Update-API-Rovo-MCP-Connector-Silently-Destroys/td-p/3242194)). The thread asks for a pre-flight check and an automatic snapshot. Page history is the only native recovery.

## What it does

- **Watches every page edit**, whoever or whatever made it. Confluence offers no marker for agent writes, so Edit Guard judges the damage, not the author.
- **Flags damaging edits** on the page (a byline item, "Edit Guard: 1 risky edit") and in a review list for the space, with what was lost and one-click Restore, Compare versions and Dismiss.
- **Restores wipes automatically.** If an edit empties the page or removes about 90% of the text, Edit Guard restores the previous version as a new version, usually within a few seconds, and offers "Keep the edit instead". Auto-restore can be switched off per space.
- **Gives agents safe tools.** `safe-update-page` runs the same check before it writes and refuses a destructive change, saying what would be lost. The agent can repeat the call with `confirm_destructive` and a reason. The write is then made, never auto-restored, and the reason shows in the review list.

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
  M[Agent via MCP: get-page, safe-update-page, list-flagged-edits, restore-page] --> S
  M -->|confirmed write with reason| R
```

1. The trigger (`src/guard/on-update.ts`) receives each `avi:confluence:updated:page` and `avi:confluence:snapshotted:page` event, reads the new and previous version through the Confluence REST API v2, and scores the pair.
2. The scorer (`src/score/damage.ts`) compares the storage-format bodies: share of text removed and the counts of images, tables, macros, headings and links before and after. Levels are ignore, flag and wipe. Thresholds are tested against fixtures in `test/fixtures`.
3. A wipe on a space with auto-restore on is restored with the v1 version-restore endpoint. The restore carries a version message starting "Restored by Edit Guard", which is how the trigger recognises its own writes and avoids a loop. A KVS claim with a 120 second TTL makes a restore happen once per incident. A restore is skipped when the damaged version is no longer the latest.
4. Incidents live in Forge storage (`src/store/incidents.ts`): page id, version, editor, time, counts and a short excerpt of what was removed (up to 200 characters), and an agent's reason when there is one.
5. The page byline and the space page (`src/ui`, UI Kit) read those records and act as the signed-in user.
6. The four MCP tools (`src/mcp/actions.ts`, module `rovo:mcp`) run as the calling user.

## Runs on Atlassian

The manifest declares no external egress and no remote. Page bodies are read from Confluence and compared inside the Forge function; nothing is copied to a server outside Atlassian, and Edit Guard stores no page copies, because Confluence keeps the versions. The only data Edit Guard keeps is the incident record above, in Forge storage. Scopes: `read:confluence-content.summary`, `write:confluence-content`, `read:page:confluence`, `write:page:confluence`, `read:space:confluence`, `storage:app`.

## Install and try it

See [docs/install-guide.md](docs/install-guide.md): install link, a 3-minute scenario on a seeded demo space, and the optional MCP setup for Claude Code.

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

Demo content: `node scripts/seed-demo.ts` creates the space "Edit Guard demo" from `scripts/demo-pages.json` (credentials from `ATLASSIAN_SITE`, `ATLASSIAN_EMAIL` and `ATLASSIAN_API_TOKEN`, never printed, safe to run twice).

What was checked on a live site, with timings and raw responses, is recorded in [docs/spikes.md](docs/spikes.md).

## Limits

- Pages restricted so that Edit Guard cannot see them are not protected: no event arrives and the app cannot read them.
- Edits to live docs made in the editor are seen about 10 minutes late, at autosave snapshots.
- Events in the first one to two minutes after an install were not delivered in our checks.
- The agent gate judges damage, not intent. A same-size rewrite, several small edits that each stay under the threshold, and a confirmed destructive write (which needs a reason and is recorded) all pass by design.
- The MCP tools need an org admin to enable "Expose tools to MCP-compatible apps" and Rovo active on the organization. `rovo:mcp` is a Preview module.
- Edits made through Atlassian's MCP server were not tested live. Edit Guard's own MCP tools were called from Claude Code on a development site. An edit through any client, Atlassian's MCP server included, should reach Confluence as an ordinary page update, which the trigger checks; that is inferred from the event payloads, not yet shown.
- Confluence pages only. No Jira.
