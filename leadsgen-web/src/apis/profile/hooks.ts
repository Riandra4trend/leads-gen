import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useCapability } from '@/apis/settings/hooks'
import { settingsKeys } from '@/apis/settings/keys'
import { startupKeys } from '@/apis/startups/hooks'
import { base64ToBlob, saveBlob } from '@/libs/files'
import { profileKeys } from './keys'
import { profileService } from './service'
import type { TProfile, TProfileUpdate, TResume } from './types'

export function useProfile() {
  const enabled = useCapability('profile')
  return useQuery({
    queryKey: profileKeys.all,
    queryFn: () => profileService.get().then((res) => res.data),
    enabled,
    staleTime: 30_000,
  })
}

function useStoreProfile() {
  const queryClient = useQueryClient()
  return useCallback(
    (profile: TProfile) => {
      queryClient.setQueryData(profileKeys.all, profile)
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: profileKeys.all }),
        queryClient.invalidateQueries({ queryKey: settingsKeys.all }),
        queryClient.invalidateQueries({ queryKey: startupKeys.insights() }),
      ])
    },
    [queryClient],
  )
}

export function useUpdateProfile() {
  const store = useStoreProfile()
  return useMutation({
    mutationFn: (input: TProfileUpdate) => profileService.update(input).then((res) => res.data),
    onSuccess: store,
  })
}

export function useUploadResume() {
  const store = useStoreProfile()
  return useMutation({
    mutationFn: (file: File) => profileService.uploadResume(file).then((res) => res.data),
    onSuccess: store,
  })
}

export function useRemoveResume() {
  const store = useStoreProfile()
  return useMutation({
    mutationFn: () => profileService.removeResume().then((res) => res.data),
    onSuccess: store,
  })
}

export function useDownloadResume() {
  return useMutation({
    mutationFn: async (resume: TResume) => {
      const response = await profileService.downloadResume()
      saveBlob(base64ToBlob(response.data, 'application/octet-stream'), resume.filename)
    },
  })
}
