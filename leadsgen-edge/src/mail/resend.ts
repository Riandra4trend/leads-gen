import type { AppConfig } from '../config'
import type { Mailer } from '../contracts/mail'

export function createResendMailer(config: AppConfig, fetcher: typeof fetch): Mailer {
  void fetcher
  return {
    providerName: 'Resend',
    isConfigured: () => config.resendApiKey !== null,
    send: async () => ({
      kind: 'rejected',
      failureClass: 'config',
      httpStatus: 501,
      code: 'not_implemented',
      message: 'not implemented',
      retryAfterMs: null,
      quotaScope: null,
    }),
  }
}
