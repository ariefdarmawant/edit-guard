# Edit Guard privacy policy

Last updated: 1 December 2026

Edit Guard is an Atlassian Forge app for Confluence, made by Arief (Pixel8Labs). This page says what it stores, why, and for how long.

## Where data lives

Edit Guard runs on Atlassian's platform. It makes no calls outside Atlassian and sends nothing to us or to anyone else. Its records are kept in Forge storage, which Atlassian holds in the same location as your Confluence site. We cannot see your pages or Edit Guard's records.

## What Edit Guard stores

- **Flagged edits.** For each edit it flags: the page and space ids, version numbers, the account id of the editor, counts of what was removed, the titles of removed sections and a short excerpt of removed text (up to 200 characters). The excerpt and titles are cleared when someone restores, keeps or dismisses the edit. Each record is deleted 90 days after the edit.
- **Agent proposals.** When an AI agent's destructive change is held for a person to approve: the page id, the account id of the person who ran the agent, the agent's stated reason, the proposed page body, a short preview of its text (up to 1,500 characters), and what it would remove. The body is deleted after 7 days. The removed text and preview are cleared when the proposal is approved, declined or closed. Each record is deleted 14 days after it was made.
- **Actions and settings.** Who restored, kept, dismissed, approved or declined, and when (account id and time). Space and site settings, with the account id of the person who last changed them.

Account ids are Atlassian's opaque user ids. Edit Guard does not store names, email addresses or profile data. Page text it shows is read from Confluence with the viewer's own permissions.

## What Edit Guard writes to your site

Page versions (restores and approved changes) and page comments that mention the editor. These are ordinary Confluence content: they stay after an uninstall until someone deletes them.

## Uninstall

Edit Guard's records are removed under Atlassian's rules for Forge apps: soft deleted on uninstall and then deleted after Atlassian's retention period. See Atlassian's Forge documentation for the current terms.

## Contact

Questions or requests: tinkers@pixel8labs.com
