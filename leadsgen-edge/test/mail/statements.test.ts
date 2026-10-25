import { describe, expect, it } from 'vitest'
import {
  CLAIM_DUE_SQL,
  CLAIM_INLINE_SQL,
  FINALIZE_FAILED_SQL,
  FINALIZE_REQUEUE_SQL,
  FINALIZE_SENT_SQL,
  LOAD_ATTACHMENTS_SQL,
  LOAD_CLAIMED_SQL,
  LOAD_PAUSE_SQL,
  MARK_ATTEMPT_SQL,
  OUTREACH_ATTACH_RESUME_SQL,
  OUTREACH_CREATE_CLAIMED_SQL,
  OUTREACH_CREATED_STATUS_SQL,
  RESERVE_QUOTA_SQL,
  REVERT_INLINE_CLAIM_SQL,
  SUPPRESSED_FOR_MESSAGE_SQL,
  SWEEP_EXPIRED_LEASES_SQL,
} from '../../src/mail/claims'
import {
  CAMPAIGN_ACTIVATE_DUE_SQL,
  CAMPAIGN_CANCEL_CAMPAIGN_SQL,
  CAMPAIGN_CANCEL_MESSAGES_SQL,
  CAMPAIGN_CANCEL_PENDING_SQL,
  CAMPAIGN_CANCEL_QUEUED_SQL,
  CAMPAIGN_COMPLETE_SQL,
  CAMPAIGN_LAUNCH_SQL,
  CAMPAIGN_MATERIALIZE_ATTACHMENTS_SQL,
  CAMPAIGN_MISSING_COUNT_SQL,
  CAMPAIGN_PAUSE_SQL,
  CAMPAIGN_PENDING_RECIPIENTS_SQL,
  CAMPAIGN_RESUME_GUARDED_SQL,
  CAMPAIGN_RESUME_SQL,
  CAMPAIGN_SKIP_MISSING_GUARDED_SQL,
  CAMPAIGN_SKIP_MISSING_SQL,
} from '../../src/mail/campaigns-repo'
import {
  CLEANUP_MAIL_DRAFTS_SQL,
  CLEANUP_MAIL_HTML_SQL,
  CLEANUP_MAIL_INBOUND_BLOBS_MARK_SQL,
  CLEANUP_MAIL_INBOUND_BLOBS_SQL,
  CLEANUP_MAIL_INBOUND_ROWS_SQL,
  CLEANUP_MAIL_ORPHAN_DELETE_SQL,
  CLEANUP_MAIL_ORPHANS_SQL,
  CLEANUP_MAIL_WEBHOOKS_SQL,
} from '../../src/mail/cleanup'
import {
  CAMPAIGN_BOUNCE_STATS_SQL,
  CAMPAIGN_MARK_MATERIALIZED_SQL,
  CAMPAIGN_MATERIALIZE_MESSAGE_SQL,
  CAMPAIGN_MATERIALIZE_RECIPIENT_SQL,
  CAMPAIGN_SKIP_RECIPIENT_SQL,
  CAMPAIGNS_RUNNING_SQL,
  UNRESERVED_DUE_COST_SQL,
} from '../../src/mail/materialize'
import { INBOUND_INSERT_HEADERS_SQL } from '../../src/inbound/store'
import {
  SUPPRESSION_INSERT_SQL,
  WEBHOOK_DELIVERY_UPDATE_SQL,
  WEBHOOK_EVENT_INSERT_SQL,
  WEBHOOK_MESSAGE_ID_SQL,
} from '../../src/webhooks/resend-events'
import { MAIL_COUNTS_SQL } from '../../src/mail/counts'
import { HOOK_RECIPIENT_SENT_SQL } from '../../src/mail/kind-hooks'
import { PROVIDER_HEALTH_UPDATE_SQL } from '../../src/mail/provider-health'
import { QUOTA_CAP_SQL, QUOTA_USAGE_SQL } from '../../src/mail/quota'
import { SUPPRESSED_AMONG_SQL } from '../../src/mail/suppressions'
import statementsSql from '../foundation/statements.sql?raw'

function parseStatements(text: string): Record<string, string> {
  const statements: Record<string, string> = {}
  for (const chunk of text.split(/^-- stmt: /m)) {
    const trimmed = chunk.trim()
    if (trimmed === '') continue
    const newline = trimmed.indexOf('\n')
    statements[trimmed.slice(0, newline).trim()] = trimmed.slice(newline + 1)
  }
  return statements
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().replace(/;$/, '')
}

const DESIGN = parseStatements(statementsSql)

