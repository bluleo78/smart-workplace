// 결재 양식 관리 훅(WP-3192) — 목록·단건·접두 설정 조회와 쓰기 mutation.
// 쓰기 성공 시 목록·단건을 무효화해 화면이 서버 값(version 포함)을 다시 읽게 한다. 오류 토스트는 호출 측 화면이 한다.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { approvalAdminApi } from '../../api/approval'
import { isConflictError } from '../../lib/api-error'
import type { ApprovalForm, ApprovalFormRequest } from '../../types/approval'

export const approvalAdminKeys = {
  all: ['approvalAdmin'] as const,
  forms: () => [...approvalAdminKeys.all, 'forms'] as const,
  form: (id: number | undefined) => [...approvalAdminKeys.all, 'form', id] as const,
  setting: () => [...approvalAdminKeys.all, 'setting'] as const,
}

/** 낡은 version 으로 저장해 409 가 났을 때의 안내 문구 — 양식 편집·목록 스위치가 같이 쓴다. */
export const APPROVAL_CONFLICT_MESSAGE = '다른 관리자가 먼저 고쳤습니다 — 새로 불러옵니다'

/**
 * 409(다른 관리자가 먼저 고침)면 안내 토스트를 띄우고 다시 읽기(reload)를 부른 뒤 true. 아니면 false 라 호출 측이 그 밖의 오류를 처리한다.
 */
export function handleApprovalConflict(err: unknown, reload: () => unknown): boolean {
  if (!isConflictError(err)) return false
  toast.error(APPROVAL_CONFLICT_MESSAGE)
  void reload()
  return true
}

/** 양식 목록(관리자). */
export function useAdminApprovalForms() {
  return useQuery({
    queryKey: approvalAdminKeys.forms(),
    queryFn: () => approvalAdminApi.listForms().then((r) => r.data),
  })
}

/** 양식 단건 — id 가 없으면(새 양식) 부르지 않는다. */
export function useAdminApprovalForm(id: number | undefined) {
  return useQuery({
    queryKey: approvalAdminKeys.form(id),
    enabled: id != null,
    // 편집 중인 초안을 서버 값으로 덮지 않도록 백그라운드 재조회를 끈다(409 뒤 명시적 refetch 만 쓴다).
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // 다시 들어왔을 때 낡은 캐시로 편집을 시작하지 않는다.
    gcTime: 0,
    queryFn: () => approvalAdminApi.getForm(id as number).then((r) => r.data),
  })
}

/** 양식 등록 — 목록을 다시 받는다. */
export function useCreateApprovalForm() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (req: ApprovalFormRequest) => approvalAdminApi.createForm(req).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: approvalAdminKeys.forms() }),
  })
}

/** 양식 수정 — 목록 캐시를 응답으로 바로 고친 뒤 다시 받고, 단건은 낡음만 표시한다. 낡은 version 이면 서버가 409. */
export function useUpdateApprovalForm() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, req }: { id: number; req: ApprovalFormRequest }) =>
      approvalAdminApi.updateForm(id, req).then((r) => r.data),
    onSuccess: async (saved, { id }) => {
      // 앞 저장이 띄운 목록 재조회가 늦게 도착해 이 응답을 낡은 값으로 덮지 않게 먼저 취소한다.
      await qc.cancelQueries({ queryKey: approvalAdminKeys.forms() })
      // 목록 캐시의 그 양식을 응답(새 version)으로 바로 바꾼다 — 재조회가 끝나기 전에 스위치를 다시 눌러도
      // 낡은 version 으로 PUT 해 거짓 409 가 나지 않게(WP-3192 리뷰 후속).
      qc.setQueryData<ApprovalForm[]>(approvalAdminKeys.forms(), (list) => list?.map((f) => (f.id === saved.id ? saved : f)))
      // 단건은 낡음 표시만 한다 — 응답으로 새 캐시 항목을 만들면(목록 스위치) 기본 gcTime 을 받아 단건 조회의 gcTime: 0
      // (낡은 캐시로 편집을 시작하지 않음)이 무력화된다(PR #3280 리뷰). 곧 떠나는 화면이 쓸모없는 GET 을 하지 않게 refetch 는 하지 않는다.
      void qc.invalidateQueries({ queryKey: approvalAdminKeys.form(id), refetchType: 'none' })
      // 목록 재조회는 기다리지 않는다 — 저장 뒤 이동이 늦어지지 않게.
      void qc.invalidateQueries({ queryKey: approvalAdminKeys.forms() })
    },
  })
}

/** 문서 번호 접두 설정 조회. */
export function useApprovalSetting() {
  return useQuery({
    queryKey: approvalAdminKeys.setting(),
    queryFn: () => approvalAdminApi.getSetting().then((r) => r.data),
  })
}

/** 접두 저장 — docPrefix null 은 기본 접두로 되돌림. */
export function useUpdateApprovalSetting() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (req: { docPrefix: string | null }) => approvalAdminApi.updateSetting(req).then((r) => r.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: approvalAdminKeys.setting() }),
  })
}
