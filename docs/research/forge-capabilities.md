# Forge capabilities for a Codegeist 2026 solo build

Researched 2026-11-30. Deadline: 22 Dec 2026, 12:00 PM PT (about 22 days).

Source labels:
- [OFFICIAL] = developer.atlassian.com or atlassian.com/blog, fetched this session.
- [COMMUNITY] = community.developer.atlassian.com (Atlassian-run forum). Staff replies are marked; member replies are secondary.
- [SECONDARY] = anything else.
- Caveat: pages were read through a summarising fetch tool, so exact quotes are as returned; numbers should be re-checked on the page before you rely on them for a hard design decision.

---

## 0. Codegeist 2026 facts that change the design

- [COMMUNITY, Atlassian announcement by LarsKlint, 28 Oct 2026] https://community.developer.atlassian.com/t/heads-up-developers-codegeist-2026-is-officially-open/103506
  - Deadline "December 22, 2026 at 12:00 PM PT", $120,000 pool, tracks: Software teams, Business teams, Specialized industries. Solo or team allowed.
  - Bonus awards $1,500 each: Best Rovo Agent, Best MCP App, Best Teamwork Graph Integration, Best Marketplace Published App.
  - Free dev site link given. Official rules, judging criteria and submission requirements NOT in that post. Devpost rules page returned 403 to me. Gap: read the Devpost rules yourself.
