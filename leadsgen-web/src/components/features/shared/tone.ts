export type TTone = 'success' | 'warning' | 'destructive' | 'primary' | 'muted'

export const TONE_CLASSES: Record<TTone, string> = {
  success: 'border-success/30 bg-success/10 text-success',
  warning: 'border-warning/30 bg-warning/10 text-warning',
  destructive: 'border-destructive/30 bg-destructive/10 text-destructive',
  primary: 'border-primary/30 bg-primary/10 text-primary',
  muted: 'text-muted-foreground',
}
