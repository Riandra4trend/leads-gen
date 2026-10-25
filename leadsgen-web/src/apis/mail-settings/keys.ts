export const mailSettingsKeys = {
  all: ['mail-settings'] as const,
  config: () => [...mailSettingsKeys.all, 'config'] as const,
  quota: () => [...mailSettingsKeys.all, 'quota'] as const,
}
