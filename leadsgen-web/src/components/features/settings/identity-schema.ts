import { z } from 'zod'
import type { TIdentity, TIdentityInput } from '@/apis/identities'
import { isAllowedSender } from '@/libs/email-address'

export const MAX_DISPLAY_NAME = 100
export const MAX_SIGNATURE = 2000

export type TIdentityForm = {
  address: string
  display_name: string
  signature: string
  is_default: boolean
}

function senderMessage(domains: readonly string[]): string {
  if (domains.length === 0) {
    return 'No sender domain is configured, so no identity can send'
  }
  return `Use a lowercase address on ${domains.join(', ')}`
}

export function identitySchema(domains: readonly string[], checkAddress: boolean) {
  return z.object({
    address: z
      .string()
      .refine(
        (address) => !checkAddress || isAllowedSender(address, domains),
        senderMessage(domains),
      ),
    display_name: z.string().max(MAX_DISPLAY_NAME, `Use at most ${MAX_DISPLAY_NAME} characters`),
    signature: z.string().max(MAX_SIGNATURE, `Use at most ${MAX_SIGNATURE} characters`),
    is_default: z.boolean(),
  })
}

export function identityDefaults(
  identity: TIdentity | null,
  domains: readonly string[],
  first: boolean,
): TIdentityForm {
  if (identity) {
    return {
      address: identity.address,
      display_name: identity.display_name ?? '',
      signature: identity.signature,
      is_default: identity.is_default,
    }
  }
  return {
    address: domains[0] ? `@${domains[0]}` : '',
    display_name: '',
    signature: '',
    is_default: first,
  }
}

export function toIdentityInput(values: TIdentityForm): TIdentityInput {
  return {
    address: values.address.trim().toLowerCase(),
    display_name: values.display_name.trim() || null,
    signature: values.signature,
    is_default: values.is_default,
  }
}
