import { LayoutTemplateIcon } from 'lucide-react'
import { useTemplates, type TTemplate, type TTemplateParams } from '@/apis/templates'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

const TEMPLATE_PARAMS: TTemplateParams = { sort: 'name', order: 'asc', page: 1, per_page: 100 }
const NO_TEMPLATES: TTemplate[] = []

export function TemplatePicker({ onPick }: { onPick: (template: TTemplate) => void }) {
  const templates = useTemplates(TEMPLATE_PARAMS)
  const options = templates.data?.data ?? NO_TEMPLATES

  return (
    <Select
      value=""
      disabled={options.length === 0}
      onValueChange={(id) => {
        const template = options.find((option) => option.id === id)
        if (template) {
          onPick(template)
        }
      }}
    >
      <SelectTrigger size="sm" className="w-44" aria-label="Insert template">
        <LayoutTemplateIcon />
        <SelectValue placeholder={options.length ? 'Insert template' : 'No templates'} />
      </SelectTrigger>
      <SelectContent align="end">
        {options.map((template) => (
          <SelectItem key={template.id} value={template.id}>
            {template.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
