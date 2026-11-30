# Codegeist 2026 — Jira / Confluence pain-point research

Researched 2026-11-30. Deadline per Atlassian's launch post: **Dec 22, 2026, 12:00 PM PT** (22 days). Solo or team allowed. Bonus awards ($1,500 each): **Best Rovo Agent, Best MCP App, Best Teamwork Graph Integration, Best Marketplace Published App**. Tracks: Software teams / Business teams / Specialized industries. Source: https://community.developer.atlassian.com/t/heads-up-developers-codegeist-2026-is-officially-open/103506 (posted Oct 28, 2026).

## 0. Method, and what is NOT covered (read this first)

**Evidence collected**
- **jira.atlassian.com (JAC) via its public REST API**, queried 2026-11-30: top-voted *unresolved suggestions* for JRACLOUD (5,885 open), CONFCLOUD (4,436) and JSDCLOUD (4,764), plus the newest high-vote items and the ROVO project (979 open). Vote counts below are live as of that date.
- **Vendor-saturation scan.** I pulled the comments of the top 171 tickets (60 JRACLOUD, 40 CONFCLOUD, 35 JSDCLOUD, plus 25 recent JRACLOUD and 15 recent CONFCLOUD) and counted comments containing "Disclosure" / "I built" / marketplace.atlassian.com links. Result: **38 of 171 tickets already have 3+ distinct Marketplace apps pitched in the comments**, and the JAC comment sections are now an app-vendor billboard (one commenter complains about it: JRACLOUD-33672, 2025-12-01). So "most voted" is not "unsolved". Saturation numbers are given per pain point ("apps in thread").
- **Atlassian Community** threads (fetched HTML directly), **Atlassian Developer Community** threads, **Hacker News** (Algolia API: threads from 2025-2026), Atlassian docs/changelogs.
- WebSearch summaries for G2/Capterra "cons" (second-hand; the pages themselves returned 403).

