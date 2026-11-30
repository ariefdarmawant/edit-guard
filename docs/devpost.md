# Devpost entry text: Edit Guard

Paste each section into the matching field. Placeholders in angle brackets are filled by the maintainer.

## Project name

Edit Guard

## Tagline (under 60 characters)

Catches and undoes damaging Confluence edits

## Category

Apps for Software Teams

## Bonus prize

Best app with Atlassian MCP

## Elevator pitch

AI agents now write to Confluence, and one bad write can leave a page empty with nobody the wiser. Edit Guard puts guardrails around the agents and people who edit pages: it checks each page update it can see, flags the ones that remove a lot of a page, puts the previous version back automatically when a page is emptied and tells the editor in a page comment, and gives agents MCP tools that change one section, one phrase or the end of a page without sending the whole page back, and refuse destructive writes unless the agent confirms with a reason. It judges the damage, not who made it.

## Inspiration

A report in Atlassian Community describes a title-only update through the MCP connector that silently deleted the body of every page it touched. The poster asked for a pre-flight check and an automatic snapshot. Page history is the only recovery Confluence offers, and it only helps if someone notices. In our research on 30 November 2026 (web searches, including Marketplace results) we found nothing native and no app that restores a page after a damaging edit. MCP gateways exist, but they filter calls outside Atlassian. We did not install or test other apps, so this is what a search showed, not a survey.

## What it does

- Scores every page update against the previous version, whatever made it. Edits in the editor and writes through the REST API were checked live. Edit Guard's own MCP tools were called from Claude Code. So was Atlassian's own MCP server: Claude Code replaced a test page's body with an empty paragraph through `updateConfluenceContent`, and Edit Guard put the page back 4.8 seconds later and mentioned the user in a page comment.
- Flags damaging edits with a byline item on the page ("Edit Guard: 1 risky edit"), a review list for the space and one list for all spaces. Each shows what was lost, with the titles of removed sections and a short excerpt, and offers Restore, Compare versions and Dismiss. The lists show only pages the viewer can open.
- Flags real losses, not tidying. On Normal: half of the text, two sections with a quarter of the text, every table, every image of a page that had two or more, or three headings, tables, images or macros, with two links counting as one. Strict is tighter (30% of the text, one section with 15%, or two items). A table turned into a list, a few dead links pruned or a page's one screenshot dropped is not flagged.
- Restores a wiped page automatically, within seconds, as a new version, and offers "Keep the edit instead" if the empty page was intended. Nothing is overwritten. Messages name both versions ("Put back version 11 as version 13") so they match the page history. A page replaced by a short "Moved to" note with a link is flagged, never restored automatically.
- Tells the editor: after an auto-restore it adds one page comment that mentions the editor, so Confluence notifies them. The comment gives counts only, never the removed text. Space admins can also have flags commented on, or switch comments off.
- Records who restored, kept or dismissed an edit and when, and who changed the settings, and shows it in the byline and the review list.
- Lets a space admin add four demo pages to a space with one button, created as that admin.
- Exposes seven MCP tools that make agents better editors, not only gated ones. `get-page` returns an outline of the page's sections. `edit-section` rewrites one section, `append-to-page` adds to the end of the page or of a section, and `replace-text` replaces a phrase in the page text, never inside tags, macro parameters or code blocks. The agent sends only what changes, and Edit Guard builds the new page from the version it read, so a whole-body rewrite, the thing that wipes pages, is never needed. `safe-update-page` replaces a whole body when a change really is that big, and `list-flagged-edits` and `restore-page` let an agent see and undo flagged edits.
- Every write tool checks the whole page before writing and refuses a destructive change, saying what would be lost. The agent can confirm with `confirm_destructive` and a reason; the write then goes through and the reason appears in the review list.
- Per-space settings for auto-restore, page comments (after auto-restores only, also on flags, or never) and sensitivity (Normal or Strict).

## How we built it

Forge, TypeScript and UI Kit. A product trigger on `avi:confluence:updated:page` and `avi:confluence:snapshotted:page` reads the new and previous version through the Confluence REST API v2 and passes the two storage-format bodies to a scorer. The scorer compares the share of text removed and the counts of images, tables, macros, headings and links, and returns ignore, flag or wipe. A table counts as lost only when the page has fewer tables and the missing table's words are mostly gone from the new version (or it had none), matched after the rest of the page's text, so a table rewritten as a list keeps its words, a table whose cells are edited is never lost, and a deleted one is. A wipe is restored with the version-restore endpoint, and a footer comment posted as the app mentions the editor. Incident records live in Forge storage and expire after 90 days. The byline item, the space page and the all-spaces page are UI Kit modules that act as the signed-in user; every row and every action checks, as that user, that they can view the page. The MCP tools are Forge actions exposed through a `rovo:mcp` module and run as the person who signs in, so an agent never gets more access than that person has.

The edit tools parse the page's storage format with the same lexer the scorer uses, find sections by heading (top level and layout cells only; headings inside tables and macros stay part of their section), splice in the agent's part, and refuse anything that is not well-formed, so a stray tag cannot swallow the rest of the page. All four write tools share one write path: version check, damage score of the whole page, refusal or confirmed write with its reason. The same scorer runs in the trigger and in that write path, so what the app flags after the fact is what the tools refuse beforehand. The scorer is covered by fixture tests that include the failure from the community report (a body replaced by an empty paragraph), and the platform behavior behind the design was checked on a live Confluence site where we could. The repository records what was checked and what was not.

