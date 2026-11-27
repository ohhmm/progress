# Progress

A shared Kanban task tracker on Cloudflare Workers. Tasks persist in a SQLite-backed Durable Object shared by visitors to the board.

## Run

Install Node.js 22 or newer, then run:

```sh
npm ci
printf 'BOARD_PASSWORD=local-sync-test\n' > .dev.vars
npm run dev -- --local-protocol https
```

Open the displayed URL in Chrome, Edge, Firefox, or Safari. Choose **Open editor** and enter the board password from `.dev.vars` when prompted.

With the local HTTPS Worker running, run `npm run test:browser`.

## Deploy

Connect Wrangler to your Cloudflare account before deploying.

```sh
npx wrangler secret put BOARD_PASSWORD
npm run deploy
```

The Worker name is `taskflow`. Deployment creates its durable board storage and packages the browser assets. The public landing page at `/` links to the source and accepts $100 deployment requests through GitHub Issues. The editor at `/board` and the task API require the configured board password. Use the same HTTPS deployment URL on every device.

See [Board access use cases](doc/use-cases/board-access.md) for editors, viewers, and API clients.

### Configure viewer access

On the Progress custom hostname, create a Cloudflare Access self-hosted application for `/view`. Allow viewers to use an identity provider such as GitHub or Google.

Set `VIEWER_ACCESS_ISSUER` to your Access team URL (for example, `https://your-team.cloudflareaccess.com`) and `VIEWER_ACCESS_AUD` to the application's audience tag in the Worker environment. Keep the landing page, editor, and task API outside the viewer Access application.

## Synchronization

Task changes save to the server and appear on other devices within three seconds, or when the page regains focus. The save indicator confirms successful server writes and shows connection failures. Unsent changes persist in browser storage and retry automatically.

Existing browser tasks migrate on first connection. Server values take precedence when another device already migrated the same task. The original local snapshot is retained under `taskflow:legacy:v1` in localStorage. Deleted tasks stay deleted when a stale device reconnects.

## Test synchronization

With `npm run dev` running:

```sh
npm run test:sync
```

These tests use isolated client storage against the local Worker for cross-device moves, concurrent edits, offline recovery, retries, and deletion protection.

For desktop Chromium and iPhone WebKit verification:

```sh
npx playwright install chromium webkit
npm run test:browser
```

## Test with Safari WebDriver

Close Safari, then:

```sh
npm run dev -- --port 8123 &
safaridriver -p 4444 &
BASE=http://taskflow:local-sync-test@127.0.0.1:8123/index.html python3 -m tests.browser.smoke
BASE=http://taskflow:local-sync-test@127.0.0.1:8123/index.html python3 -m tests.browser.journey
```

## Features

- create, edit, and delete tasks
- three statuses: Backlog, Doing, Done
- priority, due date, tag, and notes
- shared durable persistence, automatic cross-device updates, and offline retry
- search, filtering, sorting, and project statistics
- JSON textarea import/export
- drag and drop between columns
- keyboard shortcuts: `/` focus search, `N` new task, `Esc` close modal

### Configure My Ideas with passkeys

Enable Zero Trust on the Cloudflare account. Create a separate Cloudflare Access self-hosted application for `/my-ideas` on the Worker's `workers.dev` or custom hostname. Allow the people who should have a private ideas page. Enable the Passkeys identity provider and an existing identity provider for first-time identity verification and enrollment. Returning users can choose their saved passkey or reuse an active Access session.

Set `IDEAS_ACCESS_ISSUER` to the Access team URL and `IDEAS_ACCESS_AUD` to the My Ideas application's audience tag. Set both values for each deployment where the feature should appear. The landing page then offers **My Ideas**. Users can add, edit, and delete their own ideas there. Progress uses the verified Access account ID for storage and displays the account email. The shared board has its own storage.

[Protect a Worker path](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#protect-a-specific-hostname-custom-domain-or-path) · [Cloudflare Access passkey setup](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/passkeys/)
