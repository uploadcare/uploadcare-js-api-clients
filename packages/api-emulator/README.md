# @uploadcare/api-emulator

An in-process, stateful emulator of the Uploadcare Upload API, CDN and (for
files) REST API, for tests that need real request/response round-trips without
hitting the network.

## Browser-safe by design

`@uploadcare/api-emulator` (the `.` export: `handle`, `resetSession`,
`sessionOf`, `SESSION_HEADER`, `mintAuthToken` and the rest) runs anywhere `Request`/`Response` exist,
including inside a browser page — that's what lets it back an in-browser MSW
worker. `@uploadcare/api-emulator/listen` is Node-only: it speaks raw HTTP
sockets (`node:http`/`node:https`, `Buffer`) to give a suite a real origin to
point a `baseURL` at. `@uploadcare/api-emulator/browser` is page-only, and,
with `@uploadcare/api-emulator/msw` (the bare MSW handlers, for a dev server),
one of the two exports that need MSW (see
[3. In the browser](#3-in-the-browser-with-msw));
`@uploadcare/api-emulator/node` is its Node counterpart, on
`@mswjs/interceptors` alone (see [4. In Node](#4-in-node)).
The split exists so the core can be bundled into a page without dragging Node
built-ins with it, and used from Node without installing MSW;
`test/dist.test.ts` asserts the built `.`, `./browser` and `./msw` bundles
don't regress that, that only `./browser` and `./msw` reach MSW, and that only
`./browser` and `./node` reach `@mswjs/interceptors`.

Four ways to run it, in increasing order of how "real" the transport needs
to be:

### 1. As a server

For tests that need a real origin — this is what `upload-client`'s suite
does, pointing its `baseURL`/`baseCDN` at the emulator instead of the real
API:

```ts
import { createEmulatorServer } from '@uploadcare/api-emulator/listen'

const { origin, close } = await createEmulatorServer({ port: 0, delayMs: 30 })
// point the client under test at `origin`, e.g.:
// new UploadClient({ baseURL: origin, baseCDN: origin })

await close()
```

When the server is started lazily from somewhere with no teardown hook, call
`unref()` on the returned handle instead, so it doesn't keep the process
alive. A route that throws answers that one request `500` rather than taking
the process down, and a request no route handles answers `502`; both bodies are
fixed strings, with the method, path and error logged to the console.

### 2. As a function

`handle(request)` returns `Response | undefined`. `undefined` means "not an
endpoint this emulator implements," so the caller decides what happens next
— this is the shape Playwright's `page.route` wants.

**`api.uploadcare.com` is always answered**, by [the REST API](#the-rest-api)
here, or with a 501 for an endpoint it lacks. Before that API was emulated,
`handle` answered `undefined` for it, so a caller that lets those requests out
to the network could use the real REST API next to the emulator. To keep doing
that, check the host before you call `handle`.

`handle` needs a real WHATWG `Request`, not Playwright's own request object (its
`.url` is a method, not a string, and it has no `.headers`/`.arrayBuffer()` of
the web shape), so the route handler builds one first:

```ts
import { handle } from '@uploadcare/api-emulator'

await page.route(/^https?:\/\//, async (route) => {
  const request = route.request()
  const method = request.method()
  const body =
    method === 'GET' || method === 'HEAD' ? null : request.postDataBuffer()

  const response = await handle(
    new Request(request.url(), {
      method,
      headers: request.headers(),
      body: body && new Uint8Array(body)
    })
  )

  // Nothing the emulator implements, or a deliberate network error (which
  // `route.fulfill` can't send: it rejects status 0).
  if (!response || response.type === 'error') return route.abort()
  await route.fulfill({
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: Buffer.from(await response.arrayBuffer())
  })
})
```

(The `Buffer` above is the caller's Node/Playwright code, not the emulator's
— the browser-safe guard only scans `src/`.)

For code that takes an injectable `fetch`, `createFetch()` wraps `handle` in
`fetch`'s own signature: no server, no worker, no interceptor.

```ts
import { createFetch } from '@uploadcare/api-emulator'

const client = createApiClient({ fetch: createFetch({ session: 'my-suite' }) })
```

It behaves like `fetch` where a client can tell: it rejects with the signal's
reason when the signal is aborted, before or during the request, and with a
`TypeError` naming the method and URL when no route answers it or a scenario
drops the connection (`Response.error()`). `session` is sent as `SESSION_HEADER` on every request;
without it, requests go to the `'default'` session.

### 3. In the browser, with MSW

`@uploadcare/api-emulator/browser` answers a page's Uploadcare traffic for a
browser-mode test suite (Vitest browser mode, for one). `msw` 3 and
`@mswjs/interceptors` are optional peer dependencies: install them next to it.

```ts
import { setupEmulator } from '@uploadcare/api-emulator/browser'

const emulator = setupEmulator({ cdnHosts: ['cdn.example.com'] })

beforeEach(() => emulator.reset()) // starts it once, then a fresh session
afterAll(() => emulator.stop()) // optional

it('retries a throttled upload', async () => {
  const session = await emulator.reset()
  session.use('throttle', { match: 'POST /base/' })
  // ...
})
```

`reset()` answers the session's handle; see
[Per-test scenarios](#per-test-scenarios).

One MSW network, one handler (the one [`./msw`](#in-a-vite-dev-server)
exports), two ways in: an `XMLHttpRequestInterceptor` source answers XHR
(every upload) in the page, so `xhr.upload` fires a `progress` event per body
chunk, and MSW's default browser sources (the Service Worker) answer `fetch`
and resource loads like `<img>`, which nothing in the page can reach. One
emulator per page.

`./browser` builds that network with `msw/experimental`, which carries no
semver promise; it is tested against `msw` 3.0.x. `./msw` uses only MSW's
stable `http`/`passthrough` API and works with any `msw` 3.

Where a request goes depends on its host, since `handle` routes everything but
the REST API by path alone:

- Uploadcare's hosts (`upload.uploadcare.com`, `api.uploadcare.com`,
  `ucarecdn.com`, `ucarecd.net` and its `<prefix>.ucarecd.net` subdomains,
  `tlm.uploadcare.com`) and any `cdnHosts` you pass are emulated. A path the
  emulator has no route for never reaches the real API: on `api.uploadcare.com`
  it answers a `501` naming the method and URL, on the others it fails as a
  network error, with a `console.warn` naming them.
- Any other Uploadcare host (`social.uploadcare.com`, `<sub>.ucarecdn.com`, …)
  fails as a network error with a `console.error`, whatever `unhandled` says.
- The page's own origin (the dev server) always passes through.
- Any other origin follows `unhandled`. `'error'`, the default, fails it as a
  network error and names the URL in a `console.error`, so a new or mistyped
  endpoint can't quietly reach a real service. `'passthrough'` lets it out to
  the network, for a suite that does load something real (an image to import
  from a URL, say).

An emulated XHR is held back by one macrotask (`setTimeout(0)`) before it is
answered. Answered in the page, the whole request would otherwise be able to
complete within microtasks of `send()`, before a store that flushes on
`setTimeout(0)` (file-uploader's) has run, and its upload-start/progress
events would never fire. A real network can't answer that fast. `fetch` gets
the same hold; it has no upload events to miss, so it just answers a task
later.

A test that wants the race the hold hides registers a scenario with
`hold: false`; its answers skip the hold (`session.on({}, ({ next }) => next(),
{ hold: false })` for the whole session). That makes a body-less request
(`GET /info/`, a status poll) complete in the task that sent it. A request
with a body still spans at least one task in Chromium whatever the emulator
does: `@mswjs/interceptors` reads the body to emit upload progress, and a body
read is a task. `./node` has no hold to skip.

The worker script is `/mockServiceWorker.js`, or wherever `workerUrl` says
(`setupEmulator({ workerUrl: '/app/mockServiceWorker.js' })`, for an app under
a non-root `base`). Serve it with `msw/vite`'s plugin, as this package's own
browser suite does:

```ts
// vitest.config.ts, the browser project
import { msw } from 'msw/vite'

export default defineConfig({
  plugins: [msw({ mode: 'worker-only' })]
  // ...
})
```

or copy it into the public directory with `npx msw init <publicDir>`. If it
can't be registered, `reset()` rejects and nothing is left patched.

Per-chunk upload progress needs `@mswjs/interceptors` 0.45.7 or a later 0.45.x
(the peer range is `^0.45.7`). Early `msw` 3 releases accept 0.45.6, so depend
on `@mswjs/interceptors` directly to make sure your install has 0.45.7+.

The interceptor has an XHR's whole body before it reports upload progress, so
an upload aborted mid-progress still reaches the emulator and lands in
`session.files`; the real API never sees the rest of the body. Assert on the
client's `CancelError`, not on the session.

#### In a Vite dev server

`@uploadcare/api-emulator/msw` exports the handler `./browser` runs on, for an
app that sets up its own MSW network: `emulatorHandlers({ cdnHosts, unhandled })`
returns MSW request handlers with the same host rules as above, answering the
default session. With `msw/vite`'s plugin in its default `auto` mode:

```ts
// vite.config.ts
import { msw } from 'msw/vite'

export default defineConfig({ plugins: [msw({})] })
```

```ts
// src/main.ts
/// <reference types="msw/vite/client" />
if (import.meta.env.DEV) {
  const { network } = await import('virtual:msw')
  const { emulatorHandlers } = await import('@uploadcare/api-emulator/msw')
  network.configure({ handlers: emulatorHandlers() })
  await network.enable()
}
```

`auto` mode's network has MSW's default sources only (the Service Worker, or
in-page `fetch`/XHR interceptors where there is none), so uploads there go
through the worker and `xhr.upload` reports no per-chunk progress. Tests that
assert on upload progress should use `./browser`.

For a different transport policy, skip `./browser` (or `./node`) and
delegate to `handle` yourself — `undefined` from it is exactly what makes
`passthrough()` the right fallback:

```ts
import { http, passthrough } from 'msw'
import { setupServer } from 'msw/node'
import { handle } from '@uploadcare/api-emulator'

const server = setupServer(
  http.all('*', async ({ request }) => (await handle(request)) ?? passthrough())
)
```

MSW in Node (`setupServer`) sees a request when its connection opens, so a
request on a connection that is already open goes out to the network. `./node`
takes care of that; a server you set up yourself, with these handlers or with
`emulatorHandlers()`, needs you to:

- Call `server.listen()` before the first `fetch` to a host it answers. If
  something did fetch before, give `fetch` new connections first:
  `setGlobalDispatcher(new Agent())` from `undici`, right before `listen()`.
- In a handler of your own, answer a request that has `Connection: close` with
  the same header, or Node may reuse its socket. `emulatorHandlers()` does this.

### 4. In Node

`@uploadcare/api-emulator/node` is `./browser` for a Node process: the same
`setupEmulator({ cdnHosts, unhandled })`, `reset()` and `stop()`, and the same
host rules above, except that Node has no "own origin": every non-Uploadcare
request, `localhost` included, follows `unhandled`. It needs
`@mswjs/interceptors` (not `msw`).

```ts
import { setupEmulator } from '@uploadcare/api-emulator/node'

const emulator = setupEmulator()

beforeEach(() => emulator.reset())
afterAll(() => emulator.stop()) // restores the real fetch and node:http(s)
```

It answers every HTTP request of the process: the global `fetch`, also one saved
before `reset()`, and `node:http`/`node:https`, which is how
`@uploadcare/upload-client` sends in Node, so `uploadFile()` works unchanged.
There's no macrotask hold. One emulator per process.

While it runs, `fetch` gets new connections, so one opened before `reset()`
can't take a request past the emulator. For that, it replaces undici's global
dispatcher when that is an `Agent`, as it is by default, and puts it back on
`stop()`. What `unhandled: 'passthrough'` lets out still goes through yours.
A dispatcher of another kind (`MockAgent`, `ProxyAgent`) is left alone, with the
connections it has. So is one you set while the emulator runs: set it before
`reset()`, or give it no open connection to a host the emulator answers.

Every answer closes its connection, for the same reason. A scenario that sets a
`Connection` header keeps it, and then a client may send its next request past
the emulator.

A DOM test environment's own `fetch` (happy-dom) or `XMLHttpRequest` (jsdom)
goes out over `node:http(s)` too, and enforces CORS like a browser: the
emulator answers its preflights and sends `access-control-allow-origin: *`, so
no same-origin setting is needed.

Pick `createFetch()` when the code under test takes a `fetch` you can pass in:
nothing global changes, and each instance can target its own session. Pick
`./node` when it reaches for the global `fetch` or `node:http(s)` itself, or
you're testing a client end to end without touching its options.

## Sessions

The emulator is stateful, and state is scoped to a _session_ rather than
shared globally, so that a test suite running its files in parallel against
one emulator doesn't see one file's upload answered by another's. A fresh
session holds only the demo project's files (see [Demo-project files](#demo-project-files))
— no groups, no jobs, nothing uploaded.

- `resetSession(id?)` clears (or starts) a session, its scenarios included,
  and answers its handle (see [Per-test scenarios](#per-test-scenarios)).
  Call it between tests that share an emulator instance so each test starts
  from a fresh store. With no `id`, it resets the `'default'` session.
- The `x-uploadcare-emulator-session` header (exported as `SESSION_HEADER`)
  names which session a request belongs to. Set it on every request from a
  given test file to keep that file's uploads isolated from every other file
  running against the same emulator at the same time. A request with no
  session header gets the `'default'` session; a header naming a session
  nobody has reset yet gets a fresh session under that id, created on demand.
- The header picks the session on every request, in `./listen` server mode
  and under MSW alike, so within one module realm (one page under MSW, one
  process running `./listen`) different header values mean different
  sessions. Under MSW each page also has its own copy of the session map, so
  separate pages are isolated even when they send the same header value.
  `test/session.test.ts` pins the server-mode behaviour.

### What a session received

A session's handle reads back what it holds: `files`, `telemetry` (every
telemetry event body), and `requests`, a clone of every request the session
received, in arrival order. A request is logged before any scenario sees it, so
the log holds the ones a scenario answered and the ones nothing answered too,
whichever way in they came (`handle()`, `createFetch()`, `./listen`,
`./browser`). Bodies are unread, so a test can `await request.json()` on one.

```ts
const session = resetSession()
await uploadSomething()
const [request] = session.requests
expect(request.method).toBe('POST')
expect((await request.formData()).get('UPLOADCARE_PUB_KEY')).toBe('demopublickey')
```

The log is per session and kept, bodies and all, until `resetSession()` (or
`./browser`'s `reset()`) clears it: reset between tests, or a long suite on one
session holds every upload's bytes twice.

## What's implemented today

The Upload API's `POST /base/` (single-file upload), `GET /info/` (file
metadata), `POST /from_url/` / `GET /from_url/status/`, `POST /group/` /
`GET /group/info/`, and multipart upload (`POST /multipart/start/`, the part
`PUT`, `POST /multipart/complete/`) all exist today, and so does the CDN. A
part `PUT` carrying an `Authorization` header fails as a network error, as the
real presigned storage URL does. All three kinds of upload keep the
`metadata[<key>]` and `tags` sent with them. Metadata that can't be kept (more
than 50 keys, an empty value, a key or value that is too long or malformed) is
skipped, and named in the answer's `Warning` header.

So do the AI derivative endpoints, `POST /derivative/image/generate/`,
`POST /derivative/image/edit/` and `GET /derivative/status/`
(`src/apis/upload/derivative.ts`). **These are validated against their client,
not the OpenAPI spec**: the published document doesn't describe them, so they
are modelled on ai-image-editor's `UploadcareApiClient` (and its dev-only Zod
schemas) and listed in `UNSPECIFIED_OPERATIONS` (`test/spec.ts`);
`test/derivative.test.ts` asserts their shapes directly.

Only one of their rules has been checked against production: the `success`
status frame's shape, against a frame the real API sent (recorded verbatim in
ai-image-editor's `uploadcareApiClient.schemas.dev.test.ts`). Its one known
difference: production sent `dpi: null`, the emulator reports `[72, 72]`.
Every other rule below is inferred from the client: the routes, the request
fields and which are required, the status walk, every `error_code`, and the
auth gate (which the client's own `errorCodes.ts` says production doesn't
apply to `derivative/*`). A test that passes against those proves the client
and the emulator agree, not that either matches production.
`src/apis/upload/derivative.ts` tags each rule `[production]` or
`[inferred]`. In short:

- Both POSTs take a JSON body with `pub_key` (the query string works too),
  `prompt`, `filename`, `aspect_ratio` (`[w, h]`, positive integers; required
  for generate, optional for edit), optional `store` (`false` leaves the result
  unstored) and, for edit, `source` — the uuid of a file in the session, which
  must be an image. They answer `{ "type": "job", "job_id": "…" }`. The gate is
  every other protected route's: public key, Bearer token (scoped by the
  derivative path), and the `signedUploads` and `throttle` presets.
- Polling `GET /derivative/status/?pub_key=…&job_id=…` walks the job through
  `processing`, `uploading`, `success` with `is_ready: false`, then `success`
  with `is_ready: true` for good. The success frame is the `/info/` payload
  plus `status`: the result is a real stored file under the requested
  `filename`, so `/info/` and the CDN serve it. Its dimensions follow
  `aspect_ratio`: it is a blank PNG drawn at the ratio in lowest terms (scaled
  up to about 256 px on the long side; a ratio whose lowest terms pass 2048 is
  fitted to 2048, to the nearest pixel). An edit without `aspect_ratio` keeps
  the source's bytes, and so its dimensions. `image_info`, `-/json/` and an
  `<img>` all report the same size.
- Refusals are the JSON error envelope with a snake_case `error_code`:
  `invalid_request`, `invalid_aspect_ratio`, `source_not_found`,
  `source_not_image`, `derivative_disabled`, `job_id_required`,
  `job_not_found`. The client sends `Accept: application/json` instead of
  `jsonerrors=1`, so with no `jsonerrors` parameter that header alone asks
  for the envelope on every route; an explicit `jsonerrors` still wins.

## The REST API

`https://api.uploadcare.com`, version 0.7, for files. It works on the session's
own files, so what a test uploads is there at once, with its metadata and tags,
and `@uploadcare/rest-client` runs against it unchanged (its `npm test` does).

| Endpoint                                              | Notes                                                                                        |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `GET /files/`                                         | `limit`, `ordering`, `stored`, `removed`, and paging by `next`/`previous`                    |
| `GET /files/<uuid>/`                                  | `include=appdata` answers what a test put in `session.files.get(uuid).appdata`               |
| `PUT`, `DELETE /files/<uuid>/storage/`                | A deleted file keeps its record here, but leaves `session.files`, the CDN and the Upload API |
| `PUT`, `DELETE /files/storage/`                       | Up to 100 files                                                                              |
| `POST /files/local_copy/`                             | Effects in `source` are ignored: the copy has the original's bytes                           |
| `GET /files/<uuid>/metadata/`, and `/metadata/<key>/` | `PUT` and `DELETE` one key                                                                   |
| `GET`, `PUT`, `PATCH /files/<uuid>/tags/`             |                                                                                              |
| `POST /files/search/`                                 | Every full-text match scores the same, and `fuzziness` changes nothing                       |

A search leaves out the files of its page that were deleted since they were
indexed, and takes them off `total` on that page alone. So `total` can change from
page to page, and `next` can be `null` although another page has a match.

Webhooks, groups, conversion, add-ons, remote copy and project info aren't
there yet. They answer `501`, with a `detail` naming the method and URL, and
never reach the real API.

A file or group belongs to the project whose key made it, and another project's
key can't find it. The [demo files](#demo-project-files) are every
project's. So is a file uploaded with a Bearer token and no known public key: a
token doesn't name its project here. A group made that way belongs to the project
its files are from, and can't mix those of two.

A request needs an `Authorization` header, `Uploadcare.Simple <public>:<secret>`
or the signed `Uploadcare <public>:<signature>`, with a public key the emulator
[knows](#what-stays-the-real-api). There has to be a secret or a signature, but
any will do.

In `handle` and everything built on it, these routes answer on
`api.uploadcare.com` only, so an app's own `/files/` is left alone. `./listen`
has one origin for every API and goes by path: point `apiBaseURL` at it. A path
no API has here answers `501` too if it is the REST API's (`/webhooks/`,
`/groups/`, …), or if the request has REST credentials or its `Accept` header.

## The CDN

`GET https://ucarecdn.com/<uuid>/...` and the per-project cnames under
`*.ucarecd.net` are served by `src/apis/cdn/index.ts`, matched on path alone
(the listening server already answers on its own host — there's no host to
tell projects apart by, unlike the browser suite's MSW handler this was
ported from). It answers three ways:

- A bare `/<uuid>/-/<any operations>/` delivers the bytes that were
  uploaded, whatever the operations ask for — no image codec runs here, so a
  resize or crop gets back the original bytes at their original size. If the
  suite you're pointing at this ever needs the delivered size to actually be
  real, this is where one would go.
- `/<uuid>/-/json/` answers with the metadata envelope (dimensions, format,
  `dpi`, …) read off the stored bytes, the same numbers `/info/`'s
  `image_info` reports.
- `/<group>~<count>/nth/<i>/...` resolves through the group created by
  `POST /group/` to its `i`-th member, then serves that the same way.

A uuid nobody uploaded, or a group member the store never got, 404s.

### Demo-project files

A fresh session isn't empty — it starts with a handful of files already
"in" the demo project, addressable by uuid without uploading them first,
because both `upload-client`'s own fixtures and the browser suite's e2e
tests point straight at fixed uuids. Each has a named export from `.`, so a
test can say which file it means instead of repeating a uuid:

| Export                | uuid                                   | Hardcoded by                                                    |
| --------------------- | -------------------------------------- | --------------------------------------------------------------- |
| `DEMO_IMAGE_UUID`     | `49b4c5a1-31b3-4349-ba07-d97a2d883c37` | `upload-client`'s tests, by this name                           |
| `ADAPTIVE_IMAGE_UUID` | `7124ae98-344c-42b2-ae2a-bd9aa79d76d8` | file-uploader's `<uc-img>` e2e                                  |
| `EDITOR_IMAGE_UUID`   | `f4dc9ebc-ed6d-4b4d-83d1-863bf1e4bb7f` | file-uploader's `<uc-cloud-image-editor>` e2e                   |
| `BUNDLE_IMAGE_UUID`   | `90e06e59-8055-4435-9291-c005a98cf098` | file-uploader's `solutions/bundles.e2e.test.tsx`                |

`DEMO_FILES` lists all four. They are the same file under four uuids: stored,
named `demo.jpg`, with the bytes of `STOCK_IMAGE` (`src/state/stock-image.ts`),
a real, decodable 136×150 JPEG, base64-encoded and decoded at module load so
the package stays loadable outside Node.

```ts
import { DEMO_IMAGE_UUID } from '@uploadcare/api-emulator'

const info = await uploadFromUploaded(DEMO_IMAGE_UUID, { publicKey })
```

## Per-test scenarios

A test that needs the emulator to answer something its own inputs can't
provoke (a throttle, an outage, a project with Signed Uploads on) registers
a _scenario_ on its session. Scenarios live on the session, so they are
per-test by construction: `resetSession()` (or `./browser`'s `reset()`)
clears them, and both answer the session's handle to register them on.

```ts
import { resetSession } from '@uploadcare/api-emulator'

const session = resetSession()

// Answer the next /info/ request with a 503.
session.on('GET /info/', () => new Response(null, { status: 503 }), {
  times: 1
})

// Let the real route run, then change its answer.
session.on('POST /base/', async ({ next }) => {
  const response = await next()
  // ... inspect or replace it
  return response
})

session.files // the SessionView stays readable from the handle
session.requests // every request the session received
```

- `on(match, handler, { times?, hold? })`. `match` is `'METHOD /path/'`, in the
  routes' own path syntax (`/multipart/upload/:uuid/original/` captures
  `params.uuid`, a trailing `*` captures `params.rest`, the trailing slash
  is optional), or `{ method?, path?, host? }`, any of them on its own.
  `host` is the URL's host, port included.
- The handler gets `{ request, params, session, next }`. `request` is a copy,
  so reading its body leaves the real one alone. It answers a `Response`, or
  `undefined` to fall through as if it hadn't matched.
- `next()` runs the rest of the chain and answers its `Response`, with its
  state changes applied (a file it uploaded is in `session.files`). Every
  call runs the rest again; a handler that called it and then falls through
  gets that answer instead of a second run. It is `undefined` only when
  nothing down the chain handles the request.
- The most recently registered scenario runs first, so `next()` from one
  reaches the scenarios registered before it, then the emulator's own route.
- `times: N` removes the scenario after it has answered `N` requests. A
  fall-through doesn't count, and two concurrent requests can't both take
  its last use.
- `hold: false` lets `./browser` and `./msw` answer what this scenario
  answers without their one-macrotask hold (see
  [In the browser, with MSW](#3-in-the-browser-with-msw)).
- `on()` and `use()` answer the session, for chaining.

### Presets

`session.use(name, args)` applies a named, parameterised bundle of
scenarios and session settings. The names are the closed `PresetName`
union; `PresetArgs` types each one's args.

| Preset                | Args                                       | What it does                                                                                                                                                                                                                  |
| --------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `throttle`            | `{ match, times = 1, retryAfter = 1 }`     | The next `times` requests `match` covers answer `429 RequestThrottledError` with `retry-after: retryAfter`, before any credential is checked.                                                                                 |
| `signedUploads`       | `{ publicKey? }`                           | Signed Uploads on: a protected request with no Bearer token gets `400 SignatureRequiredError`, after the public-key check. Mint tokens with `mintAuthToken()`.                                                                |
| `unknownProgress`     | none                                       | `/from_url/` jobs report `total: 'unknown'` while in progress, as for a source that sends no `Content-Length`.                                                                                                               |
| `hostNotFound`        | `{ sourceUrl? }`                           | `POST /from_url/` refuses the source at once with `Host does not exist.`, instead of the poll-time failure an unreachable host gets. Every source without `sourceUrl`.                                                        |
| `storedFile`          | `{ uuid, publicKey? }`                     | The stock image, stored under `uuid`, as if uploaded before the test.                                                                                                                                                         |
| `derivativesDisabled` | none                                       | Both derivative POSTs answer `403 derivative_disabled`.                                                                                                                                                                       |
| `derivativesInstant`  | none                                       | A derivative status poll answers the job's terminal frame, for a client that polls on an interval it can't shorten. It wraps the scenarios registered before it: after `derivativeFailure`, the error comes on the first poll. |
| `derivativeFailure`   | `{ code }`                                 | Every derivative job started after it reports `processing` once, then an `error` frame (`error_source: 'ai_gateway'`) with `code`: `content_moderated` or `provider_unavailable`. No file is stored.                        |
| `searchLag`           | `{ times? }`                               | REST search answers from the files as they are now, for the next `times` searches or until the session is reset: a new file isn't found, a deleted one leaves a short page. A search for nothing but a uuid finds its file anyway at offset 0, and isn't one of the `times` then. The real index lags by some 16 to 32 seconds.|

A `publicKey` models project ownership: it scopes the preset to that one
project, and adds the project to the session's known keys. Without one, the
preset covers every project. A file `storedFile` puts in a project isn't
found by another project's `/info/` or `/group/`.

`mintAuthToken({ lifetime?, tokenId?, scope?, operations? })` mints a Bearer
token the emulator accepts (a minute long by default), with WebCrypto, so it
works in a page too. It doesn't validate its options, so a test can mint a
token the API refuses. `SIGNED_UPLOADS_SECRET_KEY` is the secret it signs
with, for a suite that mints with `generateAuthToken` itself, and
`SIGNED_UPLOADS_PUBLIC_KEY` a ready-made project key to pair it with:

```ts
import {
  SIGNED_UPLOADS_PUBLIC_KEY,
  SIGNED_UPLOADS_SECRET_KEY
} from '@uploadcare/api-emulator'

session.use('signedUploads', { publicKey: SIGNED_UPLOADS_PUBLIC_KEY })
const token = generateAuthToken(SIGNED_UPLOADS_SECRET_KEY, { lifetime })
```

### What stays the real API

These aren't scenarios, and no preset turns them off: a private `from_url`
source (`192.168.*`, `localhost`) is refused; only `REACHABLE_HOSTS`
(`src/apis/upload/sources.ts`: the CDN and `images.unsplash.com`) can be
"fetched" from, and any other host fails at poll time;
the demo-project files are in every fresh session; an unknown public key is
`pub_key is invalid.` (the known ones are `demopublickey` and
`secret_public_key`, plus any project a preset names); every validation
error, and Bearer-token verification below.

### Bearer tokens

A protected request with an `Authorization` header is checked by its token
instead of its public key (`protect` in `src/apis/upload/auth.ts`), with the
Upload API's rules: a non-`Bearer` header is a 401; `signature`/`expire`
alongside a token is a 403; the token must be a JWT signed with
`SIGNED_UPLOADS_SECRET_KEY` and carry a numeric `exp` (30s clock leeway),
otherwise 401 `AccessTokenInvalidError`/`AccessTokenExpiredError`;
`uc.restrictions.scope` items must start with `/` (401) and match the request
path, exactly or as a `/*` prefix (403 `ScopeForbiddenError`);
`uc.restrictions.limits.operations` is counted per token, per session (403
`OperationsLimitExceededError`). Unprotected routes (`/from_url/status/`, the
part `PUT`, CDN, telemetry) ignore the header. Verification uses WebCrypto,
which is why the package needs Node 20+.

## The spec is the authority

Response shapes are validated in tests against Uploadcare's published OpenAPI
documents, vendored at `test/specs/upload-api.json` and
`test/specs/rest-api.json`. See
`test/spec.ts` for the validator and `test/spec.test.ts` for the contract
tests.

The snapshot is generated, never hand-edited:

```bash
# Refresh the vendored snapshot from a fresh presigned URL (get one from the
# "Download OpenAPI spec" link on https://uploadcare.com/docs/api/upload/):
npm run spec:refresh -- <presigned-url>

# Check whether the published spec has drifted from the committed snapshot,
# without writing anything:
npm run spec:check -- <presigned-url>

# The REST API's document has a permanent URL:
npm run spec:refresh -- https://uploadcare.com/docs/openapi/rest-api.json rest-api
```

Both need network and a URL that's still valid — the download link is a
presigned S3 URL that expires after 7 days — so neither runs as part of
`npm test`, the build, or CI's default path. `test/specs/upload-api.meta.json`
records the `info.version`, a SHA-256 of the downloaded bytes, the date, and
the URL with its `X-Amz-*` signature parameters stripped.

The package's own tests check every Upload API response against it: `call()`
in `test/emulator.ts` runs `assertMatchesSpec` for each operation the spec
describes, and a call that can't be checked passes an `offSpec` reason instead
(a scenario's own body, a token error the spec doesn't document, or one of the
gaps below). For the REST API, `callRest()` checks the body of every success the
same way, but only the status of an error: the document says next to nothing
about those bodies. The contract tests below do.

Three things the spec doesn't model, which the validator accommodates rather
than "fixing" the emulator to match literally:

- The `/base/` success schema describes a `{ "<filename>": "<uuid>" }` map,
  because that's the real API's shape; the emulator answers `{ "file": "<uuid>" }`,
  which is what upload-client reads. **This divergence is not caught, and not
  waived either** — the spec's `baseUploadSuccessful` declares no `required`
  and no `additionalProperties: false`, so the validator accepts any object at
  all for it, including `{}`. The same is true of `/group/`, `/group/info/`,
  `/from_url/` and `/from_url/status/`. Those five pointers are named in
  `VACUOUS_SCHEMAS` (`test/spec.ts`), which fails if one of them ever starts
  asserting something — or if any other response schema stops. A route on that
  list needs field-by-field assertions in its own test file; `assertMatchesSpec`
  will not do it.
- `jsonerrors=1`, which upload-client sends on every request, isn't
  mentioned by the spec at all. Without it, error responses are the
  `text/plain` sentence the spec documents; with it, they're the JSON
  envelope upload-client expects, checked against the same sentences.
- `fileUploadInfo.image_info` isn't marked `nullable` in the spec, unlike its
  `video_info`/`content_info` siblings — but a non-image upload genuinely has
  no image info, and the emulator answers `null` for one, matching the real
  API. Tests that read one pass `offSpec: NON_IMAGE_INFO` and assert the
  `null` directly (`reports image_info: null for a non-image upload` in
  `test/base.test.ts`); the `/info/` round trips that are checked upload
  something `imageSize()` recognizes as an image instead. The
  `unknownProgress` preset's `total: 'unknown'` is the same kind of gap
  (`offSpec: UNKNOWN_TOTAL`).

## Checked against the real API

`test/contract.test.ts` holds the error paths the emulator shares with the real
Upload API: the status and sentence for a missing or unknown public key, a
missing parameter, a file or group nobody created, and so on. `npm test` runs
it against the emulator. The same assertions run against the real API on
demand:

```bash
CONTRACT_PUBLIC_KEY=<a project's public key> \
REST_CLIENT_DEFAULT_PUBLIC_KEY=<rest-client's test project> \
REST_CLIENT_DEFAULT_SECRET_KEY=<its secret key> \
npm run test:contract
```

`test:contract` sets `CONTRACT_BASE_URL` to `https://upload.uploadcare.com`, and
`REST_CONTRACT_BASE_URL` to `https://api.uploadcare.com` for the REST API's
`test/rest/contract.test.ts`. Run vitest on a file with its variable set
yourself to point it anywhere else. A base URL without its keys fails the run
rather than skipping it. The REST tests name two files of rest-client's test
project, so they need that one.
Every request in both files only reads, or is refused before anything is
stored, so a run leaves nothing behind in the project. In CI it's the `contract` workflow: it
runs on every pull request that changes the emulator, upload-client,
api-client-utils or signed-uploads, and by hand from the Actions tab.
