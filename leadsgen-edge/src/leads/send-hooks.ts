import type { KindHooks, SendHookContext, SendHooks } from '../contracts/mail'
import { guardedAuditStatement } from '../lib/audit'
import { HOOK_GUARD_CONDITION, hookGuardParams } from '../lib/d1'
import { actorLabel } from './audit'

export const HOOK_OUTREACH_APPLIED_SQL = `INSERT INTO applications (yc_slug, company_name, website, contact_email, status)
SELECT ?2, ?3, ?4, ?5, 'APPLIED'
WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND status = 'sent' AND updated_at = ?6)
ON CONFLICT (yc_slug) DO UPDATE SET company_name = excluded.company_name, website = excluded.website,
  contact_email = excluded.contact_email, status = excluded.status, applied_at = CURRENT_TIMESTAMP`

// The finalize batch only applies these when its own statement kept the lease: every statement
// re-checks that the message reached `sent` at exactly this finalize's updated_at.
function appliedStatement(ctx: SendHookContext, db: D1Database): D1PreparedStatement | null {
  const recipient = ctx.to[0]
  if (ctx.ycSlug === null || recipient === undefined) return null
  return db
    .prepare(HOOK_OUTREACH_APPLIED_SQL)
    .bind(
      ctx.messageId,
      ctx.ycSlug,
      ctx.context?.company_name ?? ctx.ycSlug,
      ctx.context?.website ?? null,
      recipient,
      ctx.now,
    )
}

const outreachHooks: KindHooks = {
  onSent: (ctx, db) => {
    const applied = appliedStatement(ctx, db)
    if (applied === null) return []
    const company = ctx.context?.company_name ?? ctx.ycSlug ?? ''
    const actor = ctx.createdBy
    return [
      applied,
      guardedAuditStatement(
        db,
        {
          at: ctx.now,
          actor:
            actor === null
              ? { type: 'system' }
              : { type: 'user', userId: actor.id, email: actor.email },
          action: 'outreach.applied',
          subjectType: 'application',
          subjectId: ctx.ycSlug ?? undefined,
          summary: `${actor === null ? 'Leads Gen' : actorLabel(actor)} applied to ${company} (${ctx.to[0]})`,
          detail: { message_id: ctx.messageId, provider_id: ctx.providerId },
        },
        HOOK_GUARD_CONDITION,
        hookGuardParams(ctx),
      ),
    ]
  },
  onFailed: () => [],
  onCanceled: () => [],
}

// Hunt sends record APPLIED the same way but are audited once per run, not per message.
const huntHooks: KindHooks = {
  onSent: (ctx, db) => {
    const applied = appliedStatement(ctx, db)
    return applied === null ? [] : [applied]
  },
  onFailed: () => [],
  onCanceled: () => [],
}

export function leadsSendHooks(): Pick<SendHooks, 'outreach' | 'hunt'> {
  return { outreach: outreachHooks, hunt: huntHooks }
}
