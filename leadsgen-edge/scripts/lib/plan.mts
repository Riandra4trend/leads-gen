export function printPlan(title: string, steps: readonly string[]): void {
  console.log(title)
  for (const [index, step] of steps.entries()) console.log(`  ${index + 1}. ${step}`)
}

export function printPlanOnly(): void {
  console.log('\nPlan only: nothing was changed. Re-run with --apply to do this.')
}
