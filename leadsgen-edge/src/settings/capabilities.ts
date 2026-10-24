export const CAPABILITIES = [
  'auth',
  'mail',
  'inbox',
  'campaigns',
  'templates',
  'suppressions',
  'activity',
  'profile',
  'hunt_control',
] as const

export type Capability = (typeof CAPABILITIES)[number]
