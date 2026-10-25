import type { QueryClient } from '@tanstack/react-query'
import { isRedirect } from '@tanstack/react-router'
import { describe, expect, it, vi } from 'vitest'
import { hasCapability, settingsQueryOptions } from '@/apis/settings/hooks'
import type { TSettings } from '@/apis/settings/types'
import { loadSettings, requireCapability } from './index'

const RUST_SETTINGS: TSettings = {
  mailer_provider: 'Resend',
  mailer_configured: true,
  sender: 'Riandra Diva <riandradiva@weaveward.com>',
  resume_loaded: true,
  hunt_running: false,
}

const EDGE_SETTINGS: TSettings = {
  ...RUST_SETTINGS,
  capabilities: [
    'auth',
    'mail',
    'inbox',
    'campaigns',
    'templates',
    'suppressions',
    'activity',
    'profile',
    'hunt_control',
  ],
  user: { id: 'usr_1', email: 'riandradiva@weaveward.com', name: 'Riandra Diva' },
  sender_domains: ['weaveward.com'],
}

function guardContext(load: () => Promise<TSettings>) {
  const ensureQueryData = vi.fn(load)
  const queryClient = { ensureQueryData } as unknown as QueryClient
  return { ensureQueryData, context: { queryClient } }
}

async function redirectTarget(run: Promise<unknown>): Promise<string | null> {
  try {
    await run
    return null
  } catch (error) {
    expect(isRedirect(error)).toBe(true)
    return (error as { options: { to: string } }).options.to
  }
}

describe('hasCapability', () => {
  it('is false while settings are missing', () => {
    expect(hasCapability(undefined, 'mail')).toBe(false)
    expect(hasCapability(null, 'mail')).toBe(false)
  })

  it('is false for every capability on the Rust payload', () => {
    expect(hasCapability(RUST_SETTINGS, 'auth')).toBe(false)
    expect(hasCapability(RUST_SETTINGS, 'mail')).toBe(false)
    expect(hasCapability(RUST_SETTINGS, 'inbox')).toBe(false)
    expect(hasCapability(RUST_SETTINGS, 'hunt_control')).toBe(false)
  })

  it('is true for each capability the edge lists', () => {
    for (const name of EDGE_SETTINGS.capabilities ?? []) {
      expect(hasCapability(EDGE_SETTINGS, name as 'mail')).toBe(true)
    }
  })

  it('ignores unknown names from a newer server', () => {
    const settings: TSettings = { ...RUST_SETTINGS, capabilities: ['mail', 'video_calls'] }
    expect(hasCapability(settings, 'mail')).toBe(true)
    expect(hasCapability(settings, 'inbox')).toBe(false)
  })

  it('ignores a capabilities field that is not a list', () => {
    const settings = { ...RUST_SETTINGS, capabilities: 'mail,inbox' } as unknown as TSettings
    expect(hasCapability(settings, 'mail')).toBe(false)
  })
})

describe('requireCapability', () => {
  it('lets the route load when the capability is present', async () => {
    const { context, ensureQueryData } = guardContext(async () => EDGE_SETTINGS)
    expect(await redirectTarget(requireCapability('mail')({ context }))).toBeNull()
    expect(ensureQueryData).toHaveBeenCalledWith(settingsQueryOptions)
  })

  it('sends direct mail URLs on the Rust server to Explore', async () => {
    const { context } = guardContext(async () => RUST_SETTINGS)
    expect(await redirectTarget(requireCapability('mail')({ context }))).toBe('/explore')
  })

  it('redirects when only some capabilities are present', async () => {
    const { context } = guardContext(async () => ({ ...RUST_SETTINGS, capabilities: ['auth'] }))
    expect(await redirectTarget(requireCapability('inbox')({ context }))).toBe('/explore')
  })

  it('redirects to Explore when settings fail to load', async () => {
    const { context } = guardContext(() => Promise.reject(new Error('network down')))
    expect(await redirectTarget(requireCapability('mail')({ context }))).toBe('/explore')
  })
})

describe('loadSettings', () => {
  it('returns null instead of throwing', async () => {
    const { context } = guardContext(() => Promise.reject(new Error('boom')))
    await expect(loadSettings(context.queryClient)).resolves.toBeNull()
  })

  it('returns the cached settings', async () => {
    const { context } = guardContext(async () => EDGE_SETTINGS)
    await expect(loadSettings(context.queryClient)).resolves.toBe(EDGE_SETTINGS)
  })
})
