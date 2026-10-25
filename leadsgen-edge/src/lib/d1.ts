import type { SendHookContext } from '../contracts/mail'

export const D1_MAX_BOUND_PARAMETERS = 100

export function chunkRows<T>(rows: readonly T[], columnsPerRow: number): T[][] {
  const size = Math.max(1, Math.floor(D1_MAX_BOUND_PARAMETERS / columnsPerRow))
  const chunks: T[][] = []
  for (let i = 0; i < rows.length; i += size) chunks.push(rows.slice(i, i + size))
  return chunks
}

export function firstChanges(result: D1Result | readonly D1Result[]): number {
  const first = Array.isArray(result) ? result[0] : (result as D1Result)
  return first?.meta.changes ?? 0
}

export function isUniqueViolation(error: unknown): boolean {
  const text =
    error instanceof Error ? `${error.message} ${String(error.cause ?? '')}` : String(error)
  return /UNIQUE constraint failed/i.test(text)
}

// The 7.6 hook guard as a condition: the message reached the hook's final status at exactly the
// finalize's updated_at. Its parameters are hookGuardParams(ctx).
export const HOOK_GUARD_CONDITION =
  'EXISTS (SELECT 1 FROM messages WHERE id = ? AND status = ? AND updated_at = ?)'

export function hookGuardParams(
  ctx: Pick<SendHookContext, 'messageId' | 'finalStatus' | 'now'>,
): [string, SendHookContext['finalStatus'], number] {
  return [ctx.messageId, ctx.finalStatus, ctx.now]
}
