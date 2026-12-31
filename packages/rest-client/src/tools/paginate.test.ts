import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest'
import { listOfFiles } from '../api/file/listOfFiles'
import { listOfGroups } from '../api/group/listOfGroups'
import { UploadcareSimpleAuthSchema } from '../auth/UploadcareSimpleAuthSchema'
import type { UserSettings } from '../settings'
import { paginate, Paginator } from './paginate'
import { testSettings } from '../../test/helpers'

vi.setConfig({ testTimeout: 30000 })

describe('paginate', () => {
  it('should iterate over all the pages', async () => {
    const paginatedListOfFiles = paginate(listOfFiles)
    expect.hasAssertions()
    for await (const page of paginatedListOfFiles({}, testSettings)) {
      expect(page.results).toBeTruthy()
      expect(page.results.length).toBeGreaterThan(0)
    }
  })
})

describe('Paginator', () => {
  describe('next()', () => {
    it('should return first page on initial next() call', async () => {
      const paginator = new Paginator(listOfFiles, {}, testSettings)
      const page = (await paginator.next()) as Awaited<
        ReturnType<typeof listOfFiles>
      >
      expect(page).toBeTruthy()
      expect(page.results).toBeTruthy()
      expect(page.results.length).toBeGreaterThan(0)
    })

    it('should return next page', async () => {
      const paginator = new Paginator(listOfFiles, {}, testSettings)
      const firstPage = (await paginator.next()) as Awaited<
        ReturnType<typeof listOfFiles>
      >
      const secondPage = (await paginator.next()) as Awaited<
        ReturnType<typeof listOfFiles>
      >

      expect(firstPage).toBeTruthy()
      expect(firstPage.results).toBeTruthy()
      expect(firstPage.results.length).toBeGreaterThan(0)

      expect(secondPage).toBeTruthy()
      expect(secondPage.results).toBeTruthy()
      expect(secondPage.results.length).toBeGreaterThan(0)

      expect(firstPage).not.toEqual(secondPage)
    })
  })

  describe('prev()', () => {
    it('should return prev page', async () => {
      const paginator = new Paginator(listOfFiles, {}, testSettings)
      const firstPage = (await paginator.next()) as Awaited<
        ReturnType<typeof listOfFiles>
      >
      await paginator.next()
      const prevPage = (await paginator.prev()) as Awaited<
        ReturnType<typeof listOfFiles>
      >

      expect(prevPage).toBeTruthy()
      expect(prevPage.results).toBeTruthy()
      expect(prevPage.results.length).toBeGreaterThan(0)

      // Not the links: the API writes the same one in another order.
      expect(prevPage.results).toEqual(firstPage.results)
    })

    it('should return the page before, not the first one', async () => {
      const paginator = new Paginator(listOfFiles, { limit: 1 }, testSettings)
      const pages = [
        await paginator.next(),
        await paginator.next(),
        await paginator.next()
      ]
      const uuids = pages.map((page) => page?.results[0]?.uuid)
      expect(new Set(uuids).size).toBe(3)
      expect(uuids).not.toContain(undefined)

      expect((await paginator.prev())?.results[0].uuid).toBe(uuids[1])
    })

    it('should return null if there is no prev page', async () => {
      const paginator = new Paginator(listOfFiles, {}, testSettings)
      await paginator.next()
      await paginator.next()
      await paginator.prev()
      await expect(paginator.prev()).resolves.toEqual(null)
    })
  })

  describe('hasPrevPage()', () => {
    it('should return false right after construction', async () => {
      const paginator = new Paginator(listOfFiles, {}, testSettings)
      expect(paginator.hasPrevPage()).toBeFalsy()
    })

    it('should return true if prev page is available', async () => {
      const paginator = new Paginator(listOfFiles, {}, testSettings)
      await paginator.next()
      await paginator.next()
      expect(paginator.hasPrevPage()).toBeTruthy()
    })
  })

  describe('hasNextPage()', () => {
    it('should return true right after construction', async () => {
      const paginator = new Paginator(listOfFiles, {}, testSettings)
      expect(paginator.hasNextPage()).toBeTruthy()
    })

    it('should return false on the last page', async () => {
      const paginator = new Paginator(
        listOfFiles,
        { stored: true },
        testSettings
      )
      while (await paginator.next()) {
        // noop
      }
      expect(paginator.hasNextPage()).toBeFalsy()
    })
  })

  describe('getCurrentPage()', () => {
    it('should return null right after construction', async () => {
      const paginator = new Paginator(listOfFiles, {}, testSettings)
      expect(paginator.getCurrentPage()).toBe(null)
    })

    it('should return current page', async () => {
      const paginator = new Paginator(listOfFiles, {}, testSettings)
      const firstPage = (await paginator.next()) as Awaited<
        ReturnType<typeof listOfFiles>
      >
      expect(paginator.getCurrentPage()).toEqual(firstPage)
      const secondPage = (await paginator.next()) as Awaited<
        ReturnType<typeof listOfFiles>
      >
      expect(paginator.getCurrentPage()).toEqual(secondPage)
    })
  })

  describe('generator()', () => {
    it('should return generator', async () => {
      const paginator = new Paginator(listOfFiles, {}, testSettings)
      const generator = paginator.generator()
      const result = await generator.next()
      const page = result.value as Awaited<ReturnType<typeof listOfFiles>>
      expect(page.results).toBeTruthy()
      expect(page.results.length).toBeGreaterThan(0)
    })
  })

  describe('updateOptions()', () => {
    it('should update options', async () => {
      const paginator = new Paginator(
        listOfFiles,
        { stored: false, removed: true },
        testSettings
      )
      paginator.updateOptions({ stored: true, removed: false })
      // TODO: check if it's really working
    })
  })
})

