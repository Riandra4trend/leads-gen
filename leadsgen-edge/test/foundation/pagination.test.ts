import { describe, expect, it } from 'vitest'
import { pageMeta, pageRequest, slicePage } from '../../src/lib/pagination'

describe('pagination (port of page_request_clamps_and_computes_meta)', () => {
  it('clamps page and per_page', () => {
    const request = pageRequest(0, 1000)
    expect(request.page).toBe(1)
    expect(request.perPage).toBe(100)
    expect(pageRequest(undefined, 0).perPage).toBe(1)
    expect(pageRequest()).toEqual({ page: 1, perPage: 20, offset: 0 })
  })

  it('computes total pages and offsets', () => {
    expect(pageMeta(pageRequest(3, 10), 25).total_pages).toBe(3)
    expect(pageRequest(3, 10).offset).toBe(20)
    expect(pageMeta(pageRequest(), 0)).toEqual({ page: 1, per_page: 20, total: 0, total_pages: 1 })
  })

  it('slices a page and reports the full total', () => {
    const page = slicePage([1, 2, 3, 4, 5], pageRequest(2, 2))
    expect(page.data).toEqual([3, 4])
    expect(page.pagination.total).toBe(5)
  })

  it('returns an empty page past the end with the requested page echoed', () => {
    const page = slicePage([1, 2, 3], pageRequest(9, 2))
    expect(page.data).toEqual([])
    expect(page.pagination).toEqual({ page: 9, per_page: 2, total: 3, total_pages: 2 })
  })
})
