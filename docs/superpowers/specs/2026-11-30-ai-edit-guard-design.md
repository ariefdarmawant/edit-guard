# AI-Edit Guard: design

Status: approved by the owner, 2026-11-30.
Evidence: `docs/research/` (rules-and-winners.md, pain-points.md, forge-capabilities.md, ideas.md).

## 1. Intent and why

AI agents now write to Confluence: Rovo, Atlassian's own MCP server driven from Claude Code or Cursor, and third-party apps. When one of them makes a bad write, a page can lose most or all of its body, and nobody notices until a reader does. A reported Atlassian MCP update silently emptied page bodies (Atlassian Community thread linked in `pain-points.md`). We found no app that guards against this.

AI-Edit Guard is a Forge app for Confluence Cloud that notices damaging edits from any source, flags them on the page and in a per-space review list, restores the previous version in one click, and restores unambiguous wipes automatically. On top, it gives AI agents a safe way to edit: MCP tools that check a change before writing it and refuse destructive writes unless explicitly confirmed.

Why we are building it: an entry to Atlassian Codegeist 2026 (Devpost), aimed at the "Best app with Atlassian MCP" bonus ($1,500, 6 winners) and a place in a main category ($15k / $8k / $5k). The owner is a solo developer. Judging weights technical implementation, design, potential impact, originality and presentation equally (20% each), and an install judges cannot open fails regardless of the video.

## 2. Goals

1. Detect damaging edits to Confluence pages, whoever or whatever made them, within seconds of the edit.
2. Show each flagged edit where people will see it: on the page itself and in a review list for the space.
3. Restore the previous good version in one click, from the page or the review list.
4. Restore automatically when the damage is unambiguous (the body is emptied, or nearly all of it is removed), when the space has auto-restore switched on (default on).
5. Give AI agents MCP tools that read a page and update it safely: the update is checked first and a destructive change is refused with a plain explanation unless the caller confirms it with a reason.
6. Be installable and demonstrable by a judge on a fresh demo site, with clear instructions and a sample scenario.

## 3. Non-goals

- Jira (issue descriptions, comments). Confluence pages only. Blog posts, whiteboards, databases and comments are out.
- Telling AI edits from human edits. Atlassian's MCP server and Rovo write as the signed-in user, so the version history shows that person. The app judges the damage, not the author. (To be confirmed in spike S1; if the history does mark agent writes, show it as a label, nothing more.)
- Judging whether an edit is wrong in meaning. Only structural loss counts (text, images, tables, macros, headings, links removed).
- Storing page content outside Atlassian, or any external service. The app keeps the "Runs on Atlassian" badge.
- A Marketplace listing (review takes 10-15 business days; listing also disables the install link judges use).
- A Rovo agent. One bonus per entry; MCP is the target. The same backend functions can be exposed as Rovo actions only if the MCP spike fails (see section 8).

## 4. Anti-goals (would make it a failure even if it works)

- Silently undoing a deletion someone meant to make. Auto-restore only on unambiguous wipes, always announced on the page with a one-click "undo the restore".
- A flood of false flags on ordinary editing (people rewrite sections all the time).
- A restore that triggers the guard again, in a loop.
- A judge install that needs undocumented admin steps or shows nothing.

## 5. Constraints

- Atlassian Forge, TypeScript, UI Kit. Develop and demo on a `forge site provision` demo site (includes Rovo; 90 days).
- `rovo:mcp` is Preview: a site admin enables external exposure per site; Claude Code is the documented client. From 5 Jan 2027 apps with this module need `app.rovo` metadata (after the deadline, but add it anyway).
- Forge function limits apply (actions 55 s, 5 MB); triggers run asynchronously.
- Deadline: Devpost submission 22 Dec 2026, 12:00 PT (23 Dec 03:00 WIB). Deliverables: install link with instructions and sample scenario, public YouTube video under 5 minutes, description, category and one bonus named in the form.
- Original work, written during the entry window. No Claude or AI attribution in the repo or commits. Tests first (Vitest). The owner deploys; nothing is pushed or published without his yes.
- No paid services. If an LLM is used at all, it is the Forge LLM API and is optional (section 7, "explain").

## 6. Approaches considered

1. Safety net only: watch every page update, compare versions, flag, restore. Catches every source and uses only stable modules, but it cures rather than prevents and only lines up with the crowded Rovo bonus.
2. Gatekeeper only: MCP tools that check before writing. Prevents damage and fits the MCP bonus, but only protects writes that go through our tools, and rests on a Preview module that needs admin enabling.
3. Chosen (owner, 2026-11-30): the safety net is the core and carries the demo; a thin gatekeeper on top targets the MCP bonus. If the MCP spike fails, the gatekeeper is dropped and the same functions become Rovo actions, so the app still ships.

## 7. The design

