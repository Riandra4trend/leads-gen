import { apiClient } from '@/libs/axios'
import type {
  TTemplate,
  TTemplateInput,
  TTemplateParams,
  TTemplatesResponse,
  TTemplateUpdate,
} from './types'

const templatePath = (id: string) => `/mail/templates/${encodeURIComponent(id)}`

export const templatesService = {
  list: (params: TTemplateParams) =>
    apiClient.get<TTemplatesResponse>('/mail/templates', { params }),
  get: (id: string) => apiClient.get<TTemplate>(templatePath(id)),
  create: (input: TTemplateInput) => apiClient.post<TTemplate>('/mail/templates', input),
  update: (id: string, input: TTemplateUpdate) => apiClient.put<TTemplate>(templatePath(id), input),
  remove: (id: string) => apiClient.delete(templatePath(id)),
}
