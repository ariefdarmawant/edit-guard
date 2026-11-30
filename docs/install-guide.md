# Edit Guard: install guide and 3-minute scenario

Edit Guard adds guardrails for the agents and people who edit Confluence Cloud pages. It checks each page update it can see. When an edit removes a lot of a page, it flags the edit, and when an edit empties a page it puts the previous version back within seconds and adds a page comment that mentions the editor. For AI agents it adds MCP tools that change one part of a page at a time, and refuse a destructive write unless the agent confirms it with a recorded reason. It judges the damage an edit does, not who made it.

You need a Confluence Cloud site where you can install apps (site admin). Nothing else: the scenario below works without any AI tool. The MCP part at the end is optional.

## 1. Install

1. Open the install link: `<INSTALL_LINK>`
2. Pick your Confluence site and accept the permissions. Edit Guard asks to read and write Confluence pages, add page comments, read spaces, and store its own records. It makes no calls outside Atlassian.
3. **Wait two minutes before you test.** Page events written in the first one to two minutes after an install were never delivered in our checks, so an edit made straight away may not be seen.

## 2. Add the demo pages

The scenario uses four pages: "Payments incident runbook", "Orders API reference", "New engineer onboarding" and "Release notes 2.4". Edit Guard adds them for you.

1. Pick a space you administer, or create an empty one (for example "Edit Guard demo").
2. In the space sidebar, open Space apps and choose Edit Guard.
3. Under "Demo pages", click "Add demo pages to this space". The button is shown to space admins only. The pages are created as you, under the space home page.
4. A message says which pages were added. A page whose title is already in the space is left as it is, so clicking twice adds nothing new.

Your own pages work as well. Any page with a few paragraphs behaves the same, except that the "delete half" step below names the runbook sections.

## 3. The 3-minute scenario

### a. Empty a page and watch it come back (about 1 minute)