Edit Guard runs on Atlassian: no external egress, no remote. Confluence keeps the versions. The app keeps an incident record per flagged edit, with a short excerpt and the section titles of what was removed, for up to 90 days, cleared once someone resolves the edit.

## Challenges we ran into

- **There is no marker for agent writes.** In our checks, the page-update event for an API write had the same fields as a person's publish in the editor; only the account differed. An agent writing as a user should therefore look like that user, and the write through Atlassian's MCP server did: a version by the user's account with an empty version message. We designed around that: Edit Guard judges the damage, not the author, and the docs say so.
- **The app's own restores come back as events.** The self-generated flag was false even for the app's own writes, so it could not be used to prevent a loop. A version message alone is not enough either, since anyone can type it. Before each of its writes Edit Guard stores a short-lived marker for the version it is about to create, with the message and the expected author, and skips a version only when the marker matches. A wipe published with a copied "Restored by Edit Guard" message was scored and restored in a live check.
- **Restores race with later edits.** A restore only happens while the damaged version is still the latest, and a claim in storage makes sure two deliveries of the same event restore once. If someone edited in between, the flag stays and the panel offers Compare instead.
- **Live docs arrive late.** An editor edit to a live doc produces an autosave version about 30 seconds later, and the event for it reached the app about 10 minutes after that. We subscribe to the snapshot event and say plainly that live-doc damage from the editor is caught late.
- **Restricted pages are invisible to the app.** If a page is restricted and the app is not on the list, there is no event and no read. We documented the limit and the fix (add Edit Guard to the restrictions) instead of pretending to cover it.
- **A gate alone does not make a better tool.** If the only write tool takes a whole page body, every agent edit is a whole-page rewrite, and that is how pages get wiped. So the edit tools take one section, one phrase or one addition, and Edit Guard builds the page. That meant editing real storage safely: layouts, expand and panel macros, tables with headings in them, code blocks whose text must never be touched.
- **An agent can confirm its own destructive write.** We chose not to block an agent that states a reason. That is the agent vouching for itself: the write is recorded with the reason, shown as "The agent gave this reason (not checked)", never auto-restored, and listed in the review list for a person.
- **Auto-restore cannot tell a mistake from a deliberate removal.** If someone deletes sensitive text on purpose, Edit Guard puts it back. The fix is Keep the edit instead, then deleting the older versions from page history; the docs say so.
- **Noisy flags become noisy comments.** Once each flag posted a comment that mentions the editor, a false alarm stopped being a quiet row in a list and became a notification to a colleague. We cut the noise in two places: the scorer no longer counts a table whose words survive, a few dead links or a page's one image, and it now looks for whole sections deleted instead; and comments default to automatic restores only, with comments on flags an opt-in per space.
- **Some damage is out of reach.** Deleting, trashing or moving a page is not a page update, so Edit Guard does not see it. A wipe padded with empty headings, an empty table or filler text can stay under the thresholds.

## Accomplishments that we are proud of

- In recorded checks on a live site, a wiped page was restored 2.4 to 4.8 seconds after the damaging write, and the restored body was byte-identical to the version it came from.
- The failure the community report describes, a page body emptied through Atlassian's MCP server, checked live: Claude Code, connected to Atlassian's MCP server, emptied the runbook page; Edit Guard restored it in 4.8 seconds and told the user in a page comment.
- An agent using Edit Guard's own tools changed one section of the runbook and left every byte outside that section as it was.
- The restore never triggers the guard again, tested live with a restore to an empty version.
- An agent calling Edit Guard from Claude Code was refused on a wipe with a plain explanation (on our test page: 100% of text, 1 table, 1 heading), and its confirmed write with a reason showed in the review list.
- The install needs no setup for the safety net, and the demo pages are one button on the space page. The MCP part is optional and documented step by step.

## What we learned

- Confluence page-update events carry the page id, the version and the editor, but not the body or the version message, so every decision needs a second read. Version history means the app never needs a copy of a page, only a short excerpt of what an edit removed.
- A publish with no change still creates a version and an event, so the scorer has to treat "same content" as a normal case.
- Tool names reach MCP clients with the environment as a suffix on a development install, which is easy to miss when writing instructions.
- "Judge the damage, not the author" is a weaker claim than "detect AI edits", and it is the one we can keep.

## What's next

- Jira: issue descriptions and comments, with the same scorer idea.
- A human approval step for confirmed agent writes, for teams that want one.
- Warnings for restricted pages that Edit Guard cannot see.
- Tuning the thresholds with real usage data from more sites.

## Built with

Atlassian Forge, Forge UI Kit, Forge storage (KVS), Forge product triggers, `rovo:mcp` (Atlassian MCP), Confluence Cloud REST API v1 and v2, TypeScript, Node.js 24, React, Vitest, Claude Code (as the MCP client in the demo).

## Try it

- Install link: `<INSTALL_LINK>`
- Instructions and 3-minute scenario: `docs/install-guide.md` in the repository `<REPO_URL>`
- Video: `<YOUTUBE_URL>`

## Testing instructions (for the field that asks for them)

Install Edit Guard on a Confluence Cloud site and wait two minutes. In a space you administer, open Space apps, Edit Guard and click "Add demo pages to this space". Open "Payments incident runbook", empty it and publish, then reload: the page is back, its byline says it was restored automatically, and a page comment mentions you as the editor. Delete the runbook from "Mitigation" down instead: the byline reads "Edit Guard: 1 risky edit", and Space apps, Edit Guard lists the edit with a Restore button. Apps, Your apps, Edit Guard in the left sidebar lists the edits of every space you can view. Full steps, including the optional MCP part, are in the install guide.
