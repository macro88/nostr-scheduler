# Agent notes

## Human operator UX

For sign-in, pairing, and other flows a person runs, prefer the better human path. Example: show a Nostr Connect QR for Amber to scan; do not lead with the laptop camera scanning Amber. See `.cursor/rules/human-operator-ux.mdc`.

## No AI attribution

Public commits, pull requests, and issues must show only the human contributor.

- Author and committer: the human (for this repo, `macro88 <88macro@proton.me>`)
- Never add `Co-authored-by` for Cursor, Claude, Codex, Grok, Copilot, ChatGPT, or any other model or agent
- Never name those tools (or “AI” / “LLM” / “agent”) in commit messages, PR titles/bodies, issues, or review comments
- Never attach tool badges or agent footer links to PRs or issues

Contributors are responsible for the work, not the tools they used.
