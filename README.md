# Katavti

A filesystem-backed daily notes app rewritten from `workspace-notes` with a Hono Node API, Vue 3 and Vite client, and Vuex state management. See [PDD.md](PDD.md) for behavior and design decisions.

## Requirements

- Node.js 22+
- npm

## Setup

```bash
npm install
npm --prefix client install
# Optionally create a Git-ignored config-local.yaml override.
```

## Configuration

Every server setting is loaded and validated before the listener starts. `environmentType` must be `dev` or `prod`. In `prod`, values from `config-defaults.yaml` are deliberately excluded; all operational values must come from another source. Missing-value errors explicitly remind operators of this behavior.

Sources are merged in this precedence order:

1. committed `config-defaults.yaml`;
2. config files, then secret files;
3. `KATAVTI_*` environment variables;
4. `--section.key=value` command-line arguments.

Configure additional files with `KATAVTI_CONFIG_FILES=config-local.yaml` and `KATAVTI_CONFIG_SECRET_FILES=secrets/local.yaml` (comma-separated), or their `--config.files=...` and `--config.secretFiles=...` equivalents. These local YAML files are ignored by Git. Every property can be supplied by YAML, environment, or CLI:

| Property | Environment variable | CLI example |
| --- | --- | --- |
| `environmentType` | `KATAVTI_ENVIRONMENT_TYPE` | `--environmentType=prod` |
| `server.host` | `KATAVTI_SERVER_HOST` | `--server.host=0.0.0.0` |
| `server.port` | `KATAVTI_SERVER_PORT` | `--server.port=3030` |
| `storage.module` | `KATAVTI_STORAGE_MODULE` | `--storage.module=filesystem` |
| `storage.dataDir` | `KATAVTI_STORAGE_DATA_DIR` | `--storage.dataDir=/srv/notes` |
| `storage.azure.connectionString` | `KATAVTI_STORAGE_AZURE_CONNECTION_STRING` | `--storage.azure.connectionString=...` |
| `storage.azure.accountName` | `KATAVTI_STORAGE_AZURE_ACCOUNT_NAME` | `--storage.azure.accountName=katavtinotes` |
| `storage.azure.containerName` | `KATAVTI_STORAGE_AZURE_CONTAINER_NAME` | `--storage.azure.containerName=notes` |
| `storage.azure.clientId` | `KATAVTI_STORAGE_AZURE_CLIENT_ID` | `--storage.azure.clientId=...` |
| `sessions.module` | `KATAVTI_SESSIONS_MODULE` | `--sessions.module=filesystem` |
| `sessions.lazy` | `KATAVTI_SESSIONS_LAZY` | `--sessions.lazy=true` |
| `sessions.cache` | `KATAVTI_SESSIONS_CACHE` | `--sessions.cache=true` |
| `sessions.filesystem.directory` | `KATAVTI_SESSIONS_FILESYSTEM_DIRECTORY` | `--sessions.filesystem.directory=/srv/katavti-sessions` |
| `http.cors.origins` | `KATAVTI_HTTP_CORS_ORIGINS` | `--http.cors.origins=http://localhost:8080` |
| `http.cors.allowLoopbackInDevelopment` | `KATAVTI_HTTP_CORS_ALLOW_LOOPBACK_IN_DEVELOPMENT` | `--http.cors.allowLoopbackInDevelopment=true` |
| `http.identity.headerName` | `KATAVTI_HTTP_IDENTITY_HEADER_NAME` | `--http.identity.headerName=x-user-id` |
| `api.basePath` | `KATAVTI_API_BASE_PATH` | `--api.basePath=/api/v1beta` |
| `config.files` | `KATAVTI_CONFIG_FILES` | `--config.files=config-local.yaml` |
| `config.secretFiles` | `KATAVTI_CONFIG_SECRET_FILES` | `--config.secretFiles=secrets/local.yaml` |

List values supplied through environment or CLI are comma-separated. Invalid configuration is reported as a complete list of validation errors and startup fails.

Set `storage.module` to `filesystem` and provide `storage.dataDir`, or set it to `azure` and provide `storage.azure.containerName` plus either `storage.azure.connectionString` or `storage.azure.accountName`. With an account name, Azure identity credentials are used; `storage.azure.clientId` selects a user-assigned managed identity.

Sessions use a separately selected backend so authentication does not depend on note storage. Currently `sessions.module: filesystem` is supported and requires `sessions.filesystem.directory`. Session lookup is lazy by default: the backend reads a session when it is needed. `sessions.cache` retains successfully loaded sessions in process memory. Both `sessions.lazy` and `sessions.cache` default to `true`; disabling lazy loading loads all sessions during startup, while disabling caching reads the backend on every lookup.

## Develop

```bash
KATAVTI_STORAGE_DATA_DIR="$HOME/notes" npm run dev
```

