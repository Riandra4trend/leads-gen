export const DEFAULT_PER_PAGE = 20
export const MAX_PER_PAGE = 100

export type PageRequest = { page: number; perPage: number; offset: number }
export type PageMeta = { page: number; per_page: number; total: number; total_pages: number }
export type Paginated<T> = { data: T[]; pagination: PageMeta }

export function pageRequest(page?: number | null, perPage?: number | null): PageRequest {
  const safePage = Math.max(1, page ?? 1)
  const safePerPage = Math.min(MAX_PER_PAGE, Math.max(1, perPage ?? DEFAULT_PER_PAGE))
  return { page: safePage, perPage: safePerPage, offset: (safePage - 1) * safePerPage }
}

export function pageMeta(request: PageRequest, total: number): PageMeta {
  return {
    page: request.page,
    per_page: request.perPage,
    total,
    total_pages: Math.max(1, Math.ceil(total / request.perPage)),
  }
}

export function slicePage<T>(items: readonly T[], request: PageRequest): Paginated<T> {
  return {
    data: items.slice(request.offset, request.offset + request.perPage),
    pagination: pageMeta(request, items.length),
  }
}
