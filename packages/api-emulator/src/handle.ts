import { cdnRoutes } from './apis/cdn/index.js'
import { REST_HOST, restNotImplemented, restRoutes } from './apis/rest/index.js'
import { telemetryRoutes } from './apis/telemetry/index.js'
import { uploadRoutes } from './apis/upload/index.js'
import { hostnameOf } from './core/host.js'
import { createRouter } from './core/router.js'
import { runScenarios } from './core/scenarios.js'
import { handleOf } from './session.js'
import { sessionOf } from './state/store.js'

type Routes = (request: Request) => Promise<Response | undefined>

// The CDN's `/:uuid/*` matches nearly any path, so it goes last.
const otherRoutes = [...uploadRoutes, ...telemetryRoutes, ...cdnRoutes]
const restRouter = createRouter(restRoutes)
const others = createRouter(otherRoutes)
const all = createRouter([...restRoutes, ...otherRoutes])

/**
 * Never `undefined`, or a caller that lets unhandled requests out would reach
 * the real API.
 */
const rest: Routes = async (request) =>
  (await restRouter(request)) ?? restNotImplemented(request)

/**
 * The REST API by its host: `/files/` is a path an app's own backend may well
 * have, and `handle` sees that traffic too.
 */
const byHost: Routes = async (request) =>
  hostnameOf(request.url) === REST_HOST ? rest(request) : others(request)

const answerWith = (routes: Routes) => (request: Request) => {
  const session = sessionOf(request)
  session.requests.push(request.clone())
  return runScenarios(session.scenarios, handleOf(session), request, routes)
}

/**
 * The emulator's answer to `request`: its session's scenarios first, then the
 * routes. `undefined` for a request nothing handles. Logged to its session's
 * `requests` either way.
 */
export const handle = answerWith(byHost)

/** The first segment of every path the REST API has. */
const REST_PATH = /^\/(?:addons|convert|files|groups|project|webhooks)\//

/** By the path, or by what a REST request sends. */
const isRest = ({ headers, url }: Request) =>
  REST_PATH.test(new URL(url).pathname) ||
  /^uploadcare\b/i.test(headers.get('authorization') ?? '') ||
  /application\/vnd\.uploadcare-/i.test(headers.get('accept') ?? '')

/**
 * `handle` for `./listen`, which answers every API on one origin of its own: by
 * path. What no route has is the REST API's to refuse, if it is meant for it.
 */
export const handleOnAnyHost = answerWith(
  async (request) =>
    (await all(request)) ??
    (isRest(request) ? restNotImplemented(request) : undefined)
)
