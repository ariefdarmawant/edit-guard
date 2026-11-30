# Codegeist 2026: rules and past winners (research, 2026-11-30)

SOURCE STATUS: codegeist2026.devpost.com, /rules and the 2025 project gallery all returned HTTP 403 to WebFetch. No official Devpost page was read. Rules facts below come from the Atlassian dev community announcement (official, read) and third-party mirrors (reconscribe.com, devgrantsdaily.com, launchpanda.dev, hack123, internshala, a GitHub README quoting the rules). Where 2+ mirrors agree it is marked "mirrors agree". Atlassian blog winners posts for 2024/2025/2023 were read (official, via WebFetch summarizer).

## Part 1: Codegeist 2026

Dates: opens 27 Oct 2026; submissions close 22 Dec 2026 12:00 PT (community post: official page read). Judging 5 Jan - 3 Feb 2027; winners ~15 Feb 2027 (mirrors agree). Solo or team allowed (community post). Need a free Atlassian Cloud developer site.
Pool: $120,000. Per category 1st $15k, 2nd $8k, 3rd $5k (3 winners each tier = 9 podiums); 1st place also 2 Team '27 (AMER) tickets, no travel. Swag for first 300 eligible submissions. (mirrors agree)

Three main categories (names: community post + mirrors agree; descriptions: snippet only, launchpanda)
1. Apps for Software Teams: code review, deployment awareness, issue triage as example themes (GitHub README, snippet only).
2. Apps for Business Teams: non-engineering functions: marketing, sales, HR, finance, support, legal.
3. Apps for Specialized Industries: experts in healthcare, finance, manufacturing, automotive, etc.
Hard requirement: must be a Forge app (Forge manifest + at least one Forge module) integrating >=1 of Jira, Confluence, JSM, Bitbucket, Teamwork Graph, Rovo. Note: Compass not in the 2026 list (it was in 2025).

Bonus prizes: exactly FOUR groups, 6 winners x $1,500 each = 24 prizes (community post names all four; official page read). One bonus per submission, stackable with a grand prize (GitHub README + reconscribe/Search snippet). Must name bonuses in the Devpost form and show them in the demo video.
 1. Best Agents / Rovo agents (modules rovo:agent, rovo:skill, rovo:action; "assignable agents" also mentioned)
 2. Best app with Atlassian MCP (rovo:mcp)
 3. Best Teamwork Graph integration
 4. Best Marketplace published app: needs published listing OR link to the Marketplace review ticket (reconscribe, launchpanda; snippet only)
No separate judging criteria for bonuses found. I found no other bonus groups (the "list continues" assumption looks wrong: 4 groups, 24 prizes; 2025 had 3 bonus tracks and 2024 had 3, so the 2026 set is a new mix).