describe('mail SQL equals the validated design statements', () => {
  it.each([
    ['claim_due', CLAIM_DUE_SQL],
    ['claim_inline', CLAIM_INLINE_SQL],
    ['revert_inline_claim', REVERT_INLINE_CLAIM_SQL],
    ['reserve_quota', RESERVE_QUOTA_SQL],
    ['mark_attempt', MARK_ATTEMPT_SQL],
    ['load_attachments', LOAD_ATTACHMENTS_SQL],
    ['suppressed_for_message', SUPPRESSED_FOR_MESSAGE_SQL],
    ['load_pause', LOAD_PAUSE_SQL],
    ['finalize_sent', FINALIZE_SENT_SQL],
    ['finalize_requeue', FINALIZE_REQUEUE_SQL],
    ['finalize_failed', FINALIZE_FAILED_SQL],
    ['hook_recipient_sent', HOOK_RECIPIENT_SENT_SQL],
    ['sweep_expired_leases', SWEEP_EXPIRED_LEASES_SQL],
    ['outreach_create_claimed', OUTREACH_CREATE_CLAIMED_SQL],
    ['outreach_attach_resume', OUTREACH_ATTACH_RESUME_SQL],
    ['outreach_created_status', OUTREACH_CREATED_STATUS_SQL],
    ['quota_usage', QUOTA_USAGE_SQL],
    ['quota_cap', QUOTA_CAP_SQL],
    ['suppressed_among', SUPPRESSED_AMONG_SQL],
    ['provider_health_update', PROVIDER_HEALTH_UPDATE_SQL],
    ['mail_counts', MAIL_COUNTS_SQL],
    ['campaign_launch', CAMPAIGN_LAUNCH_SQL],
    ['campaign_activate_due', CAMPAIGN_ACTIVATE_DUE_SQL],
    ['campaign_pause', CAMPAIGN_PAUSE_SQL],
    ['campaign_resume', CAMPAIGN_RESUME_SQL],
    ['campaign_complete', CAMPAIGN_COMPLETE_SQL],
    ['campaign_cancel_campaign', CAMPAIGN_CANCEL_CAMPAIGN_SQL],
    ['campaign_cancel_pending', CAMPAIGN_CANCEL_PENDING_SQL],
    ['campaign_cancel_messages', CAMPAIGN_CANCEL_MESSAGES_SQL],
    ['campaign_cancel_queued', CAMPAIGN_CANCEL_QUEUED_SQL],
    ['campaign_missing_count', CAMPAIGN_MISSING_COUNT_SQL],
    ['campaign_skip_missing', CAMPAIGN_SKIP_MISSING_SQL],
    ['campaign_pending_recipients', CAMPAIGN_PENDING_RECIPIENTS_SQL],
    ['campaign_materialize_attachments', CAMPAIGN_MATERIALIZE_ATTACHMENTS_SQL],
    ['campaigns_running', CAMPAIGNS_RUNNING_SQL],
    ['unreserved_due_cost', UNRESERVED_DUE_COST_SQL],
    ['campaign_bounce_stats', CAMPAIGN_BOUNCE_STATS_SQL],
    ['campaign_materialize_message', CAMPAIGN_MATERIALIZE_MESSAGE_SQL],
    ['campaign_materialize_recipient', CAMPAIGN_MATERIALIZE_RECIPIENT_SQL],
    ['campaign_skip_recipient', CAMPAIGN_SKIP_RECIPIENT_SQL],
    ['campaign_mark_materialized', CAMPAIGN_MARK_MATERIALIZED_SQL],
    ['inbound_insert_headers', INBOUND_INSERT_HEADERS_SQL],
    ['webhook_event_insert', WEBHOOK_EVENT_INSERT_SQL],
    ['webhook_delivery_update', WEBHOOK_DELIVERY_UPDATE_SQL],
    ['webhook_message_id', WEBHOOK_MESSAGE_ID_SQL],
    ['suppression_insert', SUPPRESSION_INSERT_SQL],
    ['cleanup_mail_webhooks', CLEANUP_MAIL_WEBHOOKS_SQL],
    ['cleanup_mail_drafts', CLEANUP_MAIL_DRAFTS_SQL],
    ['cleanup_mail_html', CLEANUP_MAIL_HTML_SQL],
    ['cleanup_mail_inbound_blobs_mark', CLEANUP_MAIL_INBOUND_BLOBS_MARK_SQL],
    ['cleanup_mail_inbound_blobs', CLEANUP_MAIL_INBOUND_BLOBS_SQL],
    ['cleanup_mail_inbound_rows', CLEANUP_MAIL_INBOUND_ROWS_SQL],
    ['cleanup_mail_orphans', CLEANUP_MAIL_ORPHANS_SQL],
    ['cleanup_mail_orphan_delete', CLEANUP_MAIL_ORPHAN_DELETE_SQL],
  ])('%s', (name, sql) => {
    expect(DESIGN[name], `design statement ${name}`).toBeDefined()
    expect(normalize(sql)).toBe(normalize(DESIGN[name]))
  })
})

describe('load_claimed keeps the design statement and only adds the creator name', () => {
  it('selects u.name next to u.email', () => {
    expect(DESIGN.load_claimed).toBeDefined()
    expect(normalize(LOAD_CLAIMED_SQL)).toBe(
      normalize(DESIGN.load_claimed).replace(
        'u.email AS created_by_email',
        'u.email AS created_by_email, u.name AS created_by_name',
      ),
    )
  })
})

describe('guarded variants keep the design statement and only add a condition', () => {
  it.each([
    [CAMPAIGN_RESUME_SQL, CAMPAIGN_RESUME_GUARDED_SQL],
    [CAMPAIGN_SKIP_MISSING_SQL, CAMPAIGN_SKIP_MISSING_GUARDED_SQL],
  ])('%#', (design, guarded) => {
    expect(normalize(guarded).startsWith(`${normalize(design)} AND `)).toBe(true)
  })
})