- [COMMUNITY, staff reply by AdamMoore, 11 Nov 2026] https://community.developer.atlassian.com/t/codegeist-2026-will-judges-test-sites-have-rovo-enabled-and-is-the-forge-llm-module-available-on-them/103823
  - "Yes judges will be using the same demo sites which include Rovo." "Forge LLM will work as well." "The installation link is site agnostic... Judges will use that to install into their own test sites so you don't need to worry about expiry."
  - Unanswered in thread: whether judging-period LLM calls are billed to the developer; whether judges need an admin step; whether to build a no-Rovo fallback; judging runs through 3 Feb 2027 per the poster (poster's claim, not verified).
  - Answer to your question "do judges have Rovo": yes, via Forge demo sites (staff statement).
- [COMMUNITY, member reports] https://community.developer.atlassian.com/t/rovo-chat-agents-not-available-on-free-developer-site-for-codegeist-2026/103526
  - On the plain free developer site (esp. created with a gmail.com account) Rovo showed as enabled in admin but there was no Chat entry and 0 agents. No Atlassian staff reply in the captured page. Workaround proposed by a member: Forge demo site (`forge site provision`, `forge deploy`, `forge install --demo-site`). Treat as secondary, but it matches the official demo-site docs below.

## 1. Rovo agents on Forge

Modules [OFFICIAL] https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-index/
| Module | Status on page |
|---|---|
| `rovo:agent` | not labelled (effectively GA) |
| `action` | not labelled |
| `rovo:skill` | Preview |
| `rovo:mcp` | Preview |
| `rovo:agentConnector` | not labelled (connects externally hosted agents to Jira) |

`rovo:agent` [OFFICIAL] https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-agent/
- Defined as "configurable AI teammates that integrate into Jira and Confluence workflows."
- Properties: `key`, `name` (max 30 chars), `description`, `icon`, `prompt` (inline or file path; path needs Forge CLI 10.6.0+), `conversationStarters[]`, `actions[]`, `skills[]` (Preview), `followUpPrompt`.
- No prompt size limit stated, but "Long inline `prompt` values are one of the largest contributors to manifest size" (use a resource file).
- Data scope: "app-based Agents only have access to the data in the workspace that the app is installed in." Multi-app access = Preview config.
- Where users meet it (all from the same page):
  1. Chat side panel in Jira and Confluence (Chat button, top nav).
  2. `/ai` toolbar in the Confluence editor and the Jira issue editor.
  3. Automation rules (Jira and Confluence), async, on events or schedules.
  4. Programmatically via the Forge bridge Rovo API, which can open a Rovo chat conversation. [OFFICIAL] https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/rovo/ (search snippet: only agents from the same app can be opened; `isEnabled` reports if Rovo is on for the tenant).
- Safety: "Atlassian performs safety screening on Agents at our sole discretion"; may block deploy or suspend Rovo API use. Must follow the Acceptable Use Policy.
- Status, regions, licensing: the module page states none of these. Rovo data residency is GA in 11 regions [SECONDARY: community.atlassian.com post via search snippet, not opened].

`action` [OFFICIAL] https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-action/
- "An `action` module lets a Rovo Agent perform a specific task, like calling an API or running predefined code."
- Properties: `key`, `name`, `function` (hosted Forge function) or `endpoint` (Forge Remote), `actionVerb` (`GET|CREATE|UPDATE|DELETE|TRIGGER`), `description` (the agent uses it to decide when to call), `inputs` (typed `string|integer|number|boolean`, each with `title`, `required`, `description`).
- Function receives `payload` (the inputs, plus context like `issueKey`/`contentId` on a Jira/Confluence page) and `context` (contains the user's `accountId`).
- Hallucination warning (quote): "Your app should never rely on values passed as inputs to perform critical checks like authorization." Read `accountId` from `context`.
- Return "any string or JSON object, which the Agent will interpret and transform into a natural-language response."
- Limit: "can only handle data up to 5 MB due to a dependency size limit."
- Automation-triggered agents "will not invoke actions with actionVerb" CREATE/UPDATE/DELETE/TRIGGER, so write actions only work in chat/UI invocation.
- Action function timeout 55 s [OFFICIAL limits-invocation, below]. No documented user-confirmation step on the page.
- Wiring example: Jira issue analyst tutorial https://developer.atlassian.com/platform/forge/build-a-jira-issue-analyst-rovo-agent/ (agent lists action keys; each action points at a function).

Billing/licensing [OFFICIAL forge-platform-pricing]: "Rovo billing is managed at the customer organization level"; developers pay only Forge usage (compute, storage, logs) from the actions the agent runs.

Direction of travel [COMMUNITY RFC, proposal not final] https://community.developer.atlassian.com/t/rfc-134-forge-rovo-tools-and-mcp/100683: actions become "tools" when referenced by `rovo:mcp`.

Known bug [COMMUNITY/Jira ticket ROVO-1239]: a Forge agent can vanish if Rovo is activated on a site after the app was installed; redeploy fixes.

## 2. MCP

Two different things:

A. Build an MCP server from a Forge app: the `rovo:mcp` module. [OFFICIAL] https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/
- Status: Preview. Quote: "Rovo MCP is now in Preview, and therefore fully supported." Preview features "may be subject to shorter deprecation windows." Third-party client connection is also Preview.
- Manifest: at most one `rovo:mcp` per app; `key`, `name` (max 30), `tools[]` (action keys, each under 64 chars, max 50).
- Tools "can access only the data in the workspace where the app is installed."
- Consumers: custom agents in Rovo Studio, and third-party MCP-compatible clients (Preview).
- Third-party connection flow (same page):
  1. External exposure is "disabled by default." A site/org admin enables the tools per site: Atlassian Administration > Apps > Sites > your site > Connected apps.
  2. Endpoint `https://mcp.atlassian.com/forge/<appId>` (UUID part of `app.id`).
  3. Add as a remote MCP server in the client.
  4. OAuth 2.1 consent screen; user picks site, reviews scopes and tools, approves.
  5. Calls run with the invoking user's own permissions on that site.
- Deadline: "Starting January 5, 2027, apps that define a `rovo:mcp` module must also define `app.rovo` metadata." Add it now or deploys get blocked.
- Hello world [OFFICIAL] https://developer.atlassian.com/platform/forge/build-a-hello-world-rovo-mcp/: needs Rovo activated on the site, Forge CLI 13.3.0+, `forge module add` choosing Rovo. The tutorial shows only Claude Code as a client: `claude mcp add --transport http <name> <url>` then `/mcp`. It does NOT give Cursor or ChatGPT steps ("exact steps and screens vary depending on the client"). Any remote-HTTP-MCP client with OAuth should work in principle; not verified for Cursor/ChatGPT/Claude.ai.
- Also see https://developer.atlassian.com/platform/forge/read-jira-issues-with-a-rovo-mcp-tool/ (not opened).

B. The "Forge MCP server" (dev tooling, not what you ship). [OFFICIAL via search] https://developer.atlassian.com/platform/forge/forge-mcp/ : hosted MCP giving coding agents Forge docs, module catalogs, manifest references. Announced GA on the community forum [COMMUNITY]. Does not build or deploy apps. Useful for Claude Code while building. Also an "Atlassian Forge Skills" plugin exists [SECONDARY: claude.com/plugins/atlassian-forge-skills, cursor.com marketplace].

Not covered: Atlassian's own first-party Atlassian Remote MCP server (separate product; a Team '26 Europe blog exists https://www.atlassian.com/blog/company-news/team26-europe-atlassian-mcp, not opened).

## 3. Teamwork Graph

[OFFICIAL] https://developer.atlassian.com/platform/forge/call-the-teamwork-graph-api/ and https://developer.atlassian.com/platform/teamwork-graph/api-reference/overview/
- Status: Preview. "The Teamwork Graph API is available through Forge's Preview release phase." Schemas may change; breaking changes need a minimum "1-month deprecation notice." "Preview features are available to all users and receive the same level of support as generally available features."
- Changelog [OFFICIAL] https://developer.atlassian.com/platform/teamwork-graph/changelog/ : 15 Oct 2026 consumption API moves to Preview, adds curated queries, persisted Cypher queries, scopes `read:graph:<object>:<product>`; objects covered include Jira work items, Confluence content, Loom videos and meetings, external development artifacts, Goals, Teams. 6 Aug 2026 callable from UI Kit/Custom UI frontends (then EAP).
- DOC CONFLICT: the changelog/Forge page say Preview; some older object-type pages (search snippet) still say EAP enrollment is needed; a community post says an "App not allowlisted" error is still documented [SECONDARY]. Treat as: should work without enrollment, verify early with the `echo` query.
- Shape: GraphQL API. Data = objects + relationships across Atlassian products and "connected external tools." New apps must use curated queries or persisted Cypher queries; raw `cypherQuery` "is unavailable to new apps."
- How to call:
  - Backend: `api.asUser().requestTeamworkGraph(query, variables, null, null, headers)` from `@forge/api`.
  - Frontend: `requestTeamworkGraph(query, variables)` from `@forge/bridge`, always as the current user.
  - Connectivity check: `query { echo(myString: "Hello World!") }`.
  - Scopes: one `read:graph:<object>:<product>` per object type read, including intermediate objects. Example: `read:graph:user:atlassian`, `read:graph:team:atlassian`. Org admin must grant. Propagation "about a minute."
- Silent failure: missing scopes do not error; "queries succeed but omit unreadable data." Empty result = check scopes, ARI, relationship type.
- `asApp`: not documented on the Forge page. [COMMUNITY] thread "Calling the API asApp" (https://community.developer.atlassian.com/t/teamwork-graph-calling-the-api-asapp/103402) says unresolved. Design for `asUser`. Consequence: Rovo action functions have the invoking user in context, so this works; scheduled triggers do not.
- Limitations [OFFICIAL] https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/ : Forge apps only (not Connect); API only for apps installed into Jira or Confluence; installing apps with TG scopes needs org administrator; connectors currently Jira-only; Runs on Atlassian recommended.
- Connectors: Atlassian offers "100 out-of-the-box connectors"; custom ones via the Forge Teamwork Graph connector module (https://developer.atlassian.com/platform/teamwork-graph/ways-to-integrate/). Orchestration for connectors: 15-min execution with `timeoutSeconds: 900` (changelog 17 Jun 2026, status not labelled).
- Free dev site availability: not stated in docs. You are admin of your own dev site, so scopes are grantable. A community post in Oct 2026 reportedly says no allowlisting was needed [SECONDARY]. The "must only install in test organizations" claim from a search summary was NOT confirmed on the pages I opened.

## 4. Forge basics that constrain design

Dev sites
- Free developer site: https://go.atlassian.com/cloud-dev (per community post; Codegeist post gave a bit.ly link). You are admin. Rovo may be missing here (see section 0).
- Demo site [OFFICIAL] https://developer.atlassian.com/platform/forge/provision-a-demo-development-site/ : `forge site provision`; "enterprise editions of Jira, Confluence, Jira Service Management, and Rovo" with seeded data; one active site per developer; 90 days by default; install with `forge install --demo-site`; pool "can temporarily reach capacity", retry or fall back to a normal dev site. Provision it today if you have not.

Runtime limits [OFFICIAL] https://developer.atlassian.com/platform/forge/limits-invocation/
- Timeouts: web trigger, action, `rovo:agentConnector` 55 s; async events and scheduled triggers default 55 s, up to 900 s via `timeoutSeconds`; UI-module Remote invocations 25 s.
- Memory: default 512 MB, max 1,024 MB (`memoryMB`).
- Payload: invocation 5 MB; front-end invocation request 500 KB, response 5 MB.
- Rate: 1,200 user-led invocations/min/user; 7,000/min and 300/s per install; egress requests 50,000/min per app.
- Triggers [OFFICIAL] https://developer.atlassian.com/platform/forge/limits-scheduled-trigger/ : max 5 scheduled trigger modules per app, only 1 with `fiveMinute` interval. Web trigger rate limits are on https://developer.atlassian.com/platform/forge/limits-web-trigger/ (not opened).

Storage
- KVS/Custom entities [OFFICIAL] limits-kvs-ce: 240 KiB per value, 500-char keys, 1,000 req/s per install, 4,000 reads and 4,000 writes per minute per install (10 KB units).
- Forge SQL [OFFICIAL] limits-sql: 1 GiB prod / 256 MiB staging / 128 MiB dev per install; 200 tables; 150 DML/s, 25 DDL/min; 62.5 s total execution per minute; 6 MiB rows; query timeouts 5 s SELECT, 10 s writes, 20 s DDL. GA status not stated on that page; not available in Government Cloud.

Egress and Runs on Atlassian [OFFICIAL] https://developer.atlassian.com/platform/forge/runs-on-atlassian/
- Needs: Atlassian-hosted compute and storage only, data residency parity, customer egress controls. "Your app must not egress data, with the exception of egress for analytics purposes." Badge is detected automatically; check with the Forge CLI eligibility check and the manifest egress permissions.
- Forge LLMs keep an app badged Runs on Atlassian [OFFICIAL forge-llms-api page]. Teamwork Graph also recommends Runs on Atlassian.
- Implication: calling any external API (including your own backend or non-Atlassian LLM) means declared egress and loses the badge; not forbidden for Codegeist.

UI
- UI Kit = declarative prebuilt components; Custom UI = your own HTML/CSS/JS bundle. Newer UI Kit has a Frame component to embed Custom UI [SECONDARY/OFFICIAL blog via search snippet: https://www.atlassian.com/blog/developer/meet-the-new-forge-ui-more-features-flexible-experience]. Rovo agents themselves need no UI; they appear in Rovo chat.
- Custom UI limits (bundle counts) at https://developer.atlassian.com/platform/forge/limits-resource/ (not opened).

Forge LLMs API
- Status: GA, announced 29 Jul 2026 [OFFICIAL] https://www.atlassian.com/blog/development/forge-llms-api-is-now-ga-heres-how-you-can-build-ai-native-apps-on-atlassian ("now generally available for all developers"). Runs on Amazon Bedrock inside Forge; "doesn't require data egress."
- Models [OFFICIAL] https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-models/ : Claude only. Active IDs listed: claude-haiku-4-5-20251001, claude-haiku-5-5, claude-sonnet-4-6, claude-sonnet-5, claude-sonnet-5-5, claude-opus-4-6, -4-7, -4-8, claude-opus-5, claude-opus-5-5 (claude-sonnet-4-5-20250929 deprecated). Text only. Some models reject `temperature`/`top_p`; omit both. Use `list()` in the SDK for the live set.
- Pricing [OFFICIAL] https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api-pricing/ (USD per 1M tokens, input/output): Opus 5.5 $4/$20; Opus 5/4.8/4.7/4.6 $5/$25; Sonnet 5.5 and 5 $2/$10; Sonnet 4.6 $3/$15; Haiku 5.5 $0.50/$2.50; Haiku 4.5 $1/$5. "The Forge LLMs API does not include a free monthly usage quota."
- Limits [OFFICIAL] https://developer.atlassian.com/platform/forge/limits-llm/ : per app installation 100 requests/min and 500,000 tokens/min per model; context Haiku 200K in/64K out, Sonnet and Opus 1M in/128K out; inference time 5 min when using async events with timeout >= 5 min.
- Usage [OFFICIAL api-reference]: `llm` module in manifest (`modules.llm: [{key, model: [claude]}]`), `import { chat, stream, list } from "@forge/llm"`, supports `tools`/`tool_choice` (function calling). Adding the module is a major version upgrade needing admin approval on existing installs. Requests go through the same moderation as Atlassian first-party AI.
- Who pays during judging: unanswered. Billing lands on the app (developer) per Forge pricing; whether judge usage is exempt is not documented. Budget it: at Sonnet 5.5 rates, a 20K-in/2K-out call is about $0.06.

Pricing for developers [OFFICIAL] https://developer.atlassian.com/platform/forge/forge-platform-pricing/
- Per app per month free allowance: 200,000 GB-seconds functions; 0.1 GB KVS reads and writes; 1 GB logs; SQL 1 h compute, 100k requests, 730 GB-hours stored; LLM none.
- "Billing starts on January 1, 2026." Usage is measured across production, staging, development. Sandbox exemption: first five sandboxes per production site from 4 Apr 2026. Free developer sites not separately addressed. Practical: a hackathon app will sit inside the free allowances except LLM tokens.

`forge tunnel` [OFFICIAL] https://developer.atlassian.com/platform/forge/tunneling/
- Works for non-UI functions, UI Kit and Custom UI (Chrome/Firefox only). Manifest changes still need `forge deploy`. Match Node.js (currently 20). Tunnelled output not in `forge logs`. Resolvers do not time out under the tunnel, so timeouts differ from production. Needs outbound access to Cloudflare. `--local-storage` (EAP) mocks KVS/SQL.
- Rovo actions and scheduled triggers are not mentioned on the page; I could not confirm tunnel support for them. Assumption: test Rovo actions by deploying to development.

## 5. Marketplace publishing

Steps [OFFICIAL] https://developer.atlassian.com/platform/marketplace/listing-forge-apps
1. Enable sharing in the developer console.
2. Publish the developer space.
3. Paid only: `app.licensing.enabled: true`, `forge deploy -e production`; production install blocked until listing approved. Free apps have no licence object.
4. Submit; be ready to justify every scope and list remote hosts, data sent, why.
- Needs: Privacy and Security tab, privacy policy, end-user terms (DPA if a processor), personal-data (GDPR) handling per Forge user privacy guidelines.
- Approval guidelines [OFFICIAL] https://developer.atlassian.com/platform/marketplace/app-approval-guidelines/ : "Approvals typically take 10-15 business days"; chronological queue; Platinum/Gold/Silver partners expedited. Prerequisites: Privacy & security tab ticket approved, Partner verification ticket, no open security vulnerability tickets, partner contact registered in Developer Community, accept Marketplace Partner Agreement. Free apps: marketing assets optional. Basic auth not acceptable in public apps.
- Conflicting timelines: listing page says aim for decision within one week; another page 5-10 business days to start review [SECONDARY via search snippet]. Community reports of Forge apps pending 10+ business days, weeks, even months [COMMUNITY: https://community.developer.atlassian.com/t/two-forge-apps-pending-marketplace-review-for-10-business-days/99363, https://community.developer.atlassian.com/t/two-forge-apps-stuck-in-marketplace-review-for-months-no-feedback-provided/99096]. Anecdotes.
- No separate fast track for free apps found.
- Bug bounty is mandatory only for Cloud Fortified / Atlassian Enterprise Certified badges (https://www.atlassian.com/trust/marketplace), not for basic listing, per the pages I read; the approval-guidelines page does not mention it. Cloud Fortified has stopped accepting new submissions, replaced by AEC [COMMUNITY post, secondary]. Skip both.
- Side effect that matters: once listed, you "won't be able to distribute the app via the developer console" install link. Judges install via that link. So listing could break the judge flow unless you keep an unlicensed copy/version for the link.

Timeline arithmetic (today 30 Nov; deadline 22 Dec noon PT): about 15 business days, minus any holiday slack. Developer space, privacy tab, partner verification must all clear first, then 10-15 business days of review. Best case it lands around the deadline; realistic case it does not. Submitting by about 3 Dec is the only way to have a reasonable chance, and that competes with the build. The $1,500 Best Marketplace Published App bonus almost certainly needs a live listing, but the exact rule (live vs submitted) is not in the sources I could read; check the Devpost rules.

## Gaps / unverified
- Codegeist 2026 official rules and judging criteria (Devpost 403).
- Whether Teamwork Graph works on the free developer site without enrolment; whether `asApp` works.
- Whether `forge tunnel` supports Rovo actions.
- Who pays for LLM calls during judging.
- Bonus-award rule on Marketplace (published vs submitted).
- Cursor/ChatGPT/Claude.ai connection to `rovo:mcp` (only Claude Code shown in docs).
- Fetch tool returned summaries; a few items marked "search snippet" came only from WebSearch summaries.