Judging (mirrors agree, snippet only, not Devpost-verified): Stage 1 pass/fail on theme and required APIs. Stage 2: five criteria at 20% each: Technological implementation (genuine, non-trivial, not one hardcoded demo path), Design (complete, coherent product), Potential impact (credible specific problem+audience), Idea/Originality, Presentation (video working end to end, who it's for). Tie-break in list order (tech first). "A polished video cannot compensate for an inaccessible install" (reconscribe).

Submission (reconscribe + others, snippet only): Devpost entry with installation link + install/test instructions + sample scenario + any access judges need (test in clean environment); PUBLIC YouTube video under 5 min showing the app, any bonus feature, what changed for users; tech explanation; category; bonus materials. Forge LLM usage optional; no credits provided.

Originality (reconscribe, snippet only): new unpublished projects eligible. Older projects must be updated or rebuilt on Forge DURING the entry window with a Forge manifest and >=1 Forge module, and what changed must be recorded. So existing code is allowed only if substantially rebuilt/extended in window.

Marketplace: not required for main categories. Free apps can be listed (Atlassian docs: "free or paid", official page read). No found requirement that the app be free for the bonus. Review time: Atlassian says "aim to provide a decision within one week" (official developer.atlassian.com listing page read) but forum threads report 2+ weeks typical, 10+ business days, some stuck for months (snippet only). Requirements: sharing enabled + developer space published, privacy/security tab, End User Terms (and DPA if processor), justification of every scope and every external hostname. Risk: bonus only requires the review TICKET, so submit to review early (by ~early Dec).
Eligibility excluded: Belarus, Brazil, Crimea, Cuba, Iran, North Korea, Myanmar, Quebec, Russia, Sudan, Syria (devgrantsdaily, snippet). Age of majority.
Discrepancy: one mirror says deadline Dec 23; community post (official) says Dec 22 12:00 PT. Use Dec 22.

## Part 2: Past winners

Source: Atlassian blog winners posts (official page read via summarizer). Product column is from the descriptions; "?" = not stated. Solo/team mostly not stated.

### Codegeist 2025: Williams Racing Edition (winners post)
| Project | What | Place | Product |
|---|---|---|---|
| Secure Notes for Jira | Sensitive context (creds, incident details) kept in Jira with access control/audit | 1st Software | Jira |
| Frank. | HR/people info, onboarding tasks from Confluence docs, Rovo Q&A | 1st Business (+Rovo #3) | Jira, Confluence, Rovo |
| FleetOps | Structured incident reporting for fleet ops | 1st Specialized (+Rovo #2) | ? |
| Sherlock Sync | Undocumented codebase knowledge to living docs | 2nd Software | ? |
| Sidekick4All | Jira + calendars: align standups/releases/milestones | 2nd Business (+Rovo #4) | Jira |
| YardMaster | Yard/logistics visibility to cut idle time | 2nd Specialized (+Rovo #6) | ? |
| AI Backlog for Jira | AI group/prioritize/refine backlog | 3rd Software (+Rovo #1) | Jira |
| File Field Cloud | Better file/attachment mgmt | 3rd Business (+Runs on Atlassian #6) | Jira |
| Compliant Workflows for Jira | Compliance guardrails in workflows, regulated industries | 3rd Specialized | Jira |
Bonus: Runs on Atlassian: Graph Goose (maps Teamwork Graph to real world), Asset QR Manager, Immutable Ledger for Jira, Manufacturing 3D Visualizer, PitStop (comment manager). Rovo apps: Smart Data Generator for Jira (+above). Rovo Dev: Sync for Confluence, Risk Manager, EpicStory, PitstopX, Rovo Autonomous Team Orchestrator, DevOps Commander.
2025 judging (Atlassian blog): problem definition, solution execution, creativity, potential impact.

### Codegeist 2024 (blog read)
| Project | What | Category/place | Product |
|---|---|---|---|
| Images for Confluence (Capable) | Image library in Confluence | Teamwork Foundations 1st | Confluence |
| File Approvals for Jira | Markup/feedback on files in Jira | TF 2nd (+Runs on Atlassian) | Jira |
| JiraDoc AI | Rovo turns Jira info into docs | TF 3rd | Jira |
| Compass Whiteboard | Whiteboard for dependency mapping | World-Class SW Dev 1st (+RoA) | Compass |
| Integrate with AWS for Jira | Track/monitor AWS resources in Jira | WCSD 2nd | Jira |
| Flowsense | User-journey flow mapping | WCSD 3rd | ? |
| Runbook Rabbit | Runbooks in JSM, Rovo next steps | High-Velocity Service Mgmt 1st (+Rovo) | JSM |
| Apwide Booking | Resource booking, conflict detection | HVSM 2nd | Jira |
| SLA Insights for JSM | SLA analysis/prediction | HVSM 3rd | JSM |
| Campaign Analyser | Google Analytics + Jira campaign performance, Rovo | Exec Strategy 1st (+Rovo) | Jira |
| Budgety | Rovo agent for budget analysis | Exec Strategy 2nd (+Rovo) | Rovo |
| Team Stress Analytics for Jira | Workload/SLA stress reports | Exec Strategy 3rd (+RoA) | Jira |
Other bonus: Projects Insight Edge (RoA); Metaview, Issue Merger for Jira with Rovo agent, See All Unresolved Comments (Connect to Forge). Prize scale 2024: $170k, 1st $20k.
2024 first-place winners are individuals or 2-person teams (gocapable.com, snippet: Julian Wolf; Stepan Fedortsiv and Halyna Kudlak; Vasyl Chyzh; Jack Graves). Solo winner evidence: Runbook Rabbit, Compass Whiteboard, Capable Images.

### Codegeist Unleashed 2023 (AI edition; blog read)
| Project | What | Category/place |
|---|---|---|
| Ada AI | (no description on page) | Developer Experience 1st |
| Junebug | AI security for Bitbucket | DevEx 2nd |
| TLDR This Issue | issue summaries | DevEx 3rd |
| Tably | Confluence pages into databases (solo: Christian Klaussner) | Collaboration 1st |
| videoloGGy | (not given) | Collab 2nd |
| Nutshell for Confluence | summaries | Collab 3rd |
| Gomood (Deiser) | AI customer sentiment/emotion analysis for JSM | Data-Driven Insights 1st, Stage Show winner |
| ConnieAI | (not given) | DDI 2nd |
| AI Feedback Analyzer | insights from feedback | DDI 3rd |
Responsible AI: AI Release Notes, Meeting Miner, Rock Your Sprint Review, Scrum Masterika, Voice It Up. Storytelling: GPT Insights for Jira, Intelligent Helper (JSM), Magic Links AI, Magic Stories, VectorIA.

## Patterns (my inference from the above; evidence is thin on solo vs team)
1. Specific workflow pain on an existing Atlassian object beats generic AI. Podium apps in 2024-25: file/attachment mgmt, image library, booking, SLA analytics, compliance guardrails, secure notes. Winner advice (gocapable): solve a pain you know, build on existing Atlassian data, keep MVP simple, invest in presentation.
2. Vertical/industry framing wins the Specialized slot: FleetOps, YardMaster, Compliant Workflows, Manufacturing 3D Visualizer, Asset QR Manager. 2026 now has an explicit Specialized Industries category.
3. AI summarize/suggest-style apps are saturated: 2023 had many (TLDR This Issue, Nutshell, AI Release Notes, Meeting Miner, Magic Stories...); only the top few placed. In 2025 AI Backlog and Frank. placed only via agent + concrete job. Generic "AI summarizes tickets" is the clearest saturated type.
4. Rovo agents dominated 2025 bonuses (6 of 24 bonus slots + 3 podium winners); in 2026 Rovo agents, MCP and Teamwork Graph are each their own prize, so each tier is less crowded than before, and MCP/Teamwork Graph are new, likely thin fields. Under-served products by winner counts: Bitbucket (only Junebug 2023), Compass (one 2024 winner, dropped from 2026 list), JSM (a few), Confluence (moderate).
5. Trust/infrastructure style apps do well: Runs on Atlassian apps, audit/immutable ledger, secure notes. Polish matters: judging includes design + presentation at 40% combined; install link must work cleanly. Solo entrants have won (Tably, Compass Whiteboard, Runbook Rabbit, Capable Images) but most 2023 winners were teams of 2-8; 2025 team/solo not stated.

## Not verified / gaps
- Devpost rules, prizes and resources pages not read (403). Verify the Marketplace bonus wording and whether Marketplace apps must be free before relying on it.
- 2025 winners' team size, 2023 descriptions for several winners, and any 2026 "resources" page not obtained.
- Source URLs: community.developer.atlassian.com/t/heads-up-developers-codegeist-2026-is-officially-open/103506; reconscribe.com/atlassian-codegeist-2026; devgrantsdaily.com/items/2026-10-28-codegeist-2026; github.com/malperk/codegeist-2026; atlassian.com/blog/development/meet-the-winners-of-codegeist-2025-atlassian-williams-racing-edition; .../codegeist-2024-winners; .../codegeist-unleashed-2023-winners; gocapable.com/blog/how-to-win-atlassian-codegeist-from-the-2024-winners; developer.atlassian.com/platform/marketplace/listing-forge-apps/