The committed configuration uses API port 3030 and Vite uses 8080 internally. The client uses relative `/api/v1beta` URLs by default. Kubernetes Ingress routes those URLs to the server and all other URLs to the client, so browsers see both on the single `http://katavti.local` origin. This follows farmers-market's path-based routing while using the current `networking.k8s.io/v1` Ingress API.

### Compact notes workspace

On the first visit in a browser, the first daily note is populated from `client/src/welcome-note.md`. Users can edit or clear it like any other note; existing browser workspaces are not changed.

The final interface combines Ink’s compact top navigation with Studio’s light palette. The **Color theme** toggle offers sun (**Light**), monitor (**System**), and moon (**Dark**) buttons; dark mode retains Ink’s original palette. It follows the OS by default and remembers explicit choices in both development and production. Theme changes do not remount editors or interrupt pending saves. The prototype design panel has been retired.

**Daily** fills the remaining viewport height, with one expanded writing area and compact note headers. The notes collection never scrolls; long text scrolls inside the active editor or preview. When there are too many notes to keep a usable editor, previous/next controls page the headers. **All Notes** expands every note to its natural height in a single scrolling reading feed. Exact-label search and lookback appear only in **All Notes**: the themed lookback menu highlights the selected range, while a label search highlights a removable chip instead. Short labels stay fully visible; long labels truncate without crowding the search or removal controls. The menu supports arrow keys, Home/End, and Escape. Markdown/raw mode, copy, and autosave remain available.

A label is a complete line such as `tag: issue` or `2p: Tom`: the key starts with an ASCII letter or digit and continues with letters, digits, or underscores, followed by a colon, exactly one space, and a single non-whitespace value. Multiple labels per note are shown. Search for `key: value` in All Notes to match both parts exactly, ignoring case, across all dates. A single-word search retains the legacy `Bug`/`Label` value filter. The notes API also accepts `?label=key%3A%20value`; malformed label queries return HTTP 400.

To reproduce the headless visual review against a running dev server (Chrome must be installed):

```sh
KATAVTI_UI_URL=http://localhost:8082 node scripts/ui-review.mjs
```

The script uses a fresh, anonymous browser context, creates 12 mock notes through the editor, verifies persistence, theme preferences, expanded reading, non-scrolling Daily, header pagination, label filtering, and short/long label sizing from 320–1440px, and captures eleven views per theme (including the lookback menu and mobile labels). It does not touch your real browser notes or API notes. Set `CHROME_PATH` if Chrome is not in its standard location. The generated `final-light-*.png` and `final-dark-*.png` screenshots, mock-note export, and comparison gallery are in the Git-ignored `.ui-review/` directory; open `.ui-review/index.html` to compare them. Earlier prototype screenshots remain alongside them.

### Pinning notes

Use the pin icon on a note to pin it through the current week, month, or year. A note has one pin period: choosing another replaces it. The colored pin and adjacent label show the current period in Daily and All Notes. Open the pin menu again to change the period or choose **Unpin**. Pins expire at the end of the selected calendar period; weekly pins use your chosen first day of the week.

### Adding links

In an editable Markdown note, select the text to link and press **Ctrl+K** (**⌘K** on a Mac). Paste a URL or pick an existing reference from the current note. You can reuse its definition unchanged or insert its URL in a different format.

For a new URL, choose **Numeric reference** (the first free number), **Inline**, or **Named reference** (enter your own unique name). Reference definitions go at the bottom of the note. Choose **Set as default** to remember a format in this browser. Press **Enter** to insert or **Esc** to cancel; undo removes both the link and any new definition in one step.

### Note attachments

In **Daily**, click **Attach** to select one or more files of any type (up to 50 MiB per file). Upload status appears immediately with the filename, file count, and progress; authenticated uploads report the percentage of bytes sent and show when server storage is finishing. The editor stays usable. If the note changes during upload (even if the edits are undone), the uploaded file is held behind an **Attach link** button instead of being inserted automatically. In Raw mode automatic insertion or clicking **Attach link** inserts at the current cursor; in Preview it appends. Pictures use Markdown image syntax and display in Preview; other files use plain links. Click a link in Preview, including in **All notes**, to download the original file. Duplicate filenames receive different UUIDs.

To test upload feedback and editing during fast local uploads, enable a minimum duration per file (milliseconds):

```sh
VITE_DEV_ASSET_MIN_DURATION_MS=5000 npm --prefix client run dev
# Or start both frontend and backend:
VITE_DEV_ASSET_MIN_DURATION_MS=5000 KATAVTI_STORAGE_DATA_DIR="$HOME/notes" npm run dev
```

