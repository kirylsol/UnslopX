# Unslop

Unslop is a Chrome extension that dims or hides posts on your X home feed. Describe what you'd like to skip in plain English, for example:

> Tweets that hype an AI product without saying what it does or showing how it works.

Start with the built-in filters for engagement bait, doom, nothingburgers and rage politics, or write your own. Unslop can also filter promoted posts without a model. It never mutes accounts, blocks people or changes your X settings.

| Dim | Hide |
| --- | --- |
| ![Dimmed posts with filter names and scores](docs/dim.png) | ![Filtered posts collapsed into narrow bars](docs/hide.png) |

*Chrome screenshots of the same synthetic feed, scored by a local test server.*

## Install

Use desktop Chrome 138 or later.

1. Extract the Chrome release ZIP into a folder you'll keep. To build from source instead, use Node.js 24 and run `npm ci` followed by `npm run build`. The extension will be in `.output/chrome-mv3`.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the folder containing `manifest.json`.
3. On the settings page, choose a model and click **Connect and test**. This sends a sample tweet and your active filters. A successful test saves the connection and activates it. Until then, the previous connection stays active.
4. Open or reload [your X home feed](https://x.com/home). Use the toolbar popup to pause filtering, toggle filters or switch between Dim and Hide.

Upgrading from a pre-release build? Reconnect any OpenAI-compatible endpoint and re-enter its key. Older settings didn't associate the key with a confirmed origin.

## Choose a model

| Option | What you need | How it works |
| --- | --- | --- |
| **Anthropic** (default) | [API key](https://platform.claude.com/settings/keys) | Uses Claude Haiku 5.5 by default. |
| **Jev** | [TypeSafe API key](https://console.typesafe.ai/keys) | Scores each tweet in a separate request. |
| **OpenAI-compatible** | Base URL, model name and optional key | Works with Chat Completions endpoints, including local servers. |
| **On-device** | A supported desktop with enough free space for [Chrome's built-in model](https://developer.chrome.com/docs/ai/prompt-api) | Uses Gemini Nano in Chrome. Download it in settings if prompted. |

For OpenAI-compatible providers, enter the base URL, such as `https://api.openai.com/v1` or `http://localhost:11434/v1`. Unslop appends `/chat/completions`. Remote servers require HTTPS. Changing the scheme, host or port clears the key field. Use the final endpoint URL because redirects are blocked.

If Ollama rejects the extension origin, copy the Unslop ID from `chrome://extensions` and replace `YOUR_EXTENSION_ID` below before starting Ollama.

```sh
OLLAMA_ORIGINS='chrome-extension://YOUR_EXTENSION_ID' ollama serve
```

Cloud providers may charge for tests, retries and scoring. Set a spending limit with your provider. The number of calls depends on the backend, feed activity and cache hits.

## Tune your feed

- **Dim** fades matching posts and labels them with the filter name and score. Click a faded post to reveal it.
- **Hide** collapses matches to a clickable bar. You can turn the bar off in settings to remove matches completely.
- **Strictness** controls the minimum score to match. Low uses 0.8, medium uses 0.6 and high uses 0.4.
- **Wrong** restores a post and adds it to **Wrong calls**. Review those examples to refine your descriptions. Clearing the list lets those posts be filtered again.
- **Always show** exempts the listed handles from filtering and scoring when the author can be identified.

## Privacy and permissions

Unslop has no server or telemetry. Its content script runs on `x.com` so it can follow navigation into and out of `/home`. It scores posts on the home feed only. It reads text and image descriptions, without downloading media for analysis.

With a remote model, your provider receives active filter names and descriptions, author handles, tweet text, quoted text and available image descriptions. This can include private posts you can see. Check the provider's data policy before connecting. On-device scoring runs in Chrome. If you use a local server, its own configuration determines whether it forwards requests.

Chrome grants host access for Anthropic and Jev. Custom endpoints request site access when you connect. The extension stores settings and keys in local Chrome extension storage restricted to trusted extension contexts. Keys are not encrypted by Unslop. **Forget connection** removes the selected provider's saved settings. Revoke keys at the provider if needed.

Scores expire after seven days and stale entries are cleaned up at browser startup. The popup counts unique tweet IDs for the current day. Up to 500 posts marked **Wrong** are kept locally until cleared or displaced. Exported JSON contains tweet text and handles. Keep it private.

## Limits and failures

X can change its page structure. The model may miss posts or make mistakes. Hide mode blurs posts for up to eight seconds while waiting. Unscored posts remain visible. Check the popup for errors.

Transient failures and partially scored batches can retry missing posts twice per tab, after 30 and 60 seconds. An empty result or permanent error stops automatic retries for those posts. Reloading the tab or changing the scoring configuration starts a new attempt. Pausing clears queued work. Requests already sent cannot be recalled.

## Development

Use Node.js 24 and npm 11. The supported Node.js ranges are 22.12+ in the 22.x line, 24.x and 26+. Run `npm ci` in a fresh checkout.

```sh
npm run dev        # build and reload on change
npm run typecheck  # generate WXT types and check TypeScript
npm test           # unit tests
npm run smoke      # temporary Chrome profile with synthetic data
npm run zip        # build the extension and package licenses
```

[Contributing](CONTRIBUTING.md) covers tests and fixtures. See [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

[MIT](LICENSE). The Chrome ZIP includes third-party notices and license texts.
