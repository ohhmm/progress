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

Connect Wrangler to your Cloudflare account before deploying. Run the deployment script with Bash (Git Bash on Windows).

```sh
./deploy.sh --dry-run          # Preview staging
./deploy.sh                    # Deploy staging (taskflow-staging)
./deploy.sh production --dry-run
./deploy.sh production         # Deploy production (taskflow)
```

The script uses Node.js from PATH or the default nvm runtime, installs missing deployment dependencies with `npm ci`, and runs the save-status tests before building and deploying. Configure `BOARD_PASSWORD` separately for each Worker with `npx wrangler secret put BOARD_PASSWORD --name taskflow-staging` or `npx wrangler secret put BOARD_PASSWORD --name taskflow`.

Deployment creates its durable board storage and packages the browser assets. The public landing page at `/` links to the source and accepts $100 deployment requests through GitHub Issues. The editor at `/board` and the task API require the configured board password. Use the same HTTPS deployment URL on every device.

See [Board access use cases](doc/use-cases/board-access.md) for editors, viewers, and API clients.

### Cloudflare CLI

Use `./cf.sh` (Bash or Git Bash on Windows) for Cloudflare account and API commands. It reuses `cf` from PATH, loads the default nvm runtime when Node.js or npm is missing, and installs the CLI globally with npm when needed. Arguments, the caller's working directory, output, and exit status are preserved; installation messages go to stderr.

```sh
./cf.sh --version
./cf.sh auth login
./cf.sh cli search "list workers"
npm run test:cf
```

Authentication is explicit: approve `auth login` in the browser, or set `CLOUDFLARE_API_TOKEN` for unattended use. Keep using `./deploy.sh` for this Wrangler-configured project's deployments; `cf dev`, `cf build`, and `cf deploy` require migration first.

### Configure viewer access

On the Progress custom hostname, create a Cloudflare Access self-hosted application for `/view`. Allow viewers to use an identity provider such as GitHub or Google.

Set `VIEWER_ACCESS_ISSUER` to your Access team URL (for example, `https://your-team.cloudflareaccess.com`) and `VIEWER_ACCESS_AUD` to the application's audience tag in the Worker environment. Keep the landing page, editor, and task API outside the viewer Access application.

## Pull requests

Commit the intended changes on a clean feature branch with one commit above `origin/main`, then run:

```sh
./pr.sh          # Open or reuse the branch's PR and watch its checks
./pr.sh --draft  # Open a new PR as a draft
```

The script uses `gh.sh`, requires GitHub authentication, synchronizes with the remote and `origin/main`, and pushes without force. It leaves staging and committing to you, reuses your existing open PR, and verifies its revision and checks. A failed check or push returns an error for inspection.

## Synchronization

Task changes save to the server and appear on other devices within three seconds, or when the page regains focus. Saving stays quiet for the first 500 ms; longer saves show “Saving...” until complete. Connection failures remain visible. Unsent changes persist in browser storage and retry automatically.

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
- three statuses: Initiating, Doing, Done
- priority, due date, tag, and notes
- shared durable persistence, automatic cross-device updates, and offline retry
- search, filtering, sorting, and project statistics
- JSON textarea import/export
- drag and drop between columns
- keyboard shortcuts: `/` focus search, `N` new task, `Esc` close modal

### My Ideas

Open **My Ideas** to browse sample ideas. Choose **Add idea** or **Manage categories** to check your session and, if needed, open the browser's passkey prompt directly. If sign-in returns no credential, the browser offers passkey creation; cancelling sign-in can also lead to this prompt. Confirm creation only for a new private board. Use an existing passkey to return to its ideas. Each passkey account has its own ideas.

Use HTTPS on the hostname where the passkey was created. For local development, use localhost consistently. Keep your passkey available through your device or passkey manager to retain access.
