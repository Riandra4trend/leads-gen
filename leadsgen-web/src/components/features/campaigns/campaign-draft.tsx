import { useQueryClient } from '@tanstack/react-query'
import { useBlocker } from '@tanstack/react-router'
import { RocketIcon } from 'lucide-react'
import { useCallback, useMemo, useState, type ComponentProps } from 'react'
import { toast } from 'sonner'
import { campaignKeys, campaignsService, useUpdateCampaign, type TCampaign } from '@/apis/campaigns'
import { useIdentities, type TIdentity } from '@/apis/identities'
import { useSettings } from '@/apis/settings'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { errorCode, errorFields, errorMessage } from '@/libs/axios'
import { fieldErrorsFor } from '@/libs/form'
import {
  campaignContentSchema,
  contentDefaults,
  sameContent,
  sameContentValues,
  toCampaignUpdate,
} from './campaign-builder'
import { CampaignContentStep } from './campaign-content-step'
import { CampaignHeader } from './campaign-header'
import { CampaignRecipientsStep } from './campaign-recipients-step'
import { CampaignReviewStep } from './campaign-review-step'
import { CAMPAIGN_STEPS, type TCampaignSearch, type TCampaignStep } from './campaigns-search'
import { useCampaignContentForm } from './use-campaign-content-form'

const NO_IDENTITIES: TIdentity[] = []
const NO_DOMAINS: string[] = []
const CONTENT_FIELDS = [
  'name',
  'from_address',
  'from_name',
  'reply_to',
  'subject_template',
  'body_template',
  'include_opt_out',
  'opt_out_text',
  'throttle_per_minute',
  'attachments',
] as const

type TSaveResult = 'saved' | 'unchanged' | 'failed'

type TCampaignDraftHeader = Omit<ComponentProps<typeof CampaignHeader>, 'campaign' | 'launch'>

type TCampaignDraftProps = {
  campaign: TCampaign
  search: TCampaignSearch
  onSearchChange: (patch: Partial<TCampaignSearch>) => void
  header: TCampaignDraftHeader
}

export function CampaignDraft(props: TCampaignDraftProps) {
  const identities = useIdentities()
  const { data: settings } = useSettings()
  if (identities.isPending) {
    return (
      <>
        <CampaignHeader campaign={props.campaign} {...props.header} />
        <Skeleton className={cn(PAGE_GUTTER, 'mb-6 h-96')} />
      </>
    )
  }
  return (
    <CampaignDraftEditor
      {...props}
      identities={identities.data ?? NO_IDENTITIES}
      domains={settings?.sender_domains ?? NO_DOMAINS}
    />
  )
}

type TCampaignDraftEditorProps = TCampaignDraftProps & {
  identities: TIdentity[]
  domains: string[]
}

function serverFieldErrors(fields: Record<string, string>) {
  const renamed = Object.fromEntries(
    Object.entries(fields).map(([path, message]) => [
      path.replace(/^attachment_ids/, 'attachments'),
      message,
    ]),
  )
  return fieldErrorsFor(renamed, CONTENT_FIELDS)
}

