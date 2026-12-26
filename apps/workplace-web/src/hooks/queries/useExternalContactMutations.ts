// 외부 연락처 생성/수정/삭제 mutation. 성공 시 contactKeys.all 무효화(목록·상세 갱신) — 삭제는 지운 상세만 다르게 다룬다(WP-1867).
// 수정·삭제는 그룹 화면의 멤버 행(['user-groups'] 캐시)도 바뀌므로 userGroupKeys.all 도 무효화한다(WP-2681).
import { hashKey, useMutation, useQueryClient } from '@tanstack/react-query'
import axios from 'axios'
import { toast } from 'sonner'

import { contactsApi } from '../../api/contacts'
import { handleApiError } from '../../lib/api-error'
import type { ExternalContactRequest, UpdateExternalContactRequest } from '../../types/contact'
import { contactKeys } from './contactKeys'
import { userGroupKeys } from './userGroupKeys'

/** 409(동일 이름+이메일 소프트 경고, #790) 여부 — 이 경우 토스트 대신 다이얼로그가 확인을 받는다. */
export function isDuplicateWarning(e: unknown): boolean {
  return axios.isAxiosError(e) && e.response?.status === 409
}

export function useCreateExternalContact() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ body, force }: { body: ExternalContactRequest; force?: boolean }) =>
      contactsApi.createExternal(body, force).then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: contactKeys.all })
      toast.success('연락처를 추가했습니다')
    },
    onError: (e) => {
      if (isDuplicateWarning(e)) return // 409 는 다이얼로그가 확인 흐름으로 처리
      handleApiError(e, '연락처 추가에 실패했습니다')
    },
  })
}

export function useUpdateExternalContact() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      body,
      force,
    }: {
      id: number
      body: UpdateExternalContactRequest
      force?: boolean
    }) => contactsApi.updateExternal(id, body, force).then((r) => r.data),
    onSuccess: (saved, { id }) => {
      // 저장 결과를 상세 캐시에 먼저 넣는다(WP-3637) — 재조회 전에 「수정」을 다시 열면 옛 값으로 채워져, 내 저장이 남의 수정으로 알려진다.
      qc.setQueryData(contactKeys.external(id), saved)
      qc.invalidateQueries({ queryKey: contactKeys.all })
      // 그룹 화면 멤버 행은 ['user-groups'] 캐시라 contacts 무효화로는 갱신되지 않는다(WP-2681).
      qc.invalidateQueries({ queryKey: userGroupKeys.all })
      toast.success('연락처를 수정했습니다')
    },
    onError: (e) => {
      if (isDuplicateWarning(e)) return
      handleApiError(e, '연락처 수정에 실패했습니다')
    },
  })
}

export function useDeleteExternalContact() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => contactsApi.deleteExternal(id).then((r) => r.data),
    onSuccess: async (_data, id) => {
      // WP-1867: 지운 상세는 아직 화면이 구독 중이라 다시 부르면 404 가 난다 — 진행 중 요청을 취소하고 다시 부르지 않은 채
      // stale 로만 표시한다(지운 데이터가 신선하게 남으면 앞으로 가기·옛 링크로 그대로 보인다. 다시 열면 404 안내 — WP-555).
      // removeQueries 는 아직 구독 중인 observer 가 쿼리를 다시 만들어 부를 수 있어 쓰지 않는다. 나머지는 지금처럼 다시 부른다.
      // 취소의 되돌리기(revert)가 끝난 뒤 표시를 달아야 표시가 지워지지 않는다(revert:false 는 취소 오류 상태로 남는다).
      const detailKey = contactKeys.external(id)
      const detailHash = hashKey(detailKey)
      await qc.cancelQueries({ queryKey: detailKey, exact: true })
      qc.invalidateQueries({ queryKey: detailKey, exact: true, refetchType: 'none' })
      qc.invalidateQueries({ queryKey: contactKeys.all, predicate: (q) => q.queryHash !== detailHash })
      // 그룹 화면 멤버 행은 ['user-groups'] 캐시라 contacts 무효화로는 갱신되지 않는다 — 삭제된 멤버가 남지 않게 다시 받는다(WP-2681).
      qc.invalidateQueries({ queryKey: userGroupKeys.all })
      toast.success('연락처를 삭제했습니다')
    },
    onError: (e) => handleApiError(e, '연락처 삭제에 실패했습니다'),
  })
}
