# Contributing to Unslop

Use Chrome 138 or newer and Node.js 24. Run `npm ci` and `npm run dev` to start a development build.

Before submitting a change, run the following from the project root.

```sh
npm run typecheck
npm test
npm run smoke
npm run zip
```

The smoke suite launches an isolated Chrome profile. It intercepts X requests with an invented feed, uses two loopback model servers and simulates the browser permission dialog. It needs no X login or API key. Set `HEADFUL=1` to watch it run. Set `SHOTS` to an existing directory to capture screenshots.

- For markup changes, update [the selectors](src/lib/selectors.ts) and [the synthetic fixture](tests/fixtures/home.html). Include both supported layouts when relevant.
- For a new provider, document its data flow, permissions and costs. Add mocked tests for success and failure. Keep secrets out of content scripts, page markup, errors and fixtures.
- For dependency updates, commit the lockfile and check the bundled licenses in [the build configuration](wxt.config.ts).
- Describe the behavior you changed and the checks you ran. Use synthetic examples. In screenshots of a real feed, cover names, handles and profile pictures.

See [SECURITY.md](SECURITY.md) for private vulnerability reporting.
