import { TriangleAlertIcon } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { placeholderProblems } from '@/libs/placeholders'

export function PlaceholderProblems({ texts }: { texts: string[] }) {
  const problems = placeholderProblems(...texts)
  if (problems.length === 0) {
    return null
  }
  return (
    <Alert>
      <TriangleAlertIcon />
      <AlertTitle>Some placeholders will be sent as typed</AlertTitle>
      <AlertDescription>
        <ul className="list-disc space-y-0.5 pl-4">
          {problems.map((problem) => (
            <li key={problem.token}>{problem.message}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  )
}
