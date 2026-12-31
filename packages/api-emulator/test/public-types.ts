/**
 * What users build themselves has to keep type checking: a required field more
 * breaks them in a minor release. `tsc` checks this, as part of the build, so it
 * is no `.test.ts`: the root tsconfig leaves those out, and Vitest drops types.
 */
import type { StoredFile } from '../src/index.js'

/** A file as in 6.25, before the REST API. */
export const storedFile: StoredFile = {
  uuid: '49b4c5a1-31b3-4349-ba07-d97a2d883c37',
  name: 'a.jpg',
  size: 0,
  mimeType: 'image/jpeg',
  bytes: new Uint8Array(),
  isStored: true
}
