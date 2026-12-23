# Uploadcare REST API Client

<a href="https://uploadcare.com/?utm_source=github&utm_campaign=uploadcare-js-api-clients">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://ucarecdn.com/0c643d09-f5cb-47f5-ac55-8e5273819476/uploadcare-logo-mark-inverted.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://ucarecdn.com/4f546650-8772-4222-baf3-2ad2d5a855b0/uploadcare-logo-mark.svg">
      <img align="right" width="64" height="64"
        src="https://ucarecdn.com/4f546650-8772-4222-baf3-2ad2d5a855b0/uploadcare-logo-mark.svg"
        alt="">
    </picture>
</a>

`@uploadcare/rest-client` is a JavaScript and TypeScript SDK for the Uploadcare [REST API][uc-docs-rest-api]. It covers file management (upload, delete, copy to local/remote storage, metadata, tags), full-text and faceted file search, groups, webhooks, media conversion (video and document), and add-ons (virus scanning, image recognition, background removal). Works in Node.js and browser. Supports Simple and signature-based authentication, async pagination with generators, automatic retry with exponential backoff for throttled requests, and job status polling for async operations.

[API Reference](https://uploadcare.github.io/uploadcare-js-api-clients/rest-client/)

[![Build Status][badge-build]][build-url]
[![NPM version][npm-img]][npm-url]
[![GitHub release][badge-release-img]][badge-release-url]&nbsp;
[![Uploadcare stack on StackShare][badge-stack-img]][badge-stack-url]

<!-- toc -->

- [Install](#install)
- [Usage](#usage)
  - [Authentication](#authentication)
  - [API](#api)
  - [Settings](#settings)
  - [Pagination](#pagination)
  - [Job status polling](#job-status-polling)
- [Security issues](#security-issues)
- [Feedback](#feedback)

<!-- tocstop -->

## Install

```bash
npm install @uploadcare/rest-client
```

## Usage

### Authentication

Every REST API request should be authenticated using your secret key.

According to the [spec](https://uploadcare.com/api-refs/rest-api/v0.7.0/#section/Authentication), there are two available authentication methods:

1. `Uploadcare.Simple`
2. `Uploadcare`

#### `Uploadcare.Simple` authentication method

With the [`Uploadcare.Simple`](https://uploadcare.com/api-refs/rest-api/v0.7.0/#section/Authentication/Uploadcare.Simple) authentication method, your secret key gets included in every request. This method isn't secure enough because secret key is exposed to the runtime and will be transmitted over the network.

**⚠️We strongly recommend not to use this method in production, especially on the client-side.⚠️**

Example:

```typescript
import {
  listOfFiles,
  UploadcareSimpleAuthSchema
} from '@uploadcare/rest-client'

const uploadcareSimpleAuthSchema = new UploadcareSimpleAuthSchema({
  publicKey: 'YOUR_PUBLIC_KEY',
  secretKey: 'YOUR_SECRET_KEY'
})

const result = await listOfFiles({}, { authSchema: uploadcareSimpleAuthSchema })
```

#### `Uploadcare` authentication method

With the [`Uploadcare`](https://uploadcare.com/api-refs/rest-api/v0.7.0/#section/Authentication/Uploadcare) authentication method, your secret key is used to derive signature but isn't included in every request itself.

**Builtin signature resolver**

You can use the builtin signature resolver, which automatically generates signature in-place using `crypto` module at Node.js or Web Crypto API at browsers.

```typescript
import { UploadcareAuthSchema } from '@uploadcare/rest-client'

new UploadcareAuthSchema({
  publicKey: 'YOUR_PUBLIC_KEY',
  secretKey: 'YOUR_SECRET_KEY'
})
```

**⚠️We strongly recommend not to use builtin signature resolver on the client-side.⚠️**

**Custom signature resolver**

This option is useful on the client-side to avoid secret key leak. You need to implement some backend endpoint, which will generate signature. In this case, secret key will be stored on your server only and will not be disclosed.

```typescript
import { UploadcareAuthSchema } from '@uploadcare/rest-client'

new UploadcareAuthSchema({
  publicKey: 'YOUR_PUBLIC_KEY',
  signatureResolver: async (signString) => {
    /**
     * You need to make HTTPS request to your backend endpoint,
     * which should sign the `signString` using secret key.
     */
    const response = await fetch(
      `/sign-request?signString=${encodeURIComponent(signString)}`
    )
    const signature = await response.text()
    return signature
  }
})
```

And then somewhere on your backend:

```javascript
import { createSignature } from '@uploadcare/rest-client'

app.get('/sign-request', async (req, res) => {
  const signature = await createSignature(
    'YOUR_SECREY_KEY',
    req.query.signString
  )
  res.send(signature)
})
```

### API

You can use low-level wrappers to call the API endpoints directly:

```typescript
import {
  listOfFiles,
  UploadcareSimpleAuthSchema
} from '@uploadcare/rest-client'

const uploadcareSimpleAuthSchema = new UploadcareSimpleAuthSchema({
  publicKey: 'YOUR_PUBLIC_KEY',
  secretKey: 'YOUR_SECRET_KEY'
})

const result = await listOfFiles({}, { authSchema: uploadcareSimpleAuthSchema })
```

List of all available API methods is available at the [rest-client API Reference](https://uploadcare.github.io/uploadcare-js-api-clients/rest-client/).

#### File tags

Files can carry a list of searchable string tags (API version 0.7). Use
`getTags` to read them, `replaceTags` to overwrite the whole set, and
`updateTags` to add and/or remove tags in a single atomic request:

```typescript
import {
  getTags,
  replaceTags,
  updateTags,
  UploadcareSimpleAuthSchema
} from '@uploadcare/rest-client'

const authSchema = new UploadcareSimpleAuthSchema({
  publicKey: 'YOUR_PUBLIC_KEY',
  secretKey: 'YOUR_SECRET_KEY'
})

// Read the current tags
const { tags } = await getTags({ uuid: 'FILE_UUID' }, { authSchema })

// Replace the entire tag set
await replaceTags(
  { uuid: 'FILE_UUID', tags: ['cat', 'animal'] },
  { authSchema }
)

// Add and remove tags at once (delete is applied before add)
const result = await updateTags(
  { uuid: 'FILE_UUID', add: ['dog', 'outdoor'], delete: ['cat'] },
  { authSchema }
)
// result: { tags, added, deleted }
```

See [docs][uc-file-tags] for normalization rules and limits.

#### File search

`searchFiles` queries the project's files. Every condition is optional, but at
least one is required, and conditions combine with AND:

```typescript
import {
  searchFiles,
  UploadcareSimpleAuthSchema
} from '@uploadcare/rest-client'

const authSchema = new UploadcareSimpleAuthSchema({
  publicKey: 'YOUR_PUBLIC_KEY',
  secretKey: 'YOUR_SECRET_KEY'
})

const page = await searchFiles(
  {
    tags: { all: ['cat', 'animal'], none: ['draft'] },
    isImage: true,
    sort: [{ field: 'datetimeUploaded', order: 'desc' }, { field: 'size' }],
    limit: 50
  },
  { authSchema }
)

page.total // 42
page.results[0].uuid
```

Full-text conditions are `query` (across searchable fields) and `phrase` (per
field), both needing at least 4 characters, with `fuzziness: true` for typo
tolerance. `exact` matches whole values. Everything you write is camelCase, and
the client translates it to the API's own spelling; your metadata keys and tag
values are the exception, and go out exactly as you wrote them:

```typescript
const page = await searchFiles(
  {
    exact: {
      detectedMimeType: ['image/png'],
      metadata: { color: ['red', 'blue'] }
    },
    phrase: { originalFilename: 'invoice' },
    datetimeUploaded: { gte: new Date('2026-01-01') },
    size: { gt: 1_000_000 }
  },
  { authSchema }
)

// tokens that matched, wrapped in <em>
page.results[0].highlight?.originalFilename
```

Pass `include: 'appdata'` to embed add-on data. A malformed or empty query
rejects with a `RestClientValidationError`, which lists what the server objected
to, keyed by field. It extends `RestClientError`, so a `catch` block that already
checks for that still matches:

```typescript
import {
  isRestClientValidationError,
  searchFiles
} from '@uploadcare/rest-client'

try {
  await searchFiles({ query: 'abc' }, { authSchema })
} catch (error) {
  if (isRestClientValidationError(error)) {
    error.errors // { query: ['Must be at least 4 characters.'] }
    error.message // '[400 Bad Request] query: Must be at least 4 characters.'
  }
}
```

Errors that span more than one field, and the empty-query case, arrive under
`nonFieldErrors`. Field names follow the same casing rule as the options.

Results paginate through `limit` and `offset`, so `searchFiles` works with the
[pagination helpers](#pagination) below. Pass an explicit `sort` when you
paginate: the default relevance order is not stable between pages, so a walk
without one can hand back a file an earlier page already gave you. The API also
requires `offset + limit` to stay under 1000, which ends a walk at that point
however many files match:

```typescript
import { paginate, searchFiles } from '@uploadcare/rest-client'

const pages = paginate(searchFiles)(
  {
    tags: { any: ['cat'] },
    sort: [{ field: 'datetimeUploaded', order: 'desc' }],
    limit: 100
  },
  { authSchema }
)

for await (const page of pages) {
  console.log(page.results.length)
}
```

Newly uploaded files are indexed asynchronously, so expect a few seconds before
one turns up in results. See [docs][uc-file-search] for the full condition
reference, and the [API Reference][api-reference] for every option and its type.

### Settings

List of all available Settings is available at the [rest-client API Reference](https://uploadcare.github.io/uploadcare-js-api-clients/rest-client/modules#UserSettings).

#### Request deadlines and cancellation

A serverless handler can give a file lookup 15 seconds and return `null` on cancellation. Pass the incoming request’s `signal` if the lookup should also stop when the caller disconnects.

```typescript
import {
  type ApiRequestSettings,
  CancelError,
  fileInfo
} from '@uploadcare/rest-client'

export async function lookupFile(
  uuid: string,
  authSchema: ApiRequestSettings['authSchema'],
  signal?: AbortSignal
) {
  try {
    return await fileInfo({ uuid }, { authSchema, timeout: 15000, signal })
  } catch (error) {
    if (error instanceof CancelError) return null
    throw error
  }
}
```

Both settings are optional. `timeout` is a single budget in milliseconds for all HTTP attempts, retry waits and reading the response body. It starts after request headers are prepared. Omit it for no deadline. A timeout rejects with `CancelError('Timed out')`. Set `timeout` to `0` to cancel before sending.

Each REST request gets its own deadline. `pollOptions.timeout` still controls the polling loop separately. Cancelling a request does not undo work the server already accepted.

### Pagination

Three API methods paginate: `listOfFiles`, `listOfGroups` and `searchFiles`. You can use one of those methods below to paginate over. Note that search caps `offset + limit` at 1000, so a walk over search results ends there however large `total` is.

#### Using async generator and `paginate()` helper

```typescript
import { listOfFiles, paginate } from '@uploadcare/rest-client'

const uploadcareSimpleAuthSchema = new UploadcareSimpleAuthSchema({
  publicKey: 'YOUR_PUBLIC_KEY',
  secretKey: 'YOUR_SECRET_KEY'
})

const paginatedListOfFiles = paginate(listOfFiles)
const pages = paginatedListOfFiles(
  {},
  { authSchema: uploadcareSimpleAuthSchema }
)

for await (const page of pages) {
  console.log(page)
}
```

#### Using `Paginator` class

```typescript
import { listOfFiles, Paginator } from '@uploadcare/rest-client'

const uploadcareSimpleAuthSchema = new UploadcareSimpleAuthSchema({
  publicKey: 'YOUR_PUBLIC_KEY',
  secretKey: 'YOUR_SECRET_KEY'
})

const paginator = new Paginator(
  listOfFiles,
  {},
  { authSchema: uploadcareSimpleAuthSchema }
)

while (paginator.hasNextPage()) {
  const page = await paginator.next()
  console.log(page)
}

while (paginator.hasPrevPage()) {
  const page = await paginator.prev()
  console.log(page)
}

console.log(paginator.getCurrentPage())
```

Check out the [rest-client API Reference](https://uploadcare.github.io/uploadcare-js-api-clients/rest-client/classes/Paginator) for the `Paginator`.

#### Job status polling

There are two helpers to do job status polling using Conversion API or Addons API: `conversionJobPoller` and `addonJobPoller`.

##### Conversion API

```ts
import {
  conversionJobPoller,
  ConversionType,
  UploadcareSimpleAuthSchema
} from '@uploadcare/rest-client'

const uploadcareSimpleAuthSchema = new UploadcareSimpleAuthSchema({
  publicKey: 'YOUR_PUBLIC_KEY',
  secretKey: 'YOUR_SECRET_KEY'
})

const abortController = new AbortController()
// abortController.abort()

const jobs = await conversionJobPoller(
  {
    type: ConversionType.VIDEO,
    // type: ConversionType.DOCUMENT,
    onRun: (response) => console.log(response), // called when job is started
    onStatus: (response) => console.log(response), // called on every job status request
    paths: [':uuid/video/-/size/x720/', ':uuid/video/-/size/x360/'],
    store: false,
    pollOptions: {
      signal: abortController.signal
    }
  },
  { authSchema: uploadcareSimpleAuthSchema }
)

const results = Promise.allSettled(jobs)

console.log(results)
```

##### Addons API

```ts
import {
  addonJobPoller,
  AddonName,
  UploadcareSimpleAuthSchema
} from '@uploadcare/rest-client'

const uploadcareSimpleAuthSchema = new UploadcareSimpleAuthSchema({
  publicKey: 'YOUR_PUBLIC_KEY',
  secretKey: 'YOUR_SECRET_KEY'
})

const abortController = new AbortController()
// abortController.abort()

const result = await addonJobPoller(
  {
    addonName: AddonName.UC_CLAMAV_VIRUS_SCAN,
    // addonName: AddonName.AWS_REKOGNITION_DETECT_LABELS,
    // addonName: AddonName.REMOVE_BG,
    onRun: (response) => console.log(response), // called when job is started
    onStatus: (response) => console.log(response), // called on every job status request
    target: ':uuid',
    params: {
      purge_infected: false
    },
    pollOptions: {
      signal: abortController.signal
    }
  },
  testSettings
)

console.log(result)
```

## Security issues

If you think you ran into something in Uploadcare libraries that might have
security implications, please hit us up at
[bugbounty@uploadcare.com][uc-email-bounty] or Hackerone.

We'll contact you personally in a short time to fix an issue through co-op and
prior to any public disclosure.

## Feedback

Issues and PRs are welcome. You can provide your feedback or drop us a support
request at [hello@uploadcare.com][uc-email-hello].

[uc-email-bounty]: mailto:bugbounty@uploadcare.com
[uc-email-hello]: mailto:hello@uploadcare.com
[badge-stack-img]: https://img.shields.io/badge/tech-stack-0690fa.svg?style=flat
[badge-stack-url]: https://stackshare.io/uploadcare/stacks/
[badge-release-img]: https://img.shields.io/github/release/uploadcare/uploadcare-js-api-clients.svg
[badge-release-url]: https://github.com/uploadcare/uploadcare-js-api-clients/releases
[npm-img]: http://img.shields.io/npm/v/@uploadcare/rest-client.svg
[npm-url]: https://www.npmjs.org/package/@uploadcare/rest-client
[badge-build]: https://github.com/uploadcare/uploadcare-js-api-clients/actions/workflows/checks.yml/badge.svg
[build-url]: https://github.com/uploadcare/uploadcare-js-api-clients/actions/workflows/checks.yml
[uc-docs-rest-api]: https://uploadcare.com/api-refs/rest-api/v0.7.0/?utm_source=github&utm_campaign=uploadcare-js-api-clients
[uc-file-tags]: https://uploadcare.com/docs/file-tags/
[uc-file-search]: https://uploadcare.com/docs/file-search/
[api-reference]: https://uploadcare.github.io/uploadcare-js-api-clients/rest-client/