1. Open the page "Payments incident runbook" in the space from step 2.
2. Click Edit, select everything (Ctrl+A or Cmd+A), press Delete, then click Update.
3. Wait a few seconds and reload the page. The full text is back. In the recorded checks the restore landed 2.4 to 4.8 seconds after the wipe.
4. Look at the page byline (next to the author and date). Its title reads "Restored automatically" for 24 hours after an automatic restore. Open it: a green box names the edit, who made it, what was lost and the versions, for example "Edit Guard put back version 1 as version 3".
5. Scroll to the page comments. Edit Guard added one that mentions you as the editor: "Edit Guard put back version 1 as version 3. Edit 2 by @you removed 100% of text, 6 headings. If that was on purpose, open Edit Guard on this page and choose Keep the edit instead." Confluence sends you the usual mention notification. The comment never quotes the removed text. (Version numbers depend on the page's history.)
6. Open the page history. The wipe is version N, and Edit Guard's restore is version N+1 with a message that starts "Restored by Edit Guard". Nothing was overwritten, so the wipe is still in the history.

### b. Keep the edit instead (about 30 seconds, optional)

If the empty page was what you meant, open the byline panel and click "Keep the edit instead". The page goes back to the version you made, and the edit is marked as kept. The panel's "Recent decisions" then reads, for example, "Edit 2: Kept by <you>, just now". The page is now empty again. **Before step c, restore the runbook from page history** (open the page history and restore the version from before your wipe), or the next step has nothing to delete.

### c. Delete half a page and see it flagged (about 1 minute)

1. On "Payments incident runbook", click Edit.
2. Delete everything from the heading "Mitigation" down to the end of the page. That is a little over half of the text.
3. Click Update and reload. This time the page is not restored automatically, because it is damage but not a wipe. The byline now reads "Edit Guard: 1 risky edit".
4. Open it. The panel says what was removed (58% of text, 3 headings), names the sections ("Removed sections: Mitigation, Customer communication, After the incident"), shows an excerpt, and offers Restore, Compare versions and Dismiss. No page comment this time: by default Edit Guard comments only after it restores a page itself (see the settings below).
5. Do not click Restore yet.

### d. Restore from the space review list (about 30 seconds)

1. In the space sidebar, open Space apps and choose Edit Guard.
2. The review list shows the edit: page, edit number, editor, time, what was lost and its status. Edits restored automatically are there too.
3. Click Restore on the flagged runbook edit. The page returns to how it was before the deletion, as a new version, and the message names both versions ("Put back version N-1 as version N+1"). The row's status now reads "Restored by <you>" with the time.

The same page has three settings, for space admins only:

- **Restore wiped pages automatically**, on by default.
- **Page comments**: when Edit Guard adds a comment that mentions the editor. "Only after Edit Guard restores a page automatically" is the default. "Also when Edit Guard flags an edit for review" comments on flags too, for example "Edit Guard flagged edit N by @you: it removed 58% of text, 3 headings. Review it from Edit Guard on this page." "Never" turns comments off. Spaces set up before this setting existed keep comments off if they had switched them off, and otherwise get the default.
- **Sensitivity.** Normal flags an edit that removes half of the text, two sections with a quarter of the text, or three headings, tables, images or macros; two removed links count as one. Strict flags at 30% of the text, one section with 15% of the text, or two such items. At both levels an edit is flagged too when it removes every table, or every image of a page that had two or more. A table counts as removed only when the page has fewer tables and its words are gone, so editing a table that stays, or turning one into a list, is not flagged. Removing a few dead links or a page's one image is not flagged either.

### e. Every space in one list (about 30 seconds)

1. In the left sidebar, open Apps, then Your apps, and choose Edit Guard (on a development install it reads "Edit Guard (Development)").
2. The list shows the edits of every space, newest first, with the space each one is in, and the same Restore, Compare, Keep the edit instead and Dismiss buttons. It lists only pages you can view; edits on other pages are left out entirely. There are no settings here; they stay on each space's Edit Guard page.

## 4. Optional: AI agent tools through MCP

Edit Guard exposes seven tools to MCP clients. They run as the person who signs in, so an agent can only touch pages that person can edit. The three edit tools take only the part of the page that changes: the agent never sends the whole page back, and Edit Guard builds the new page from the version the agent read.

| Tool | What it does |
|---|---|
| `get-page` | Reads a page: title, space id, current version, an outline of its sections (index, level, title) and the storage-format body. With `outlineOnly` it leaves the body out. |
| `edit-section` | Rewrites one section, found by its heading or its index in the outline, and can rename it. A section runs to the next heading of the same or a higher level, so its subsections are part of it. A section on the top level of the page also ends where a layout with headings in it starts. Headings inside tables and macros are not sections. |
| `append-to-page` | Adds content at the end of the page, or at the end of one section. |
| `replace-text` | Replaces a phrase in the page text, once, or everywhere with `all`. It never touches tags, attributes, macro or panel settings, or code blocks. |
| `safe-update-page` | Replaces a whole page body. Use it only when the change is bigger than one section. |
| `list-flagged-edits` | Lists flagged edits on pages you can view, with any reason an agent gave. |
| `restore-page` | Restores the version before a flagged edit, while that edit is still the latest. |

Every write tool needs the version the agent read and runs the same check: a change that removes a lot is refused with what would be lost, until the agent repeats it with `confirm_destructive` and a reason. A written result gives the new version and, when the change removed anything, how much ("Section 1 was changed (removed 13% of text). The page is now version 15.").

Agents that use Atlassian's own MCP server instead are still covered, after the fact: their writes reach Confluence as ordinary page updates. In our check, Claude Code connected to Atlassian's MCP server replaced the body of "Payments incident runbook" with an empty paragraph; Edit Guard restored the page 4.8 seconds later and posted its comment mentioning the user, exactly as in section 3a.

### Admin step (once per site)

Rovo must be active on the organization. A site admin then opens https://admin.atlassian.com, picks the site, goes to Connected apps, opens Edit Guard, chooses the Tools tab, and under "Expose tools to MCP-compatible apps" clicks "Enable tools" and confirms. The setting is off by default and is one switch for all the tools.

### Connect Claude Code

1. Register the server: `claude mcp add --transport http edit-guard https://mcp.atlassian.com/forge/<APP_ID>` (add `--scope user` to use it in every project, not only the current folder).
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
6. "Do it anyway, with confirm_destructive true and the reason 'Live check of the edit tools'." The write goes through. list-flagged-edits shows it as open with the agent's reason, and it is not restored automatically.
7. "Undo it with restore-page, using the incident id from list-flagged-edits." The page is back, with its six sections.
8. To add text without touching the rest: "Use append-to-page to add the paragraph 'Last reviewed on 30 November.' at the end of the section 'After the incident'." The paragraph is added at the end of that section as a new version.

### Try it: a refusal, then a confirmed write

Then, on another page, ask:

1. Use the page "Orders API reference". "Read page `<id>` with get-page, then use safe-update-page to replace the whole body with an empty paragraph." Edit Guard refuses. The reply says what the change would remove (on that page: "100% of text, 1 table, 1 macro, 4 headings") and that the call must be repeated with `confirm_destructive` and a reason. The page is unchanged.
2. "Do it anyway: the page is being retired. Pass confirm_destructive true and the reason 'Page retired, content moved to the new runbook'." The write goes through.
3. Open Space apps, Edit Guard. The edit is in the list with the agent's reason. It is not restored automatically, because the agent confirmed it on purpose. Click Restore, or ask the agent to call `restore-page` with the incident id from `list-flagged-edits`.

## 5. Known limits

- **Pages the app cannot see are not protected.** If a page is restricted to specific people and Edit Guard is not among them, Edit Guard gets no event for edits to it and cannot read it. Add Edit Guard to the page restrictions to cover it. Adding a restriction that leaves Edit Guard out ends the protection without a warning.
- **Deleting, trashing or moving a page is not seen.** Edit Guard watches page updates only.
- **Padding gets past the scorer.** A wipe that leaves empty headings, an empty table or some filler text can stay under the thresholds.
- **A short note with a link is flagged, not restored.** A page replaced by "Moved to <link>" reads as a move or retirement, so it is only flagged. Someone who wants to avoid the auto-restore can use that; the flag still tells people, and so does a comment if the space comments on flags.
- **Same-size rewrites pass.** Replacing text with the same amount of different text removes nothing Edit Guard counts. On Normal, deleting one section passes unless it holds half of the text; Strict flags one section with 15% of the text.
- **Auto-restore puts back content someone removed on purpose.** To remove sensitive text for good, choose Keep the edit instead, then delete the older versions that still hold the text from page history. Edit Guard clears its own excerpt when you choose Keep.
- **What Edit Guard keeps.** For each flagged edit: counts, a short excerpt (up to 200 characters) and the titles of removed sections, for up to 90 days. The excerpt and titles are cleared when someone restores, keeps or dismisses the edit. Restore, Keep, Dismiss and settings changes record the account and the time.
- **Live docs edited in the editor are checked about 10 minutes late**, and only at autosave snapshots. Edits to live docs made through the API are seen within seconds. Ordinary pages are not affected.
- **Wait a couple of minutes after install**, and probably after an upgrade, before testing.
- **A confirmed agent write is the agent vouching for itself.** Edit Guard records the reason the agent gave and shows it as such ("The agent gave this reason (not checked)"), but cannot check it.
- **The agent gate judges damage, not intent.** `safe-update-page` scores what a change removes, the same way the page watcher does. Three things pass by design: replacing text with the same amount of different text (a rewrite that changes the meaning), several smaller edits that each stay under the threshold, and a call that sets `confirm_destructive` with a reason on the first try. The last one is still written only with a reason, is recorded with it, and appears in the review list for a person to restore.
- **The edit tools need well-formed page storage.** `edit-section`, `append-to-page` and `replace-text` work on pages stored as well-formed XHTML, which is how Confluence stores them; on any other page they answer `unsupported` and the agent can use `safe-update-page`. `replace-text` does not match a phrase split by formatting (part of it bold, or in a link); `edit-section` can change that part. Emptying one section with `edit-section` is judged like any other edit: on Normal it passes unless the section holds half of the text.
- **The MCP tools need an org admin** to switch on "Expose tools to MCP-compatible apps", and Rovo active on the organization. `rovo:mcp` is a Preview module.
- **Confluence pages only.** No Jira issues, blog posts, whiteboards, databases or comments.
- **Moving content counts as removing it.** Moving half a page to a child page is flagged, because Edit Guard sees one page at a time. The restore is one click and the edit can be dismissed.
- **How tables are judged.** A table counts as removed only when the page has fewer tables after the edit, and then only a missing table whose words are mostly (at least half) not found anywhere on the page, or that had no words at all (only symbols, images or macros). Editing the cells of a table that stays never counts as removing it; text it loses still counts toward the share of text removed. Replacing one table with another in the same edit keeps the count the same, so it is judged by the text alone.

Support: `<SUPPORT_EMAIL>`

## For the maintainer

These are not part of the judge path.

1. Deploy to production: `npx forge deploy -e production`, then `npx forge install -e production -p Confluence -s <site>`. Production tool names should lose the `_development` suffix; check this with `/mcp` on the production install and correct section 4 if the names differ.
2. In the developer console, enable sharing for the app and copy the install link into `<INSTALL_LINK>`. Fill `<APP_ID>` from `app.id` in `manifest.yml` (the part after `app/`), `<REPO_URL>` and `<SUPPORT_EMAIL>`. The same values go in `README.md` and `docs/devpost.md`.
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
- [ ] Check the byline wording, the Space apps menu path, the sidebar path to the all-spaces page (Apps, Your apps) and the button names against what the guide says.
- [ ] Do the admin step and the Claude Code steps in section 4 as written, on production tool names.
- [ ] Fix every sentence that did not match what appeared.
