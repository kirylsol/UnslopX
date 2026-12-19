# Unslop

Unslop is a Chrome extension that cleans up your X home feed and the replies on posts you open. It can dim or hide what you don't want to see, highlight what is worth reading, or do both at once. Describe what you'd like to skip in plain English, for example:

> Tweets that hype an AI product without saying what it does or showing how it works.

Start with the built-in filters for engagement bait, doom, nothingburgers and rage politics, or write your own. Unslop can also filter promoted posts without a model. It never mutes accounts, blocks people or changes your X settings.

| Dim | Highlight | Hide and highlight |
| --- | --- | --- |
| ![A faded post labelled Slop with its score, above a normal post](docs/dim.png) | ![A useful post marked in green and labelled Makes my life better](docs/highlight.png) | ![A post marked in green, above three filtered posts collapsed into narrow bars](docs/hide.png) |

*Screenshots of a real X feed, with most names and profile pictures covered.*

## Install

You need Chrome 138 or later on a computer. No coding is required.

1. Download `unslop-…-chrome.zip` from the [latest release](https://github.com/kirylsol/UnslopX/releases/latest) and unzip it. Keep the folder, because Chrome runs the extension from there.
2. Open `chrome://extensions` and turn on **Developer mode** in the top right corner.
3. Click **Load unpacked** and select the unzipped folder, the one that contains `manifest.json`. The Unslop settings open.
4. Choose a model, enter its details and click **Connect and test**. This sends a sample tweet and your active filters. Your feed uses the model only after a successful test.
5. Open or reload [your X home feed](https://x.com/home).

To see the controls, click the puzzle icon in Chrome's toolbar and pin Unslop. Its popup pauses filtering, turns filters on and off, switches between Off, Dim and Hide, and turns on Highlight.

**To update**, download the new ZIP, replace the contents of the same folder, then click the reload icon on the Unslop card in `chrome://extensions`. Chrome doesn't update it for you. If you use a different folder, Chrome treats it as a new extension and you lose your settings.

To build from source, see [Development](#development).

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

Cloud providers may charge for tests, retries and scoring. Images make up most of the cost of a request. Turn off **Let the model see images** in settings to spend less. The popup shows what each model cost today. This is an estimate from the tokens your provider reports, at standard prices without discounts. For services that don't report a cost, it shows tokens. Your provider's billing page has the exact amount. Set a spending limit with your provider. The number of calls depends on the backend, feed activity and cache hits.

## Tune your feed

- **Dim** fades matching posts and labels them with the filter name and score. Click a faded post to reveal it.
- **Hide** collapses matches to a clickable bar. You can turn the bar off in settings to remove matches completely.
- **Off** filters nothing, not even promoted posts. Use it with Highlight to see everything with the best posts marked.
- **Highlight the best** marks posts that match your **Highlights**, a separate list that starts with "Learn something new" and "Makes my life better". It works alongside Off, Dim or Hide, and one request scores both lists. A post that matches a filter and a highlight stays visible and is highlighted. Promoted posts are never highlighted.
- **Strictness** controls the minimum score to match. For filters, low uses 0.8, medium uses 0.6 and high uses 0.4, so higher strictness filters more. For highlights, low uses 0.6, medium uses 0.75 and high uses 0.9, so higher strictness highlights less.
- **Wrong** restores a post, or removes its highlight, and adds it to **Wrong calls**. Review those examples to refine your descriptions. Clearing the list lets those posts be filtered or highlighted again.
- **Always show** exempts the listed handles from filtering when the author can be identified. They can still be highlighted, and are scored only for that.

## Privacy and permissions

Unslop has no server or telemetry. Its content script runs on `x.com` so it can follow navigation between pages. It scores posts on the home feed, and replies when you open a post. It never filters the opened post, the posts above it or its author's own replies. Other pages, such as profiles and search, are left alone. It reads the text, image descriptions and media links of those posts.

With a remote model, your provider receives the active filter and highlight names and descriptions, author handles, tweet text, quoted text and available image descriptions. Unless you turn off **Let the model see images**, it also receives the photos and one frame of each video, including those in quoted posts. The extension downloads them again from X's image server without your X cookies, and shrinks them first. The on-device model gets text only. For replies, it also receives the text of the opened post. This can include private posts you can see. Check the provider's data policy before connecting. On-device scoring runs in Chrome. If you use a local server, its own configuration determines whether it forwards requests.

Chrome grants host access for Anthropic and Jev. Custom endpoints request site access when you connect. The extension stores settings and keys in local Chrome extension storage restricted to trusted extension contexts. Keys are not encrypted by Unslop. **Forget connection** removes the selected provider's saved settings and, for a custom endpoint, its site access. Revoke keys at the provider if needed.

Scores expire after seven days and stale entries are cleaned up at browser startup. The popup counts unique tweet IDs and adds up model costs for the current day. Up to 500 posts marked **Wrong** are kept locally until cleared or displaced. Exported JSON contains tweet text and handles. Keep it private.

## Limits and failures

X can change its page structure. The model may miss posts or make mistakes. It sees one frame of a video and hears no sound, and it gets only the start of a post that X cuts off with "Show more". Jev calls its image support experimental. If a model rejects images, Unslop sends text only and tells the model that media is missing. Hide mode blurs posts for up to eight seconds while waiting. Unscored posts remain visible. Check the popup for errors.

Transient failures and partially scored batches can retry missing posts twice per tab, after 30 and 60 seconds. A permanent error or a reply with no usable scores stops automatic retries for those posts. Reloading the tab or changing the scoring configuration starts a new attempt. Pausing clears queued work. Requests already sent cannot be recalled.

## Development

Use Node.js 24 and npm 11. The supported Node.js ranges are 22.12+ in the 22.x line, 24.x and 26+. Run `npm ci` in a fresh checkout.

```sh
npm run dev        # build and reload on change
npm run typecheck  # generate WXT types and check TypeScript
npm test           # unit tests
npm run smoke      # temporary Chrome profile with synthetic data
npm run zip        # build the extension and package licenses
```

`npm run build` puts the extension in `.output/chrome-mv3`. Load that folder in `chrome://extensions`.

[Contributing](CONTRIBUTING.md) covers tests and fixtures. See [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

[MIT](LICENSE). The Chrome ZIP includes third-party notices and license texts.
