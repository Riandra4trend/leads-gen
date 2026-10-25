import path from 'node:path'

export const EDGE_ROOT = path.resolve(import.meta.dirname, '..', '..')
export const REPO_ROOT = path.resolve(EDGE_ROOT, '..')
export const WRANGLER_CONFIG = path.join(EDGE_ROOT, 'wrangler.jsonc')
export const MIGRATIONS_DIR = path.join(EDGE_ROOT, 'migrations')

// pnpm runs package scripts from leadsgen-edge, so user paths are relative to where the command ran.
export function resolveFromCwd(target: string): string {
  return path.resolve(process.cwd(), target)
}

export function fromRepoRoot(target: string): string {
  return path.relative(REPO_ROOT, target).split(path.sep).join('/')
}
