# Codegeist 2026: idea shortlist (2026-11-30)

Built from rules-and-winners.md, pain-points.md and forge-capabilities.md in this folder.

Ground rules that shaped the list
- Judging: technical, design, impact, originality, presentation, 20% each; an install judges can't open loses no matter the video.
- Bonus prizes: 4 groups x 6 x $1,500, one bonus per entry. Rovo agents were crowded in 2025; MCP (`rovo:mcp`, Preview) and Teamwork Graph (Preview) are new and likely thinner. The Marketplace bonus is out: review takes 10-15 business days and listing disables the judges' install link.
- Generic "AI summarises tickets" is saturated; specific pains on real Atlassian objects win.

| # | Idea | The pain (evidence) | Bonus aimed at | Platform risk | Build size |
|---|---|---|---|---|---|
| 1 | AI-Edit Guard: snapshot Confluence pages, catch destructive edits by AI agents or apps (body wiped, large deletions), auto-restore and queue for review; MCP tools that diff before writing | Atlassian MCP update silently emptied page bodies (community thread); agents now edit docs | MCP (fallback Rovo) | Medium: MCP is Preview and admin-enabled per site; the watcher part is GA | About 2 weeks part-time |
| 2 | Injection Shield: scan Jira, JSM and Confluence content for prompt-injection payloads, label and quarantine, give agents a "safe read" tool | PromptArmor Rovo exfiltration report (306 HN points) | MCP | Medium: false positives; LLM cost per scan | About 2 weeks |
| 3 | Config Detective: Rovo agent that answers "why can't Ana see or edit field X" or "why is this transition missing" by tracing screens, field config, contexts, permissions and workflow conditions | Atlassian's own manual checklist; frequent Community questions | Rovo (crowded) | Low: all GA | 2+ weeks, Jira config surface is large |
| 4 | Doc-Drift Radar: page byline saying "3 linked issues and 1 PR changed since this page was last edited", with what changed | 40% say outdated content is the hardest Confluence problem; ROVO-730 | Teamwork Graph (thin field) | High: Preview, org-admin scopes, missing scopes return empty data silently, user context only | About 2 weeks |
| 5 | Resolve-with-Reply for JSM: one action that posts a drafted reply and transitions the request | JSDCLOUD-12765, 1,171 votes, no vendor apps | Rovo | Low | About 1 week, but modest originality |

Recommendation: 1. Timely, original (no competitor found), a demo anyone understands in 20 seconds (an agent wipes a page, the app restores it), and it targets a likely thin bonus. First two days are a spike: confirm the page-update event carries enough to detect a wipe, that a Forge app can restore a prior version, and a hello-world `rovo:mcp` tool on a demo site.
