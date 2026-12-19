# Reporting security issues

Please keep suspected vulnerabilities, credentials and private feed data out of public issues and pull requests.

Use **Security → Report a vulnerability** on the GitHub repository if available. If private reporting is unavailable, open a public issue asking for a private reporting channel. Leave out the vulnerability details until a maintainer responds privately.

In the private report, include the extension version, Chrome version, operating system, affected feature, expected and observed behavior, and steps to reproduce using synthetic data. Replace tokens, API keys, account handles, private endpoints and tweet text with placeholders. Do not attach an exported Wrong calls list or browser profile.

If you think a key was exposed, revoke it at your provider immediately, review its usage, and create a replacement with a spending limit. **Forget connection** removes the local settings for that provider and its custom site access. It cannot revoke a key at the provider.

## Privacy boundaries

- Feed scripts receive display settings, active filter and highlight names and strictness, allowed handles, and IDs of posts marked Wrong. Chrome local extension storage is restricted to trusted extension contexts.
- The extension worker downloads tweet images only from `https://pbs.twimg.com`, without cookies, and sends them only to the selected provider.
- The extension worker sends scoring requests. Remote endpoints must use HTTPS. HTTP is allowed only on loopback.
- A connection test sends the active filters and an invented tweet to the selected provider. Switching providers takes effect only after the test succeeds.
- Turning Unslop off discards queued feed requests. Requests already sent to a provider cannot be recalled.
- Model output is untrusted. It can affect how posts appear, and must never be executed as code or rendered as HTML.