This opt-in setting works only in Vite development mode and is ignored in production builds. Both anonymous and authenticated uploads remain pending for at least five seconds before inserting Markdown or showing **Attach link**. Real byte progress is unchanged; any remaining simulated delay displays “Finishing upload”. Uploads already taking longer than the minimum get no extra delay. Storage and size errors still appear immediately. Unset the variable or set it to `0` to disable the simulation.

Assets are stored as binary Blobs in browser IndexedDB (`katavti.assets.v1`), alongside the existing localStorage notes. Anonymous assets stay in this browser until login backs up their notes and files. Authenticated uploads save locally and through the API. On another device, clicking a link downloads and caches the asset for subsequent offline use. Clearing browser site data removes the local copies.

On the filesystem, attachments live in the **note's month**, not the current upload month:

```text
<storage.dataDir>/<email>/2001/january.d/
  workspaces-2001-01-01/workspace-2.md
  assets/<uuid>-document.pdf
```

Notes contain portable relative links such as `[document.pdf](../assets/<uuid>-document.pdf)` or `![photo.png](../assets/<uuid>-photo.png)`. API downloads are deliberately served as attachments, not executable HTML/SVG or inline pages. Image Preview resolves those bytes to browser Blob URLs and caches them for offline use. If a server upload fails, the link and file remain available locally with a warning; logging in again retries the backup. Browser quota/size errors do not insert a broken link.

The authenticated binary API uses `PUT` and `GET /api/v1beta/notes/<encoded-note-id>/assets/<uuid-filename>`. See the [implementation and test report](docs/reports/assets/REPORT.md) for the API contract, sequence diagram, screenshots, and logs. Reproduce the isolated, local-only headless tests using installed Chrome:

```sh
PLAYWRIGHT_CHANNEL=chrome npx vitest run server/test/e2e/assets.test.ts server/test/e2e/assets-browser.test.ts
```

### Local Kubernetes with K3s

K3s is a small Kubernetes distribution and includes the Traefik Ingress controller. On Linux, install it and create a user-readable kubectl configuration:

```bash
curl -sfL https://get.k3s.io -o /tmp/install-k3s.sh
sudo sh /tmp/install-k3s.sh
mkdir -p "$HOME/.kube"
sudo cp /etc/rancher/k3s/k3s.yaml "$HOME/.kube/config"
sudo chown "$USER:$USER" "$HOME/.kube/config"
chmod 600 "$HOME/.kube/config"
kubectl get nodes
```

Build the images, import them into K3s's containerd image store, and deploy them:

```bash
sudo docker build -f client/Dockerfile -t katavti-client:latest client
sudo docker build -f server/Dockerfile -t katavti-server:latest .
sudo docker save katavti-client:latest katavti-server:latest | sudo k3s ctr images import -
kubectl apply -f kubernetes/base.yaml -f kubernetes/ingress.yaml
kubectl rollout status deployment/katavti-client --timeout=120s
kubectl rollout status deployment/katavti-server --timeout=120s
```

Map the Ingress hostname locally and open `http://katavti.local`:

```bash
echo '127.0.0.1 katavti.local' | sudo tee -a /etc/hosts
```

Verify that the client and API use that one public host and port:

```bash
curl -I http://katavti.local/
curl http://katavti.local/api/v1beta/health
```

For local development, install dependencies on the host and apply the development Deployments after the base resources:

```bash
npm install
npm --prefix client install
kubectl apply -f kubernetes/base.yaml -f kubernetes/ingress.yaml
kubectl apply -f kubernetes/dev-deployments.yaml
kubectl rollout status deployment/katavti-client --timeout=120s
kubectl rollout status deployment/katavti-server --timeout=120s
```

`dev-deployments.yaml` mounts this checkout (`/home/tom/workspace/tomklino/katavti`) into both containers. The Vue 3 client runs `npm run dev` with Vite HMR and polling-based file watching; the server runs `tsx watch`. Neither process serves the prebuilt application, and source edits are picked up without restarting a container. Services and Ingress stay unchanged, so development and production use the same public paths. If the checkout moves, update both `hostPath.path` values in that file.

For plain local development, run the API and Vite separately; Vite proxies `/api` to port 3030:

```bash
npm run dev:server
npm --prefix client run dev
```

When developing through Kubernetes, the Ingress supplies the shared origin instead. Anonymous notes remain only in browser `localStorage`. Once authenticated, every edit is written locally and to the API under the authenticated email's date-based server directory.

### CLI

Requires Node.js 20 or later. From this checkout, run `npm link` to install the `katavti` command, or use `node cli/katavti.mjs` directly.

```sh
katavti --server https://your-katavti.example login
katavti daily create 4 --date 2026-09-25
katavti notes list --label 'tag: issue'
katavti notes get '2026%2Fseptember.d%2Fworkspaces-2026-09-25%2Fworkspace-1.md'
katavti notes save '2026%2Fseptember.d%2Fworkspaces-2026-09-25%2Fworkspace-1.md' --file note.md --revision REVISION
katavti logout
```