function CampaignDraftEditor({
  campaign,
  search,
  onSearchChange,
  header,
  identities,
  domains,
}: TCampaignDraftEditorProps) {
  const queryClient = useQueryClient()
  const update = useUpdateCampaign()
  const [base, setBase] = useState(campaign)
  const [conflict, setConflict] = useState(false)
  const defaults = useMemo(() => contentDefaults(base), [base])
  const schema = useMemo(() => campaignContentSchema(domains), [domains])
  const form = useCampaignContentForm(defaults, schema)
  const step: TCampaignStep = search.step ?? 'content'

  const unsaved = useCallback(
    () => !sameContentValues(form.state.values, defaults),
    [form, defaults],
  )
  const shouldBlockFn = useCallback(
    ({ current, next }: { current: { pathname: string }; next: { pathname: string } }) =>
      current.pathname !== next.pathname && unsaved(),
    [unsaved],
  )
  const blocker = useBlocker({ shouldBlockFn, enableBeforeUnload: unsaved, withResolver: true })

  const saveContent = async (): Promise<TSaveResult> => {
    if (!unsaved()) {
      return 'unchanged'
    }
    if (conflict) {
      return 'failed'
    }
    await form.handleSubmit()
    if (!form.state.isSubmitSuccessful) {
      return 'failed'
    }
    if (!sameContent(base, campaign)) {
      setConflict(true)
      return 'failed'
    }
    try {
      const saved = await update.mutateAsync({
        id: campaign.id,
        ...toCampaignUpdate(form.state.values, campaign.version),
      })
      setBase(saved)
      form.reset(contentDefaults(saved))
      return 'saved'
    } catch (error) {
      const code = errorCode(error)
      if (code === 'version_conflict') {
        setConflict(true)
      } else if (code === 'validation_failed') {
        form.setErrorMap({ onSubmit: { fields: serverFieldErrors(errorFields(error)) } })
        toast.error('Fix the highlighted fields', { description: errorMessage(error) })
      } else {
        if (code === 'invalid_state') {
          void queryClient.invalidateQueries({ queryKey: campaignKeys.detail(campaign.id) })
        }
        toast.error('Could not save the campaign', { description: errorMessage(error) })
      }
      return 'failed'
    }
  }

  const reload = async () => {
    try {
      const fresh = await queryClient.fetchQuery({
        queryKey: campaignKeys.detail(campaign.id),
        queryFn: () => campaignsService.get(campaign.id).then((res) => res.data),
        staleTime: 0,
      })
      setBase(fresh)
      form.reset(contentDefaults(fresh))
      setConflict(false)
    } catch (error) {
      toast.error('Could not reload the campaign', { description: errorMessage(error) })
    }
  }

  const goToStep = async (next: TCampaignStep) => {
    if (next === step || update.isPending) {
      return
    }
    if (step === 'content' && (await saveContent()) === 'failed') {
      return
    }
    onSearchChange({
      step: next === 'content' ? undefined : next,
      rq: undefined,
      page: undefined,
      row: undefined,
    })
  }

  return (
    <>
      <CampaignHeader
        campaign={campaign}
        {...header}
        launch={
          step !== 'review' && (
            <Button
              size="sm"
              disabled={update.isPending || conflict}
              onClick={() => void goToStep('review')}
            >
              <RocketIcon />
              Review and launch
            </Button>
          )
        }
      />
      <Tabs
        value={step}
        onValueChange={(value) => {
          const next = CAMPAIGN_STEPS.find((item) => item === value)
          if (next) {
            void goToStep(next)
          }
        }}
        className={PAGE_GUTTER}
      >
        <TabsList
          variant="line"
          className="max-w-full [scrollbar-width:none] justify-start overflow-x-auto overflow-y-hidden pb-1.5 group-data-horizontal/tabs:h-9"
        >
          <TabsTrigger value="content">1. Message</TabsTrigger>
          <TabsTrigger value="recipients">
            2. Recipients
            <Badge variant="secondary" className="tabular-nums">
              {campaign.counts.total}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="review">
            3. Review<span className="hidden sm:inline"> and launch</span>
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {step === 'content' && (
        <CampaignContentStep
          campaign={campaign}
          form={form}
          saved={defaults}
          identities={identities}
          domains={domains}
          saving={update.isPending}
          conflict={conflict}
          onReload={() => void reload()}
          onSave={() =>
            void saveContent().then((result) => {
              if (result === 'saved') {
                toast('Changes saved')
              }
            })
          }
          onContinue={() => void goToStep('recipients')}
        />
      )}
      {step === 'recipients' && (
        <CampaignRecipientsStep
          campaign={campaign}
          search={search}
          onSearchChange={onSearchChange}
          onContinue={() => void goToStep('review')}
        />
      )}
      {step === 'review' && (
        <CampaignReviewStep
          campaign={campaign}
          onEdit={(next) => void goToStep(next)}
          onLaunched={() => onSearchChange({ step: undefined, rq: undefined, page: undefined })}
        />
      )}
      <ConfirmDialog
        open={blocker.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open) {
            blocker.reset?.()
          }
        }}
        title="Leave without saving?"
        description="Your changes to the message are not saved yet."
        confirmLabel="Leave"
        destructive
        onConfirm={() => blocker.proceed?.()}
      />
    </>
  )
}
