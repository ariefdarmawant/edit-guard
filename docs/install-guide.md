# Edit Guard: install guide and 3-minute scenario

Edit Guard adds guardrails for the agents and people who edit Confluence Cloud pages. It checks each page update it can see. When an edit removes a lot of a page, it flags the edit. Where automatic restore is on, an edit that wipes a page is put back within seconds, with a page comment that mentions the editor. For AI agents it adds MCP tools that change one part of a page at a time and refuse destructive writes; when an agent confirms one with a reason, a person still decides. It judges the damage an edit does, not who made it.

A new install only flags edits. Automatic restore stays off until an admin turns it on; the demo button in step 2 does that for its space.

You need a Confluence Cloud site where you can install apps (site admin). Nothing else: the scenario below works without any AI tool. The MCP part at the end is optional.

## 1. Install

1. Open the install link: [Install Edit Guard on Confluence](https://developer.atlassian.com/console/install/a95af27b-5167-48a3-ad26-367b4a3f5107?signature=AYABeGX6kFMWoy7nPKlf8vctAKAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBjKCayrb74QAaxNMfJVaN7AAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDAEDHu2rcRKOkKWstwIBEIA7dP4dkMIfY10NoEEf0o117No6BCGb59DgsT6EO7rJEpMbzYatDLVw67%2BgUwDXe1WAIHztlMuJZ6voxhIAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGLnhR7uV%2FyLNXRxs9ywqcRAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMGL9qoUCkUPi4YSqPAgEQgDsZxlfxM2A2u0utNd1wBAG3Q6seaI8%2FEvLdV3NkPX%2FImrAFyePWcKZmOm33Tk7qPG6ErnIIZ8Y1HenZUgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAaanZlK0grBuKqm0wXRPvJUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyRfaL7WwX55g0TpxoCARCAOycfaTVSqHbBIYtAxdL15QoE%2F9xxBjALOSnfaQ6YWALvvqe3FZg35sJYSK9XRIL59KE9ikAhNALeIsGGAgAAAAAMAAAQAAAAAAAAAAAAAAAAAFOzzE69roeiETUM%2FP21CgP%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKPdV%2BNKnPQOllMaXdK9Trp9hEx59GQml2I6Ywrnd%2B2a7m%2FYehrynuMZuiBLSlvMmJJYbqBlPiPybyDKa7cDxWkohY%3D&product=confluence)
2. Pick your Confluence site and accept the permissions. Edit Guard asks to read and write Confluence pages, add page comments, read spaces, read user details (only to check that whoever saves the site default is a Confluence admin), and store its own records. It makes no calls outside Atlassian.
3. **Wait two minutes before you test.** Page events written in the first one to two minutes after an install were never delivered in our checks, so an edit made straight away may not be seen.

## 2. Add the demo pages

The scenario uses four pages: "Payments incident runbook", "Orders API reference", "New engineer onboarding" and "Release notes 2.4". Edit Guard adds them for you.

1. Pick a space you administer, or create an empty one (for example "Edit Guard demo").
2. In the space sidebar, open Space apps and choose Edit Guard.
3. The settings at the bottom say "This space uses the site default", with "Restore wiped pages automatically" off.
4. Under "Demo pages", click "Add demo pages and turn on automatic restore". The button is shown to space admins only. The pages are created as you, under the space home page, and automatic restore is turned on for this space, keeping its other settings.
5. A message says which pages were added and that automatic restore is on. The settings above now show the toggle on and "This space has its own settings". A page whose title is already in the space is left as it is, so clicking twice adds nothing new.

Your own pages work as well. Any page with a few paragraphs behaves the same, except that the "delete half" step below names the runbook sections. In a space without the demo pages, turn on "Restore wiped pages automatically" in its settings first, or step a only flags the wipe.

## 3. The 3-minute scenario

### a. Empty a page and watch it come back (about 1 minute)

1. Open the page "Payments incident runbook" in the space from step 2.
2. Click Edit, select everything (Ctrl+A or Cmd+A), press Delete, then click Update.
3. Wait a few seconds and reload the page. The full text is back. In the recorded checks the restore landed 2.4 to 5.5 seconds after the wipe.
4. Look at the page byline (next to the author and date). Its title reads "Restored automatically" for 24 hours after an automatic restore. Open it: a green box names the edit, who made it, what was lost and the versions, for example "Edit Guard put back version 1 as version 3".
5. Scroll to the page comments. Edit Guard added one that mentions you as the editor: "Edit Guard put back version 1 as version 3. Edit 2 by @you removed 100% of text, 6 headings. If that was on purpose, open Edit Guard on this page and choose Keep the edit instead." Confluence sends you the usual mention notification. The comment never quotes the removed text. (Version numbers depend on the page's history.)
6. Open the page history. The wipe is version N, and Edit Guard's restore is version N+1 with a message that starts "Restored by Edit Guard". Nothing was overwritten, so the wipe is still in the history.

### b. Delete half a page and see it flagged (about 1 minute)

1. On "Payments incident runbook", click Edit.
2. Delete everything from the heading "Mitigation" down to the end of the page. That is a little over half of the text.
3. Click Update and reload. This time the page is not restored automatically, because it is damage but not a wipe. The byline now reads "Edit Guard: 1 risky edit".
4. Open it. The panel says what was removed (58% of text, 3 headings), names the sections ("Removed sections: Mitigation, Customer communication, After the incident"), shows an excerpt, and offers Restore, Compare versions and Dismiss. No page comment this time: by default Edit Guard comments only after it restores a page itself (see the settings below).
5. Do not click Restore yet.

### c. Restore from the space review list (about 30 seconds)

1. In the space sidebar, open Space apps and choose Edit Guard.
2. The review list shows the edit: page, edit number, editor, time, what was lost and its status. Edits restored automatically are there too.
3. Click Restore on the flagged runbook edit. The page returns to how it was before the deletion, as a new version, and the message names both versions ("Put back version N-1 as version N+1"). The row's status now reads "Restored by <you>" with the time.

The same page has three settings, for space admins only. Above them it says whether the space uses the site default or has its own settings, and who last changed them and when. "Use the site default" drops the space's own settings.

- **Restore wiped pages automatically**, off by default (Edit Guard only flags). See "What counts as a wipe" below.
- **Page comments**: when Edit Guard adds a comment that mentions the editor. "Only after Edit Guard restores a page automatically" is the default. "Also when Edit Guard flags an edit for review" comments on flags too, for example "Edit Guard flagged edit N by @you: it removed 58% of text, 3 headings. Review it from Edit Guard on this page." "Never" turns comments off. Whatever the choice, an AI agent's change, a page replaced by a short note or by content from elsewhere, a page Edit Guard stopped restoring, and a wipe left in place (automatic restore off, or the page edited again before Edit Guard could restore it) get a comment unless it is "Never". The last reads like "Edit 12 by @Sam emptied this page or removed most of it (92% of text, 2 tables, 1 heading). Edit Guard did not put it back because automatic restore is off in this space. To put the page back, open Edit Guard on this page and choose Restore." When someone restores, keeps or dismisses the edit, Edit Guard adds one line to its comment ("Update: edit N was kept by @you."). Spaces set up before this setting existed keep comments off if they had switched them off, and otherwise get the default.
- **Sensitivity.** Normal flags an edit that removes half of the text, one section with 35% of the text, two sections with a quarter of the text, or three headings, tables, images or macros; two removed links count as one. Strict flags at 30% of the text, one section with 15% of the text, or two such items. At both levels an edit is flagged too when it removes every table, or every image of a page that had two or more. A table counts as removed only when the page has fewer tables and its words are gone, so editing a table that stays, or turning one into a list, is not flagged. A heading counts as removed when the page has fewer headings and its title, or the text under it, is gone, so renaming headings or turning them into bold text is not flagged, but deleting a section and leaving its title as bold text is. Removing a few dead links or a page's one image is not flagged either.

### d. Every space in one list (about 30 seconds)

1. In the left sidebar, open Apps, then Your apps, and choose Edit Guard (on a development install it reads "Edit Guard (Development)").
2. The list shows the edits of every space, newest first, with the space each one is in, and the same Restore, Compare, Keep the edit instead and Dismiss buttons. It lists only pages you can view; edits on other pages are left out entirely. There are no settings here.

### e. Keep the edit instead (about 30 seconds, optional)

1. Empty "Payments incident runbook" again, as in step a. Edit Guard puts it back.
2. Open the byline panel and click "Keep the edit instead". The page goes back to the empty version you made, the edit is marked as kept, and the panel's "Recent decisions" reads, for example, "Edit 5: Kept by <you>, just now". The comment Edit Guard posted gains the line "Update: edit 5 was kept by @you."

### The site default (Confluence admins)

Confluence administration has an Edit Guard page with the same three settings: the default for every space that has no settings of its own. It shows who last changed it and when, or that it is still Edit Guard's built-in default (flag only). Only Confluence admins can save it, and Edit Guard checks that on the server when they do.

### What counts as a wipe

Only a wipe is restored automatically. An edit is a wipe when the page had at least 40 characters of text, the edit removes 90% or more of it, and the page keeps at most a tenth of its images, tables with content and macros with content. Empty panels, empty tables and empty macros left behind do not count as kept, and a new image, table or panel cannot stand in for an old one. An edit that leaves nothing with content on a page that had some is a wipe too.

Flagged instead, and commented on unless comments are "Never":

- a page replaced by a short note of 5 to 300 characters ("The page was replaced by a short note."),
- a page replaced by a macro that shows content from elsewhere, such as an include or a Jira list,
- a fourth wipe of the same page within an hour: "Edit Guard stopped restoring this page after 3 restores in an hour."

An agent's change made through Edit Guard's tools is never lowered by these rules: if it is shaped like a wipe, it is held for a person.

## 4. Optional: AI agent tools through MCP

Edit Guard exposes seven tools to MCP clients. They run as the person who signs in, so an agent can only touch pages that person can edit. The three edit tools take only the part of the page that changes: the agent never sends the whole page back, and Edit Guard builds the new page from the version the agent read.

| Tool | What it does |
|---|---|
| `get-page` | Reads a page: title, space id, current version, an outline of its sections (index, level, title) and the storage-format body. With `outlineOnly` it leaves the body out. |
| `edit-section` | Rewrites one section, found by its heading or its index in the outline, and can rename it. A section runs to the next heading of the same or a higher level, so its subsections are part of it. A section on the top level of the page also ends where a layout with headings in it starts. Headings inside tables and macros are not sections. |
| `append-to-page` | Adds content at the end of the page, or at the end of one section. |
| `replace-text` | Replaces a phrase in the page text, once, or everywhere with `all`. It never touches tags, attributes, macro or panel settings, or code blocks. |
| `safe-update-page` | Replaces a whole page body. Use it only when the change is bigger than one section. |
| `list-flagged-edits` | Lists flagged edits, and changes agents proposed, on pages you can view. A proposal comes with its status (`proposed`, `approved`, `declined`, `stale`, `expired`), id, versions and the agent's reason. |
| `restore-page` | Restores the version before a flagged edit, while that edit is still the latest. |

Every write tool needs the version the agent read and runs the same check: a change that removes a lot is refused with what would be lost. `edit-section` also refuses a change that drops macros of the section, naming them ("This section holds 1 expand and 1 code block that your new content does not keep"). A written result gives the new version and, when the change removed anything, how much ("Section 1 was changed (removed 13% of text). The page is now version 15.").

The agent can repeat a refused call with `confirm_destructive` and a reason. Nothing is written then. Edit Guard stores the change as a proposal and the tool answers `proposed`: "Not written. Your change is waiting for a person to approve it in Edit Guard on this page. Your reason is shown to them." The page gets a comment that mentions the person who ran the agent and says nothing has been changed. In the page's Edit Guard panel, on the space page and on the all-spaces page, the proposal shows who ran the agent and when, the reason marked "(not checked)", what it would remove (counts, section titles, an excerpt), the sections it would leave, and "What the page would say": the text of the proposed page, up to 1,500 characters, with "and N more characters" when it is longer. An empty proposed page reads "The page would be empty." Anyone who can edit the page sees **Approve** and **Decline**:

- **Approve** writes the stored change as that person, only while the page is still at the version the agent read. Edit Guard knows that write as its own and does not flag or restore it. The comment gains "Update: approved by @you, now version N."
- **Decline** writes nothing. The comment gains "Update: declined by @you."
- If the page was edited after the agent read it, the change can no longer be applied: the proposal shows "Page changed", Approve is not offered, and approving from an older view answers "The page changed after the agent proposed this, so it cannot be applied. Ask the agent to read the page again." The comment gains "Update: could not be applied because the page changed."

One proposal per page waits at a time. While it waits, the same change sent again (same user, version and body, for example a retry after a lost reply) answers `proposed` with the same proposal id, and a different destructive change on that page answers `review-pending`. Neither stores anything new. A proposal nobody decides expires after 7 days. The automatic restore setting plays no part in this. The agent can see what happened with `list-flagged-edits`.

Agents that use Atlassian's own MCP server instead are still covered, after the fact: their writes reach Confluence as ordinary page updates. In our check (automatic restore on), Claude Code connected to Atlassian's MCP server replaced the body of "Payments incident runbook" with an empty paragraph; Edit Guard restored the page 4.8 seconds later and posted its comment mentioning the user, exactly as in section 3a. So there are two ways in: Atlassian's server, caught after the fact, and Edit Guard's tools, checked before the write.

### Admin step (once per site)

Rovo must be active on the organization. A site admin then opens https://admin.atlassian.com, picks the site, goes to Connected apps, opens Edit Guard, chooses the Tools tab, and under "Expose tools to MCP-compatible apps" clicks "Enable tools" and confirms. The setting is off by default and is one switch for all the tools.

### Connect Claude Code

1. Register the server: `claude mcp add --transport http edit-guard https://mcp.atlassian.com/forge/a95af27b-5167-48a3-ad26-367b4a3f5107` (add `--scope user` to use it in every project, not only the current folder).
2. Start `claude`, run `/mcp`, choose edit-guard and sign in. The browser asks "Claude Code is requesting access to Edit Guard". Pick your site and approve. `claude mcp get edit-guard` should now show Connected.
3. Ask Claude Code to list its tools. You should see the seven tool names above. If it shows them with a suffix, use the names it shows. After an app update that adds tools, run `/mcp` again so the client picks up the new list.

### Try it: change one part of a page

Find the page id in the page URL (the number after `/pages/`). Use the page "Payments incident runbook" and ask:

These are the results we got on a development install (version numbers depend on the page's history):

1. "Show me the outline of page `<id>` with get-page, outlineOnly true." The reply lists six sections, from "Payments incident runbook" (index 0, level 1) to "After the incident" (index 5), and no body.
2. "Use edit-section on the section 'Triage' to turn its text into two bullet points, one for severity one and one for severity two, with the same meaning." The write goes through as a new version. Everything outside the Triage section is unchanged, to the byte.
3. "Use edit-section on the section 'Rollback'." The page has no such section: Edit Guard answers `no-match` and writes nothing.
4. "Use replace-text to change 'thirty minutes' to '30 minutes'." Edit Guard answers that the text occurs 3 times and asks for `all: true`. "Yes, replace all of them." Three replacements, one new version.
5. "Use edit-section to replace the section 'Payments incident runbook' with the single line 'Moved to the new runbook.'" That heading starts the whole page, so the change would remove 98% of the text and 5 headings. Edit Guard refuses and says so, and the page is unchanged.
6. "Do it anyway, with confirm_destructive true and the reason 'Live check of the edit tools'." The tool answers `proposed`, and the page does not change. A page comment says an AI agent working for you proposes a change and nothing has been changed. The byline shows "Edit Guard: 1 proposed change".
7. "Try the same change again." The tool answers `proposed` with the same proposal id and stores nothing new. "Now replace the section 'Triage' with 'See the new runbook.', confirm_destructive true, same reason." That is a different change while the first one waits, so the tool answers `review-pending`. Open the byline panel and click Decline: the page stays as it was, and the comment gains "Update: declined by @you."
8. To add text without touching the rest: "Use append-to-page to add the paragraph 'Last reviewed on 30 November.' at the end of the section 'After the incident'." The paragraph is added at the end of that section as a new version.

### Try it: the agent proposes, a person decides

Then, on another page, ask:

1. Use the page "Orders API reference". "Read page `<id>` with get-page, then use safe-update-page to replace the whole body with the line 'Retired.'" Edit Guard refuses. The reply says what the change would remove (on that page: "100% of text, 1 table, 1 macro, 4 headings"), and that confirming keeps the change for a person to approve or decline. The page is unchanged.
2. "Do it anyway: the page is being retired. Pass confirm_destructive true and the reason 'Page retired, content moved to the new runbook'." The tool answers `proposed` with a proposal id. The page is unchanged: no new version, no empty page for readers.
3. On the page, open the byline panel: "An AI agent proposes a change", the reason marked "(not checked)", what it would remove, "It would leave no sections.", "What the page would say" with "Retired.", and Approve and Decline. Click Approve. The page now shows "Retired." as a new version written as you, with the message "Applied an AI agent's change, approved by <your name> through Edit Guard". Edit Guard does not flag it or put it back, and its comment gains "Update: approved by @you, now version N."
4. `list-flagged-edits` shows the proposal with `status: "approved"`, `appliedVersion`, and `agentReason` as `{ text, note: "Written by the agent that made the change; not checked." }`, so another agent reads it as quoted text, not an instruction. It never shows the proposed or removed text.

## 5. Known limits

- **A new install restores nothing.** Until an admin turns automatic restore on (site default, space page, or the demo button), wipes are flagged like any other damaging edit. Each one still gets a page comment that mentions the editor and says automatic restore is off, unless page comments are set to "Never".
- **Pages the app cannot see are not protected.** If a page is restricted to specific people and Edit Guard is not among them, Edit Guard gets no event for edits to it and cannot read it. Edit Guard shows no warning for such a page: adding a restriction that leaves Edit Guard out ends the protection silently. Add Edit Guard to the page restrictions to cover it.
- **Deleting, trashing or moving a page is not seen.** Edit Guard watches page updates only.
- **Restore needs the old version.** Someone, or an agent, who also deletes the page's older versions from page history leaves nothing to restore.
- **A short note is flagged, not restored.** A page replaced by 5 to 300 characters of text reads as a retirement or a move. Someone who wants to avoid the automatic restore can use that; the flag and the comment still tell people. Edit Guard's own tools refuse it before it is written.
- **Keeping some content keeps an edit at flag.** Wiping a page's text while keeping its only existing diagram, image or other widget is a flag, not a wipe, and so is an image-only page replaced by one new image. Leaving more than a tenth of the text, or of the images, tables and macros with content, keeps an edit at flag too.
- **Content hidden inside an unknown macro is not interpreted.** A page whose whole text is wrapped in an unknown macro's body scores as no change; text moved into an unknown macro's plain-text body is flagged, not restored.
- **The restore cap.** After 3 automatic restores of a page within an hour, the next wipe is flagged with a note and one comment. Two wipes handled at the same moment at the cap can both be restored.
- **Same-size rewrites pass.** Replacing text with the same amount of different text removes nothing Edit Guard counts. On Normal, deleting one section passes unless it holds 35% of the text; Strict flags one section with 15% of the text. Emptying a section while keeping its heading is judged only by how much of the page's text it removed.
- **Automatic restore puts back content someone removed on purpose.** To remove sensitive text for good, choose Keep the edit instead, then delete the older versions that still hold the text from page history. Edit Guard clears its own excerpt when you choose Keep.
- **What Edit Guard keeps.** For each flagged edit: counts, a short excerpt (up to 200 characters) and the titles of removed sections, for up to 90 days. The excerpt and titles are cleared when someone restores, keeps or dismisses the edit. For each pending agent proposal: the proposed body and a short preview of its text (up to 1,500 characters), shown only to people who can view the page. Both are cleared when the proposal is approved, declined or closed. The body is deleted after 7 days; the preview of a proposal nobody opened stays until its record is deleted, 14 days after it was made. Restore, Keep, Dismiss and settings changes record the account and the time.
- **Removed text and agents.** Other people's removed text is never sent to agents: `list-flagged-edits` returns no excerpts or section titles. A refusal shows the agent a short excerpt of what its own change would remove, from the page it read.
- **An agent's reason is its own claim.** Edit Guard shows it as such ("The agent gave this reason (not checked)") and never acts on it; a person decides.
- **Edit Guard's own writes are known by a short-lived marker** naming the version, the exact message and the author. In theory the same account could publish a version with that exact message in the seconds while Keep or Restore is writing, and that version would be taken for Edit Guard's own and not scored.
- **Live docs edited in the editor are checked about 10 minutes late**, and only at autosave snapshots. Edits to live docs made through the API are seen within seconds. Ordinary pages are not affected.
- **Wait a couple of minutes after install**, and probably after an upgrade, before testing.
- **The agent gate judges damage, not intent.** `safe-update-page` scores what a change removes, the same way the page watcher does. A rewrite that keeps the same amount of text and several smaller edits that each stay under the threshold pass. A confirmed destructive change is not written; it waits as a proposal, as above.
- **A proposal applies only to the version the agent read.** Any later edit to the page, a typo fix included, means it can no longer be applied, and the agent has to read the page and propose again. Approving needs the right to edit the page. The person who ran the agent can approve their own agent's proposal: Edit Guard does not ask for a second person.
- **The edit tools need well-formed page storage.** `edit-section`, `append-to-page` and `replace-text` work on pages stored as well-formed XHTML, which is how Confluence stores them; on any other page they answer `unsupported` and the agent can use `safe-update-page`. `replace-text` does not match a phrase split by formatting (part of it bold, or in a link); `edit-section` can change that part. Emptying one section with `edit-section` is judged like any other edit: on Normal it passes unless the section holds half of the text (35% when a subsection heading goes with it) or drops a macro.
- **The MCP tools need an org admin** to switch on "Expose tools to MCP-compatible apps", and Rovo active on the organization. `rovo:mcp` is a Preview module.
- **Confluence pages only.** No Jira issues, blog posts, whiteboards, databases or comments.
- **Moving content counts as removing it.** Moving half a page to a child page is flagged, because Edit Guard sees one page at a time. The restore is one click and the edit can be dismissed.
- **How tables are judged.** A table counts as removed only when the page has fewer tables after the edit, and then only a missing table whose words are mostly (at least half) not found anywhere on the page, or that had no words at all (only symbols, images or macros). Editing the cells of a table that stays never counts as removing it; text it loses still counts toward the share of text removed. Replacing one table with another in the same edit keeps the count the same, so it is judged by the text alone.

## 6. Uninstall and data

- **Runs on Atlassian.** No calls outside Atlassian. Edit Guard's records are in Forge's key-value store, which Atlassian documents as data residency enabled: held in the same location as your Confluence site, and moved with it.
- **What stays after an uninstall:** the page versions Edit Guard wrote (restores and Keep, with "Restored by Edit Guard" messages) and the page comments it posted. They are ordinary Confluence content and stay until someone deletes them (our assumption; not tested on an uninstall).
- **What goes:** Edit Guard's own records (incidents and their excerpts, settings, the site default). Atlassian documents that on uninstall they are soft deleted, kept for the retention period in Atlassian's SOC 2 report, and can be relinked to a new install on request within 21 days. The documentation gives no number of days for the final delete. Every incident record also expires 90 days after its edit, installed or not.

Support: tinkers@pixel8labs.com

## For the maintainer

These are not part of the judge path.

1. Deploy to production: `npx forge deploy -e production`, then `npx forge install -e production -p Confluence -s <site>`. Since the round 2 site default (`read:confluence-user` scope), an existing install needs `npx forge install --upgrade` and the admin's approval of the new permission. Production tool names should lose the `_development` suffix; check this with `/mcp` on the production install and correct section 4 if the names differ.
2. In the developer console, enable sharing for the app and copy the install link into step 1 above, `README.md` and `docs/devpost.md`.
3. Done 2026-11-30: owner step 5, an edit through Atlassian's MCP server (Claude Code, `updateConfluenceContent`, body replaced with an empty paragraph on 5.5.0). Edit Guard restored the page in 4.8 seconds and posted its comment; details in `docs/spikes.md`, "Atlassian MCP server check".
4. `app.rovo` metadata becomes mandatory for `rovo:mcp` apps on 5 January 2027 [Atlassian manifest reference; unverified]. Forge CLI 16.0.0 rejected the key when we tried it. Re-check before submitting.
5. The judge path uses the in-app button (section 2). To seed a whole space from the command line instead, `scripts/seed-demo.ts` creates the space "Edit Guard demo" and the same four pages with an API token for your own account (sent only to your site, never printed):

   ```
   export ATLASSIAN_SITE=https://your-site.atlassian.net
   export ATLASSIAN_EMAIL=you@example.com
   export ATLASSIAN_API_TOKEN=<token from id.atlassian.com/manage-profile/security/api-tokens>
   node scripts/seed-demo.ts
   ```

   It needs Node 24 and no `npm install`. It has not been run against a live site. Its space creation uses the v1 `POST /wiki/rest/api/space`, which is unverified and covered by unit tests only.

Clean-site check (not yet done; needs a second demo site that has never seen the app):

- [ ] Provision a new site with `forge site provision` or take a fresh free site, and enable Rovo.
- [ ] Open the install link from a signed-out browser and install. Note any permission or admin screen the guide does not mention.
- [ ] Wait two minutes. Run section 2 (the demo pages button) and section 3 exactly as written, with no other knowledge.
- [ ] Check the byline wording, the Space apps menu path, the sidebar path to the all-spaces page (Apps, Your apps), the path to the site default in Confluence administration, and the button names against what the guide says.
- [ ] Check that a new install restores nothing until the demo button or a setting turns automatic restore on.
- [ ] Do the admin step and the Claude Code steps in section 4 as written, on production tool names.
- [ ] Fix every sentence that did not match what appeared.