/**
 * Three pages of one item each, from a server of the test's own that finds a
 * page the way the API does: it starts at `from`, or ends at `to`. The test
 * project can't have three groups for sure, as every run deletes them.
 */
describe('Paginator over three fixed pages', () => {
  const items = ['2026-01-01', '2026-01-02', '2026-01-03'].map((date) => ({
    id: date,
    uuid: date
  }))
  const queries: string[] = []
  const server = createServer((request, response) => {
    const { origin, pathname, searchParams } = new URL(
      request.url ?? '/',
      'http://localhost'
    )
    queries.push(searchParams.toString())
    const at = searchParams.get('from') ?? searchParams.get('to')
    const index = at ? items.findIndex(({ id }) => id === at) : 0
    const link = (cursor: string, item?: { id: string }) =>
      item ? `${origin}${pathname}?limit=1&offset=0&${cursor}=${item.id}` : null
    response.setHeader('content-type', 'application/json')
    response.end(
      JSON.stringify({
        next: link('from', items[index + 1]),
        previous: link('to', items[index - 1]),
        total: items.length,
        per_page: 1,
        results: items.slice(index, index + 1)
      })
    )
  })
  const settings = {
    authSchema: new UploadcareSimpleAuthSchema({
      publicKey: 'a',
      secretKey: 'b'
    })
  }
  let apiBaseURL = ''

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    apiBaseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  })
  afterAll(() => {
    server.close()
  })

  const walks: Record<
    string,
    () => Paginator<
      object,
      UserSettings,
      { uuid?: string; id?: string },
      object
    >
  > = {
    files: () =>
      new Paginator<object, UserSettings, { uuid?: string }, object>(
        listOfFiles,
        { limit: 1 },
        { ...settings, apiBaseURL }
      ),
    groups: () =>
      new Paginator<object, UserSettings, { id?: string }, object>(
        listOfGroups,
        { limit: 1 },
        { ...settings, apiBaseURL }
      )
  }

  it.each(Object.keys(walks))('should go forth and back: %s', async (name) => {
    const paginator = walks[name]()
    const idOf = (page: Awaited<ReturnType<typeof paginator.next>>) =>
      page?.results[0]?.id ?? page?.results[0]?.uuid
    const [first, second, third] = items.map(({ id }) => id)

    expect(idOf(await paginator.next())).toBe(first)
    expect(idOf(await paginator.next())).toBe(second)
    expect(idOf(await paginator.next())).toBe(third)
    expect(await paginator.next()).toBeNull()
    expect(idOf(await paginator.prev())).toBe(second)
    expect(queries.at(-1)).toBe(`to=${second}&offset=0&limit=1`)
    expect(idOf(await paginator.prev())).toBe(first)
    expect(await paginator.prev()).toBeNull()
  })
})

describe('the options of the next page', () => {
  const pageOptionsAfter = async (
    link: string,
    options: Record<string, unknown>
  ) => {
    const seen: (typeof options)[] = []
    const list = async (asked: typeof options) => {
      seen.push(asked)
      return {
        next: link,
        previous: null,
        total: 2,
        perPage: 1,
        results: []
      }
    }
    const paginator = new Paginator(list, options, {})
    await paginator.next()
    await paginator.next()
    const pages = paginate(list)(options, {})
    await pages.next()
    await pages.next()
    expect(seen[3]).toStrictEqual(seen[1])
    return seen[1]
  }
  const from = new Date(0)

  it('should keep those a link says nothing about', async () => {
    expect(
      await pageOptionsAfter('https://example.com/?page=2', {
        from,
        to: 'there',
        offset: 5,
        page: 1
      })
    ).toStrictEqual({ from, to: 'there', offset: 5, page: '2' })
  })

  it('should drop the position a walk began at when a link has one', async () => {
    expect(
      await pageOptionsAfter('https://example.com/?to=b', {
        from,
        offset: 5,
        stored: true
      })
    ).toStrictEqual({ to: 'b', stored: true })
    expect(
      await pageOptionsAfter('https://example.com/?from=b&offset=1', {
        to: 'a',
        offset: 5
      })
    ).toStrictEqual({ from: 'b', offset: '1' })
  })
})
