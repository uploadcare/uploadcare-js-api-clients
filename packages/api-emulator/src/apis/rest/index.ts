import { fileRoutes } from './files.js'
import { metadataRoutes } from './metadata.js'
import { searchRoutes } from './search.js'
import { tagsRoutes } from './tags.js'

export { REST_HOST, restNotImplemented } from './respond.js'

/** https://api.uploadcare.com, version 0.7: the file endpoints only. */
export const restRoutes = [
  ...searchRoutes,
  ...fileRoutes,
  ...metadataRoutes,
  ...tagsRoutes
]
