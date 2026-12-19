import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'src',
  publicDir: 'public',
  hooks: {
    'build:publicAssets'(wxt, files) {
      const root = wxt.config.root;
      const license = (name: string) => readFileSync(resolve(root, 'node_modules', name), 'utf8').trim();
      // Two npm packages omit their upstream MIT notices.
      // https://github.com/wxt-dev/wxt/blob/main/LICENSE
      // https://github.com/standard-webhooks/standard-webhooks/blob/main/libraries/javascript/LICENSE
      const mit = license('@wxt-dev/browser/LICENSE');
      const notices = [
        ['wxt and @wxt-dev/browser', mit],
        ['standardwebhooks', mit.replace('2023 Aaron', '2023 Standard Webhooks')],
        ['@anthropic-ai/sdk', license('@anthropic-ai/sdk/LICENSE'), license('@anthropic-ai/sdk/LICENSE-MIT')],
        ['@opentelemetry/api', license('@opentelemetry/api/LICENSE')],
        ['@stablelib/base64', license('@stablelib/base64/LICENSE')],
        ['fast-sha256', license('fast-sha256/LICENSE')],
      ];
      files.push(
        { relativeDest: 'LICENSE.txt', absoluteSrc: resolve(root, 'LICENSE') },
        { relativeDest: 'THIRD-PARTY-NOTICES.txt', contents: notices.map((n) => n.join('\n\n')).join('\n\n---\n\n') },
      );
    },
  },
  manifest: {
    name: 'Unslop',
    description: "Hide or dim tweets you don't want to see and highlight the useful ones, using filters written in plain English.",
    minimum_chrome_version: '138',
    permissions: ['storage'],
    host_permissions: ['https://api.anthropic.com/*', 'https://api.typesafe.ai/*'],
    // Requested one origin at a time, only when you save an OpenAI-compatible endpoint.
    optional_host_permissions: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*', 'http://[::1]/*'],
  },
});