**Gaps (do not treat as covered)**
- **Reddit (r/jira, r/atlassian, r/projectmanagement, r/agile, r/scrum, r/ExperiencedDevs): NOT covered.** Reddit blocks the search tool, www/old.reddit.com JSON, and third-party mirrors from this environment. Zero Reddit quotes below.
- **G2 / Capterra:** direct fetch blocked (403). Only search-engine summaries, e.g. G2 "71 reviews describing a confusing permissions system" for Confluence (https://www.g2.com/products/confluence/reviews). Labelled second-hand.
- **Atlassian Community page dates:** pages don't expose post dates to a plain fetch. Where I give a date for a community thread it is approximate, inferred from post-ID adjacency to dated posts (e.g. 3138189 = Codegeist 2025 kickoff, ~Oct 2025; copyright footer says 2026). Marked "~".
- Marketplace saturation for ideas I did not individually check is marked "unverified". I did not install or test any competing app.
- Many "solution" claims come from vendor listings. Treated as claims.

---

## 1. The pain points (31; several are merged lines for saturated items)

Format: **quote (link, date)** / who / how common / what exists / Forge fit.
"Forge fit": **Y** = plausible small Forge app in ~2 weeks, **P** = partial/risky, **N** = not fixable from Forge.

### A. AI-era pains (Rovo / MCP / agents) — newest and least crowded

**1. AI agent connected via Rovo MCP silently wipes page bodies**
- "The Confluence API interpreted the missing body as an instruction to clear the page content. Every page that was renamed had its entire body silently deleted." — Atlassian Community, "Critical Defect: Update API + Rovo MCP Connector Silently Destroys Page Content on Title Only Update" (~Apr-May 2026): https://community.atlassian.com/forums/Atlassian-Remote-MCP-Server/Critical-Defect-Update-API-Rovo-MCP-Connector-Silently-Destroys/td-p/3242194
- Who: anyone using Claude/Cursor/ChatGPT with Confluence. Common: one detailed report, plus the whole class of "agents edit production docs" risk; not quantified.
- Exists: only page history (manual recovery). Poster asks Atlassian for pre-flight validation and auto-snapshot; nothing native found.
- Forge fit: **Y**. Subscribe to Confluence page-updated events (events doc lists page events: https://developer.atlassian.com/platform/forge/events-reference/confluence/), detect body shrink / mass edits, snapshot or auto-restore the prior version via REST. Needs verification that the event payload carries enough to diff (assumption).

**2. Admins cannot tell which pages/work items were created by AI via MCP**
- "from an admin perspective, it is difficult to identify AI generated content" — Atlassian Community, "Auditing Confluence pags created via Rovo or other AI assistants via Rovo MCP" (July 2026 per search metadata): https://community.atlassian.com/forums/Confluence-questions/Auditing-Confluence-pags-created-via-Rovo-or-other-AI-assistants/qaa-p/3258992
- Backing suggestions on JAC: CONFCLOUD-84065 "Differentiate Rovo/MCP (AI)-initiated changes from manual user edits in page history" (3 votes, 2026-03-25); JIRAAUTOSERVER-1226 "MCP audit events include the output resource ID" (0 votes, 2026-07-08). Low vote counts but they are the exact request; the thread is a compliance (audit) question.
- Who: Confluence admins, compliance/security. Common: niche today, growing with AI adoption.
- Exists: org audit log says only "mcp tool invoked" (per thread); workaround = Automation rule labelling every new page `needs-review`; Premium page approvals. Marketplace "AI Hygiene Inspector" is about freshness, not AI provenance (per search summary; unverified).
- Forge fit: **P**. Forge cannot see the caller type of a native Rovo MCP write. It *can* tag/review everything written through its own `rovo:mcp` tools. So realistic only combined with #3/#4.

**3. No per-project / per-space scoping or redaction for Rovo MCP**
- "Limit Claude to certain projects or spaces: not as a per-tool setting. MCP calls run as the user who signed in ... I'm not aware of any built-in redaction in the MCP server." — answer in https://community.atlassian.com/forums/discussion/3311097/what-are-the-permission-limits-of-the-native-rovo-mcp-server-for-claude (~mid 2026). Related: https://community.atlassian.com/forums/Atlassian-Remote-MCP-Server/Restricting-sensitive-data-from-surfacing-via-Rovo-MCP-Server/td-p/3263638
- Native controls that do exist (same answer): org-level Read / Write / Search toggles, domain allow-list, API-token auth off, audit log.
- Who: security-minded admins in regulated teams. Common: multiple threads.
- Exists: third-party MCP gateways: "MCP Gateway for Jira" (Marketplace 1236580), miniOrange, Strac, Gravitee (all vendor claims, per search summary: https://marketplace.atlassian.com/apps/1236580/mcp-gateway-for-jira). So **not empty**; gateways are external proxies, not Forge-hosted.
- Forge fit: **Y**. `rovo:mcp` module exposes curated tools (Preview; one module per app; admin enables for third-party clients): https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/. Per-project allow-list + secret/PII redaction in the tool layer. Caveat: caller still runs as user, and the native MCP server stays available alongside it, so the app only helps orgs that disable the native one.

**4. Native Rovo MCP is missing tools / loses data fidelity**
- "The Jira toolset ... has no operation to upload or add an attachment to an issue" and `editJiraIssue` "silently strips an existing media node" — Atlassian Developer Community, June 16, 2026: https://community.developer.atlassian.com/t/rovo-mcp-server-no-attachment-upload-tool-and-description-drops-adf-media-nodes-on-edit/101278
- Also: tool calls fail from ChatGPT/Postman after successful auth (https://community.atlassian.com/forums/discussion/3286418/atlassian-rovo-mcp-fails-from-chatgpt-with-we-are-having-trouble-completing-this-action-on-free-pl, ~2026), inconsistent timeouts (https://community.developer.atlassian.com/t/experiencing-inconsistent-timeouts-for-rovo-mcp/98917).
- Who: developers wiring AI tools to Jira. Common: several threads, no vote counts.
- Exists: open-source MCP servers using API tokens (self-hosted; not checked individually).
- Forge fit: **Y** (same app as #3). Tools Atlassian lacks: attachments, ADF-safe description edit, bulk, paginated JQL.

**5. Rovo / MCP exfiltration via prompt injection in tickets and pages**
- "Rovo AI is susceptible to zero-click data exfiltration via indirect prompt injection, bypassing organization-level web search controls." — PromptArmor, 2026-08 (HN front page, 306 pts / 138 comments, 2026-08-05): https://www.promptarmor.com/resources/atlassian-rovo-exfiltrates-data ; HN: https://news.ycombinator.com/item?id=49185983. Earlier: Atlassian MCP "lethal trifecta" (public issues + private data + external replies), Cato CTRL, discussed by simonw in HN 2025-06-20: https://news.ycombinator.com/item?id=44327241
- Who: security teams, JSM service desks with public/customer-written tickets. Common: broad concern, one concrete 2026 disclosure.
- Exists: search for Jira/Confluence prompt-injection defences found nothing specific. Gateways (#3) advertise "guardrails" without explaining injection detection.
- Forge fit: **P-Y**. Can scan new issue/comment/page content (JSM customer input especially), flag/quarantine, and offer a "safe read" tool that fences untrusted text. Cannot patch Rovo itself. Detection quality is the hard part.

**6. Rovo answers confidently from stale or contradictory pages; hallucinated runbooks**
- "Rovo agents are only as good as the content they draw from ... the agent continues to serve outdated information with the same confidence as current information." — JAC ROVO-730 "Knowledge Source Freshness Monitoring for Rovo Agents" (Gathering Interest): https://jira.atlassian.com/browse/ROVO-730
- "The generated summaries contain fabricated content — steps, commands, and details that do NOT appear on the actual Confluence page." — https://community.atlassian.com/forums/Rovo-questions/Rovo-Agent-hallucinating-runbook-summaries-fabricates-steps-not/qaq-p/3246298 (~2026). Also an agent that "always reads from an OLD confluence source": https://community.atlassian.com/forums/Rovo-questions/ROVO-Agent-It-always-reads-from-an-OLD-confluence-source/qaa-p/3256932
- Who: Rovo adopters, knowledge managers. Common: multiple 2026 threads.
- Exists: age-based freshness apps are saturated (see #13). Contradiction finders exist: WikiFix (39 installs per listing), Content Health for Confluence (vendor claims). Native: Verified status (page-by-page), Premium Content Manager review dates.
- Forge fit: **Y** but crowded (see #13).

**7. Rovo credits: no per-user caps, no API, opaque usage**
- "Implementation of per-user Rovo credit consumption limits." ROVO-1224 (106 votes, 2026-09-09), ROVO-532 "Credit quota controls" (79), ROVO-960 "view their own Rovo Credits usage" (61); API request AI-1340. Quote: "our instance has 250k issues ... our Rovo tokens will fly away like sand between fingers" — https://community.atlassian.com/forums/Jira-Cloud-Admins-discussions/Token-usage/td-p/3243806 (~2026). Extra-usage billing starts Dec 3, 2026 (per search result; unverified).
- Who: admins/finance. Exists: per-user usage view in Atlassian Administration > Insights (community answer; unverified). No programmatic API found.
- Forge fit: **N** (no API to read credit data). Don't build on this.

**8. Unwanted AI surfaces cannot be switched off**
- "I didn't ask to have a large Agents section added to our workspace." — JRACLOUD-99342 "Option to Disable Agents panel within work items" (199 votes, 2026-05-27): https://jira.atlassian.com/browse/JRACLOUD-99342. Also ROVO-741 hide "Ask Rovo" button (80 votes), HN: "injected it into every single page on JIRA and Confluent which has made web browsing way slower" (https://news.ycombinator.com/item?id=49185983).
- Forge fit: **N** (can't hide native UI).

**9. Trust: AI-training data collection on by default**
- HN "Atlassian enables default data collection to train AI", 604 pts, 2026-04-20: https://news.ycombinator.com/item?id=47833247 ("the setting to disable this doesn't exist (it's not visible on any of our instances)").
- Forge fit: **N** (policy, not app). Relevant only as market context: orgs are nervous about AI + data, which favours "Runs on Atlassian" governance apps (#1-#5).

**10. Atlassian's agent tooling bloats context/cost**
- "Their skills abuse your context window and billing, you'll want to write your own for the 20% you use" — HN comment on Teamwork Graph CLI, 2026-06-13: https://news.ycombinator.com/item?id=48515385
- Forge fit: **Y** as a design principle for #3/#4: a lean MCP with ~8 high-value tools instead of dozens.

**11. Vague tickets break AI coding agents ("agent-ready" tickets)**
- Atlassian itself writes about it: https://www.atlassian.com/blog/jira/writing-tickets-for-ai-agents. Dev write-up: https://dev.to/sushrutkm/jira-tickets-were-never-built-for-ai-coding-agents-until-now-57dp
- Exists: Marketplace "Agent Ready: Acceptance Criteria Checks for AI Coding Agents" (https://marketplace.atlassian.com/apps/1723229974), "AI Backlog for Jira" (Codegeist 2025 3rd place Software Teams), Jira Readiness Checker. **Saturating.** Skip.

**12. Draft pull requests trigger the same Jira transitions as ready PRs**
- "With the rise of AI coding agents implementing initial work through to a draft PR, this feature is needed more than ever. I am constantly having to manually transition tickets back to in progress." — JRACLOUD-72888 (822 votes, created 2019-09-03, comment 2026-11-10): https://jira.atlassian.com/browse/JRACLOUD-72888
- Who: dev teams on GitHub. Common: 822 votes, 324 watchers, **0 vendor comments** (unusual).
- Exists: a community webhook workaround (GitHub webhook -> Jira incoming-webhook automation, commented 2021-10-07 and confirmed working 2026-11-12). Copilot / Claude / Cursor agents for Jira post status comments (per vendor blogs); "Agent Dispatch for Jira" is a third-party app.
- Forge fit: **P**. A `webtrigger` receiving PR webhooks and setting an issue property / transition is feasible; each repo needs a webhook. Narrow but clean, and rides the AI-agent wave.

### B. Confluence

**13. Stale pages are the #1 findability problem**
- Atlassian Community poll by an app vendor (Elevatic), ~2026: **40% outdated content, 33% too many pages, 13% search limits, 13% poor structure**: https://community.atlassian.com/forums/App-Central-articles/Poll-Time-%EF%B8%8F-What-makes-finding-information-in-Confluence-hardest/ba-p/3237012 (vendor poll, self-selected).
- "There's no practical native detection mechanism for stale content, at least not below Confluence Premium." — https://community.atlassian.com/forums/discussion/3199981/how-to-find-and-fix-stale-pages-in-confluence (~Jan 2026, by the developer of Stale Page Finder).
- Who: everyone; docs writers, admins. Common: very.
- Exists: **crowded**. FreshPage, Evergreen, Page Review Manager, Doc Ownership Reviews, Stale Page Finder, Page Review Reminders, WikiFix, Content Health, Elevatic (Marketplace listings via search). Native: Verified status per page, Premium Content Manager, scheduled automation with CQL.
- Forge fit: Y, but **do not build another age-based one**. See shortlist #5 for a signal-based variant.

**14. Policy re-acknowledgement after a page changes (ISO 27001)**
- "Our auditors (ISO 27001) want to see that staff read the current version of a policy, not an older one." — Confluence Q&A list, ~Nov 2026 (thread title "How do you handle policy re-confirmation after a Confluence page changes?"; link not captured, retrieved from https://community.atlassian.com/forums/Confluence-questions/qa-p/confluence-questions).
- Exists: Marketplace "Policy Acknowledgement / Read & Attest / Audit for Confluence" (https://marketplace.atlassian.com/apps/4162294700), Workflows for Confluence. Saturated.

**15. Edit restrictions do not inherit down a page tree**
- CONFCLOUD-5095 (974 votes, 533 watchers, since 2006): "Edit restrictions are not inherited ... very painfull because we have to change manually the permissions of every pages". https://jira.atlassian.com/browse/CONFCLOUD-5095
- Apps in thread: 6 (e.g. Restriction Cascade). Saturated; a commenter even published a head-to-head test of the apps. Skip.

**16. Copy an entire space** — CONFCLOUD-3191 (883 votes, since 2005). Apps in thread: 7 (Space Copier etc.). Saturated. https://jira.atlassian.com/browse/CONFCLOUD-3191

**17. Cannot disable automatic personal-space creation**
- "the number of spaces went from about 40 controlled spaces to 164 spaces - 124 of which are USELESS" — CONFCLOUD-71300 (946 votes, 353 watchers, since 2020-12; "5 years an counting!" 2026-03-04): https://jira.atlassian.com/browse/CONFCLOUD-71300
- Who: Confluence admins. **0 vendor comments.**
- Exists: workaround = remove Personal Space permission per group (ticket text).
- Forge fit: **Y** (verified `avi:confluence:created:space` event exists). Small, boring, honest. Low "wow".

**18. Confusing permissions (G2: 71 reviews say so)**
- G2 summary (second-hand): "confusing permissions system" 71 reviews; Capterra: "the people I share something with can not access it". https://www.g2.com/products/confluence/reviews (403 to me; from search summary).
- Exists: Native "Inspect a user's permissions" on a page (Premium per search result; https://support.atlassian.com/confluence-cloud/docs/inspect-a-users-permissions/). Partially solved; skip.

**19. Notification overload (Jira and Confluence)**
- "My inbox is drowning in Jira emails. I don't even read them anymore." — https://community.atlassian.com/forums/Jira-Cloud-Admins-articles/The-Jira-Cloud-Struggle-Nobody-Talks-About-Too-Many/ba-p/3110559 (~Sep-Oct 2025); reply: "Too many new Confluence users run screaming from the room when their inboxes get buried."
- JAC: CONFCLOUD-45480 "Disable Notify Watchers by default" (436 votes), CONFCLOUD-20118 "group watches" (519), JRACLOUD-96984 Jira Cloud for Slack "Sync Thread" default off (87).
- Exists: apps for digests exist (unverified depth); native personal settings + notification schemes. Forge can't intercept native emails. Forge fit: **P** (a Rovo "what needs me today" agent is possible but Rovo/Home overlap is unchecked).

**20. Nested macros / legacy macros after editor change; user macros after DC->Cloud**
- CONFCLOUD-78513 "Nest Expand or other Bodied Macros in another Macro" (1,225 votes, 3 apps in thread); Q&A: "User macros from Confluence Data Center don't migrate, and pages that used them show 'Unknown macro' in Cloud."
- Forge fit: P. Apps exist; skip.

**21. Bulk-delete drafts (GDPR) cannot be done for inactive users**
- CONFCLOUD-70244 (398 votes): "we cannot get the list of draft pages for the inactive users using the REST API." API gap, not Forge-fixable. **N**.

### C. Jira (software / work management)

**22. Sprint scope change, carry-over and sprint dates are not searchable**
- JRACLOUD-75868 "JQL search for issues added and removed from a sprint" (1,493 votes, 2018); JRACLOUD-72007 sprint start/end in JQL (1,320); JRACLOUD-96617 "Agile Reporting Data APIs (Velocity, Burndown, Sprint Report)" (164 votes, 2025-11-07; comments from BI users whose Power BI burndown went blank 2026-09-25).
- "Velocity relies on historical GreenHopper sprint snapshots, which are not fully exposed via current REST APIs." — https://community.atlassian.com/forums/Jira-questions/Is-the-Jira-Velocity-Report-Story-Point-Mismatch-vs-API-a-Known/qaa-p/3163919 (2026, unconfirmed claim). Rovo angle: "Does the Teamwork Graph retain and expose historical sprint data ...?" https://community.atlassian.com/forums/Jira-questions/Rovo-Trust-Blockers-Data-Cleanliness-amp-Historical-Data-Has/qaq-p/3229890
- Exists: **saturated for JQL/columns**: Sprint Ledger (v3.2.0 Oct 2026), Sprint Scope Change & Dates, Sprint Dates for Jira, etc. (9-11 vendor comments in the two threads). Not saturated: *agent-facing* sprint analytics.
- Forge fit: **P-Y** if aimed at agents (MCP tools / Rovo actions), **N** if another JQL-field app.

**23. Bulk clone** — JRACLOUD-37520 (1,757 votes, 825 watchers). Apps in thread: 3 (BulkPulse etc.). Saturated.
**24. Default values for system fields** — JRACLOUD-4812 (**2,800 votes**, since 2004). 10 distinct apps in thread; one posted 2026-11-14 ("Defaults Everywhere for Jira"). Saturated.
**25. Which groups have which project permissions** — JRACLOUD-71967 (1,017 votes). 8 apps in thread. Saturated.

**26. Cross-project epics / roadmap for PMs**
- "As a project manager, in order to have a big picture of my projects, i need to see epics from different projects" — JRACLOUD-91568 (966 votes), JRACLOUD-85680 (1,895; issues from other projects on a team-managed board), JRACLOUD-91560 (810). Atlassian's reply: cross-project planning "is only possible in Advanced" roadmaps (Plans, Premium).
- Exists: Plans (Premium), BigPicture, Structure, Visor (vendor in thread). Big incumbents; skip unless an unusually small/cheap angle.

**27. Automation run cap: Standard = 1,700 runs/month, then rules pause**
- "Your team has reached its monthly automation usage limit ... rules are paused until August 1st." — https://community.atlassian.com/forums/Jira-questions/team-reached-monthly-automation-usage-limit-for-Jira/qaq-p/3263092 (~Jul 2026). Earlier packaging change drew 453 comments (2023, per search result).
- Who: admins on Standard. Exists: Usage tab in Automation (monthly totals only), "Service limit breached" trigger.
- Forge fit: **unverified/likely N**: no public per-rule usage API found. Verify before touching.

**28. "Why can't I see/edit this field?" configuration spelunking**
- Atlassian ships a manual KB checklist (context -> screen -> field config -> hide-when-empty -> permission), last updated Oct 20, 2026: https://support.atlassian.com/jira/kb/fields-not-visible-or-missing-on-issue-types ; many community threads, e.g. https://community.atlassian.com/forums/Jira-questions/Custom-Fields-Not-Visible-on-Create-Screen-and-CSV-Import/qaq-p/3244165, https://community.atlassian.com/forums/Jira-questions/Custom-fields-not-appearing-on-create-screen-despite-screen-set/qaq-p/2701629
- HN on admin complexity: "Jira is the one product I feel needs to be AI native ... papers over the pain points. New JIRA admin? AI will set it up" — https://news.ycombinator.com/item?id=48263253 (2026-05-25, 306 pts).
- Who: Jira admins, project admins (the highest-volume support question class on the community). Common: *evergreen*; I could not get a vote count, so this is qualitative.
- Exists: the Server/DC "Jira Admin Helper > Where is my field?" (https://confluence.atlassian.com/adminjiraserver106/jira-admin-helper-1573489369.html); Cloud has Permission Helper. I did **not** find a Cloud "where is my field" tool or app (unverified negative).
- Forge fit: **Y**. Rovo agent + read-only REST actions that trace issue type -> screen scheme -> screen -> field config -> contexts -> permissions and answer in plain English.

### D. Jira Service Management (agents and admins)

**29. Canned responses are missing from the transition/resolve screen**
- JSDCLOUD-12765 (**1,171 votes**, 525 watchers, created 2023-06-19, status Under Consideration, **0 vendor comments**): "we use transition screen to change status and notify customers at the same time if canned responses are not available there, we are not going to use them"; 2026-11-25: "why the comment field on transition screens continue to behave different than when viewing a work item." https://jira.atlassian.com/browse/JSDCLOUD-12765
- Exists: many canned-response and AI-reply apps for the comment box (Canned Responses Pro, Response Templates, CloseReply, AI Reply Assistant, AI Triage). Whether any works on the transition screen: unverified.
- Forge fit: **P**. Forge cannot add a button to the native transition dialog; an alternative "Resolve with reply" action/panel (transition + comment in one call) is possible.

**30. No outgoing email log for JSM**
- JSDCLOUD-4698 (**1,519 votes**, 813 watchers, since 2017): "I'm simply not willing to pay $1k+, if all I need is a log of outgoing messages." (2026-11-04). Related JSDCLOUD-13528 (330).
- Exists: 3 apps in thread, priced out for small teams. Forge fit: **N/unverified** (Forge cannot observe the platform's outbound notification pipeline).

**31. Merge duplicate requests** — JSDCLOUD-4685 (1,237 votes, 5 apps). **Customer-portal fields** — JSDCLOUD-4328 (1,724 votes, 17 apps in thread). Saturated.

---

## 2. Saturation scan, one-glance

Top-voted tickets with **zero** vendor comments (>=400 votes), i.e. apparently unsolved: JRACLOUD-46206 app logs (1,023; partly addressed by Guard Premium app logs per a 2025-03-12 reply), JRACLOUD-76877 epic child manual order (908), JRACLOUD-72888 draft PR (822), JRACLOUD-91560 cross-project timeline (810), JRACLOUD-73964 "Your Work" customisation (789), CONFCLOUD-71300 personal spaces (946), CONFCLOUD-40457 space-export API (461), JSDCLOUD-12765 canned responses on transition (1,171), JSDCLOUD-3917, 5981, 8484, 4922, 7998, 4276, 10699 (portal/forms). Most of these are **native-UI changes that Forge cannot make**, which is exactly why no app exists. The Forge-fixable ones are #12, #17, #29 (partially).

Newest high-signal AI-era suggestions (all 2025-2026, Gathering Interest): JRACLOUD-99342 disable Agents panel (199), JRACLOUD-97215 opt out of in-product promotions (87), ROVO-1224/532/960 credit controls, ROVO-23 group-based Rovo access (357), ROVO-107 granular AI control (349), ROVO-516 public APIs for agent management (151), ROVO-398 agent analytics (57), ROVO-91 agent feedback (68).

## 3. Platform facts that constrain the 2-week plan (verified in docs, 2026-11-30)

- **Rovo MCP module (`rovo:mcp`)**: Preview (supported). One per app; tools = Forge actions; usable by Rovo Studio agents and third-party MCP clients (admin must enable, per install). **From Jan 5, 2027, apps with `rovo:mcp` must define `app.rovo` metadata** or deployments are blocked. Tools only see data in the product where the app is installed unless multi-product compatibility is configured. https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/
- **Teamwork Graph API**: **Preview since Oct 15, 2026**. **No raw Cypher for new apps**: use curated queries (e.g. `atlassianUserAssignedJiraWorkItems`, `confluencePageContributors`) or persisted Cypher (registering one needed a logged-in browser session in one developer's test). Per-object scopes `read:graph:<object>:<product>`, **org admin must install** (one developer needed 8 scopes), calls are `asUser` in @forge/api 8.4.0, failures often return HTTP 200 with errors. https://developer.atlassian.com/platform/teamwork-graph/changelog/ ; https://community.developer.atlassian.com/t/reading-the-teamwork-graph-api-from-a-forge-rovo-agent-the-failures-that-return-http-200-or-an-empty-list/103629 . Atlassian ships example apps (Onboarding Assistant Rovo agent, Dashboards widget), so "TG + agent" demos are not original by themselves.
- **Forge LLMs** (`@forge/llm`, Claude via Atlassian-hosted models, no external keys, compatible with Runs on Atlassian) exist; release phase labels conflict between sources (docs say Preview, a blog says GA). https://developer.atlassian.com/platform/forge/manifest-reference/modules/llm/
- **Past winners (Codegeist 2025, announced Feb 9, 2026)**: Secure Notes for Jira (1st Software), Frank (1st Business; HR in Jira/Confluence with permission-aware Rovo answers), FleetOps, Sherlock Sync (2nd Software; code-to-docs), AI Backlog for Jira (3rd). Pattern: **governance/security, permission-aware context, narrow vertical utility**, not generic AI summarisation. https://www.atlassian.com/blog/development/meet-the-winners-of-codegeist-2025-atlassian-williams-racing-edition (Judging 2025: idea quality, implementation, potential impact, equally weighted; 2026 rules not confirmed.)

---

## 4. SHORTLIST: 8 best ideas for a 2-week solo Forge build

Ranking weighs: evidence strength, not already solved (saturation), fit with the four bonus awards, solo-2-week feasibility.

| # | Idea | Pain pts | Evidence (strongest) | Competition | Bonus fit | Risk |
|---|------|---------|----------------------|-------------|-----------|------|
| 1 | **AI-Edit Guard**: snapshot/auto-restore on destructive edits, AI-review queue | 1, 2 | Page-wipe defect thread https://community.atlassian.com/forums/Atlassian-Remote-MCP-Server/Critical-Defect-Update-API-Rovo-MCP-Connector-Silently-Destroys/td-p/3242194 ; audit thread .../qaa-p/3258992 | None found for restore/provenance; gateways filter calls only | MCP, Rovo | Can't know caller is AI; use heuristics + own tools |
| 2 | **Injection Shield**: scan untrusted tickets/pages for prompt injection, quarantine, safe-read tool | 5 | PromptArmor Rovo exfiltration, HN 306 pts https://www.promptarmor.com/resources/atlassian-rovo-exfiltrates-data | None found | MCP, Rovo, Specialized (security) | Detection quality; can't patch Rovo |
| 3 | **Scoped MCP**: Forge-hosted MCP with per-project allow-list, redaction, and the tools Atlassian lacks (attachments, ADF-safe edit) | 3, 4, 10 | https://community.atlassian.com/forums/discussion/3311097/what-are-the-permission-limits-of-the-native-rovo-mcp-server-for-claude ; https://community.developer.atlassian.com/t/rovo-mcp-server-no-attachment-upload-tool-and-description-drops-adf-media-nodes-on-edit/101278 | MCP gateway apps exist (1236580, miniOrange) but external proxies | **Best MCP App** | `rovo:mcp` Preview; native MCP stays on |
| 4 | **Jira Config Detective** Rovo agent: "why can't X see/edit field Y / why is this transition missing" | 28 | KB checklist https://support.atlassian.com/jira/kb/fields-not-visible-or-missing-on-issue-types ; HN "AI native admin" https://news.ycombinator.com/item?id=48263253 | No Cloud equivalent found (unverified) | **Best Rovo Agent**, Business/Software | Evidence qualitative; needs admin read scopes |
| 5 | **Doc-Drift Radar** (Teamwork Graph): flag Confluence pages whose linked Jira work / PRs changed after the last page edit; open "doc debt" items to the owner; expose trust to Rovo | 6, 13 | Poll 40% outdated https://community.atlassian.com/forums/App-Central-articles/Poll-Time-%EF%B8%8F-What-makes-finding-information-in-Confluence-hardest/ba-p/3237012 ; ROVO-730 https://jira.atlassian.com/browse/ROVO-730 | Age-based freshness is saturated (8+ apps); signal-based (source changed) not found, but Sherlock Sync (2025 2nd) is adjacent | **Best Teamwork Graph Integration**, Rovo | TG Preview, org-admin install, curated queries only |
| 6 | **Agent-PR Bridge**: draft-PR aware status sync via web trigger; Rovo digest of "agent-authored, awaiting human review" | 12 | https://jira.atlassian.com/browse/JRACLOUD-72888 (822 votes, 0 vendors, AI-agent comment 2026-11-10) | Agent Dispatch for Jira; native agent integrations post comments only | Rovo, Software | Per-repo webhook setup; narrow audience |
| 7 | **Resolve-with-Reply for JSM**: one action that posts a (Rovo/Forge-LLM drafted or canned) reply and transitions, optionally proposes a Confluence KB article | 29 | https://jira.atlassian.com/browse/JSDCLOUD-12765 (1,171 votes, 525 watchers, 0 vendors) | Many canned-response/AI-reply apps for the comment box | Rovo, Business (support) | Can't alter native transition dialog |
| 8 | **Agent-ready Sprint Analytics**: sprint scope change, carry-over, time-in-status as MCP/Rovo tools (+ CSV) | 22 | https://jira.atlassian.com/browse/JRACLOUD-75868 (1,493 votes) ; https://jira.atlassian.com/browse/JRACLOUD-96617 ; Rovo historical-sprint question https://community.atlassian.com/forums/Jira-questions/Rovo-Trust-Blockers-Data-Cleanliness-amp-Historical-Data-Has/qaq-p/3229890 | JQL-field apps saturated (Sprint Ledger etc.); agent-facing version not found | MCP, Rovo | Changelog-derived data; risk of me-too |

**Notes on the ranking**
- 1-3 reinforce each other and could ship as one "AI Safety Layer for Atlassian" app (guard + shield + scoped MCP); that would be the strongest story for Best MCP App and the Specialized/security track, but scope to one hero feature in 2 weeks.
- 4 has the weakest quantitative evidence but the clearest absence of a Cloud tool and the quickest build; good demo.
- 5 is the only Teamwork Graph idea where the graph is the point (page-to-work-to-people), but it carries the most platform risk.
- Excluded on purpose: anything on JAC with 3+ vendor apps (bulk clone, default values, group-permissions report, copy space, edit-restriction cascade, portal fields, merge), any native-UI request (team-managed board fields, epic ordering, hide AI panels), and anything needing an API that does not exist (Rovo credit usage, JSM outgoing mail log, automation usage per rule).
- **Not verified**: that `avi:confluence:updated:page` payloads allow computing body shrink without an extra fetch; that Forge can restore a previous page version with the app's scopes; Marketplace install counts for MCP-gateway and contradiction-detection apps. Verify those first (1-day spike) before committing to #1 or #2.