Detection
- A Forge trigger on Confluence page updates. For each update, fetch the new version and the previous version (Confluence keeps versions natively, so the app stores no page copies) and compute a damage score from the storage-format bodies: share of text removed, and counts of images, tables, macros, headings and links before and after.
- Three levels: ignore (ordinary edit), flag (significant loss, for example more than half the text or any loss of several structural elements at once), wipe (body empty or near-empty after the edit, or almost all text removed). Exact thresholds are tuned by the builder against a fixture set of real-looking edits (section 9).
- Edits made by the app's own restore are recognised and never flagged (loop guard).

Response
- Flag: a page byline item ("Edit Guard: 1 risky edit") opening a panel with what was lost (counts and a short before/after excerpt) and a Restore button; the edit is added to the space review list.
- Wipe with auto-restore on: restore the previous version immediately, then show the byline item as "Restored automatically after a wipe" with "Keep the edit instead".
- Review list: a space page listing open and handled edits (page, editor, time, what was lost, action taken) with Restore and Dismiss. Per-space settings: auto-restore on/off and sensitivity (normal/strict).
- Restore always creates a new page version (nothing is overwritten), so every restore is itself undoable from history.

Gatekeeper (MCP tools, `rovo:mcp`)
- `get_page`: returns a page's body and version.
- `safe_update_page`: takes the page, the new body and the version the caller read; runs the same damage check against the current version; writes only if the level is "ignore", otherwise refuses with what would be lost, unless the call includes `confirm_destructive: true` and a `reason`, which is recorded in the review list.
- `list_flagged_edits` and `restore_page`: let an agent see and fix damage.
- Demo: Claude Code wipes a page through Atlassian's own MCP server; the guard restores it within seconds. Then the same agent, pointed at Edit Guard's tools, makes the same change and is refused with a clear explanation.

Optional, cut first if time is short: "explain" uses the Forge LLM API (Haiku) to write a one-sentence summary of what an edit removed. The counts-and-excerpt view works without it.

## 8. Risks and the first spikes (days 1-2)

- S1 Event and versions: does the page-update event carry enough (page id, version) to fetch the previous and current bodies; does the history show anything that marks agent writes.
- S2 Restore: can the app restore a previous version (as the app, or as the user who clicks Restore) on a page the app did not create; what permissions are needed.
- S3 Loop guard: can the app reliably recognise its own restore edits (author is the app, or a version message it sets).
- S4 MCP: a hello-world `rovo:mcp` tool reachable from Claude Code on the demo site, and the exact admin step a judge must do. If S4 fails or the admin step is unreasonable for judges, switch to Rovo actions (section 6) and target the Rovo bonus.

## 9. Testing

- Unit tests (Vitest) for the damage scorer over a fixture set: ordinary edits (typo fix, section rewrite, reordering, adding content) must score "ignore"; deletions of most content, table or image removals, emptied bodies must score "flag" or "wipe". The fixtures include the failure from the community thread (body replaced by an empty paragraph).
- Integration on the demo site: a scripted wipe via the REST API restores automatically; a flagged edit restores from the button; the restore never re-triggers; the MCP refusal path.

## 10. Calls made after the builder check (controller's, for the owner to check)

1. Main category: Apps for Software Teams. The pain and the MCP audience are developers driving AI agents (Claude Code, Cursor) against Confluence.
2. Judges and MCP: judges must be able to install and exercise the safety net on their own site with no MCP setup. The MCP tools are shown in the video with Claude Code and documented step by step (admin enables exposure, connect Claude Code, accept OAuth) as an optional part of the install guide. Fallback bar: if a `rovo:mcp` tool cannot be called from Claude Code on the demo site by the end of day 2, switch the gatekeeper to Rovo actions behind a small Rovo agent and target the Rovo bonus. In that case the non-goal "no Rovo agent" no longer applies.
3. If the app cannot write a restore as itself (S2), auto-restore is dropped and the core becomes "flag, then one click to restore" (written as the clicking user). The project continues; the demo shows the one-click restore. The loop guard then relies on a version message the app sets on every restore, not on the author.
4. Restore only when the damaged version is still the latest; if someone edited after the damage, the flag stays open and the panel offers to compare instead of restoring.
5. Cut order if time runs short: "explain" first, then the strict/normal presets, then per-space settings (one site-wide setting instead), then the review list shrinks to a plain list without filters. The MCP tools are kept, since the bonus is half the reason for the entry.
6. Live docs: S1 also checks whether Confluence live docs create versions and fire page-update events. If not, the app covers published pages only and the install guide says so.
7. Excerpts in the panel and review list are shown only to people who can view the page.
8. Owner's decision (2026-11-30): a destructive `safe_update_page` call goes through when the agent itself confirms with `confirm_destructive: true` and a reason; the write, the reason and what was lost are recorded in the review list, and the safety net still flags the result like any other damaging edit. A human-approval queue for agent writes is out of scope.

## 11. Left to the builder

Exact thresholds and the sensitivity presets; UI layout and copy (plain, no em dashes); naming of modules and the final product name; whether the review list is a space page or space settings page; storage choice for the review list (Forge KVS or custom entities); the demo-site seed content.
