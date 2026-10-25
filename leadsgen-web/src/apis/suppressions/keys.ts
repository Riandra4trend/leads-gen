import type { TSuppressionParams } from './types'

export const suppressionKeys = {
  all: ['suppressions'] as const,
  lists: () => [...suppressionKeys.all, 'list'] as const,
  list: (params: TSuppressionParams) => [...suppressionKeys.lists(), params] as const,
}
