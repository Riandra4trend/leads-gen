import type { Budget } from '../lib/budget'
import { legacy } from '../lib/errors'
import { batchSlug } from './batch-slug'
import { industryTokens } from './directory-parse'
import {
  ensureBatch,
  exploreBatch,
  MAX_INDUSTRY_TOKENS,
  type DirectoryDeps,
} from './directory-store'
import { rustTrim } from './text'
import type { ExploreQuery, ExploreResult, HuntCriteria } from './types'

// Rust `HuntUseCase::explore`: blank batch, then the slug, then the directory (the D1 cache), then
// the filtered, annotated, searched, sorted and paged view.
export async function explore(
  deps: DirectoryDeps,
  budget: Budget,
  criteria: HuntCriteria,
  query: ExploreQuery,
  now: number,
): Promise<ExploreResult> {
  if (rustTrim(criteria.batch) === '') throw legacy.invalidInput('batch must not be empty')
  const slug = batchSlug(criteria.batch)
  const tokens = industryTokens(criteria.industry)
  if (tokens.length > MAX_INDUSTRY_TOKENS) throw legacy.invalidInput('too many industry keywords')
  await ensureBatch(deps, budget, slug, criteria.batch, now)
  return exploreBatch(deps.db, slug, criteria.team_size, tokens, query)
}