Login opens the web app. Sign in if necessary, explicitly authorize the CLI, and paste the one-time code into the terminal. `--no-browser` prints the link without opening it. If the email link opens in another tab, use **Return to CLI authorization** after signing in. A separate bearer session is stored in `$XDG_CONFIG_HOME/katavti/credentials.json` (or `~/.config/katavti/credentials.json`) with owner-only permissions. `logout` revokes that session, not your browser session. Protect this file like a password; sessions currently have no server-side expiration. Codes are valid for five minutes and are held in server memory, so authorization and exchange must reach the same server process. Use HTTPS except for localhost/loopback. The server origin can also be set with `KATAVTI_SERVER`; `--api-path` selects a non-default API base path.

Run `katavti --help` for the full syntax. The named commands cover the application API:

| API operation | CLI command |
| --- | --- |
| Health, account session, logout | `health`, `whoami`, `logout` |
| List, read, update, import notes | `notes list`, `notes get ID`, `notes save ID --file FILE`, `notes import ID --file FILE` |
| Create daily notes | `daily create NUM` |
| List, add, remove pins | `pins list`, `pins add ID --period week --date YYYY-MM-DD`, `pins remove ID --date YYYY-MM-DD` |
| Get, set week-start preference | `preference get`, `preference set monday` |
| Upload, download attachments | `assets upload ID FILENAME --file FILE`, `assets download ID FILENAME --file FILE` |

Login handles the authorization exchange in the browser; the magic-link, Google and development fake-login endpoints are browser sign-in mechanisms rather than separate CLI commands. `api METHOD PATH [--data JSON]` is an escape hatch for JSON API requests. Asset filenames must use the API's UUID-v4-prefixed format, e.g. `12345678-1234-4234-8234-123456789abc-file.txt`. Responses are JSON for scripting. For conflict-safe updates, read the note's `revision` and pass it to `notes save`; omitting it performs an unconditional update. Exit status is nonzero on errors.

Authentication supports email magic links and Google Identity Services. Without SMTP configuration, a development-only link is returned to the login panel and printed by the server. For real email and Google login, configure:

```bash
export KATAVTI_AUTH_MAGIC_LINK_BASE_URL=http://katavti.local
export KATAVTI_AUTH_SMTP_URL=smtps://user:password@smtp.example.com
export KATAVTI_AUTH_MAIL_FROM='Katavti <no-reply@example.com>'
export KATAVTI_AUTH_GOOGLE_CLIENT_ID='your-client-id.apps.googleusercontent.com'
# Use the same public client ID in the browser build:
export VITE_GOOGLE_CLIENT_ID="$KATAVTI_AUTH_GOOGLE_CLIENT_ID"
```

### Development fake login and multi-device reproductions

In the Vite development login panel, enter an email and choose **Fake log in (dev only)**. It skips email/Google verification but creates a normal HttpOnly session and runs the same local-note backup as real login. Use the same disposable email in two isolated browser profiles/contexts to simulate devices. This can overwrite that account's notes: never use a real account for these tests.

`POST /api/v1beta/auth/fake-login` accepts `{ "email": "tester@example.com" }`. The endpoint is registered **only** when the server's validated `environmentType` is `dev`; production returns 404 regardless of `NODE_ENV`. The service also rejects calls unless explicitly configured for development. The button is absent from production client builds.

Run the Playwright browser E2E reproductions with installed server/client dependencies and Chromium:

```sh
npx playwright install chromium
npx vitest run server/test/e2e/multi-device.test.ts
# Alternatively use installed Google Chrome:
PLAYWRIGHT_CHANNEL=chrome npx vitest run server/test/e2e/multi-device.test.ts
```

These tests start their own ephemeral API and Vite servers with temporary notes, sessions, and Vite cache. They use real editors and independent browser cookies/localStorage, not a running K3s instance or your real notes. Browser date mocking simulates anonymous editing today, a week ago, and three weeks ago. They also verify the production fake-login endpoint is unavailable.

The tests verify that stale saves are rejected without overwriting another device's changes, the client keeps the unsaved draft and displays a conflict warning, and anonymous backups receive collision-free IDs without overwriting existing account notes or erasing content with empty local slots. Copy a conflicting draft before clicking **reloading the latest version** to fetch just that note without reloading the page.

Google's OAuth client must list the application origin (for example `http://katavti.local`) as an authorized JavaScript origin. Production session cookies are Secure and HttpOnly.

## Test and build

```bash
npm test
npm run build
KATAVTI_STORAGE_DATA_DIR="$HOME/notes" KATAVTI_SERVER_PORT=3030 npm start
```

Unit tests use mocked boundaries. API E2E tests start a real ephemeral HTTP server and use a real temporary filesystem without mocks.
