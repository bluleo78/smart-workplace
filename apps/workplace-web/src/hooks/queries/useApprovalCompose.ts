// 결재 기안 화면의 조회·저장 훅(WP-3193).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'

import { approvalApi } from '../../api/approval'
import { extractApiError } from '../../lib/api-error'
import { rememberRecentForm } from '../../lib/approval/recentForms'
import type { ApprovalDocument, ApprovalDocumentRequest } from '../../types/approval'
import { useStorageOwner } from '../useStorageOwner'
import { approvalKeys } from './approvalKeys'

/** 기안할 때 고를 사용 중인 양식 목록. */
export function useApprovalForms() {
  return useQuery({ queryKey: approvalKeys.forms(), queryFn: () => approvalApi.forms().then((r) => r.data) })
}

/** 양식·기안 부서의 기본 결재선 — 양식을 고르기 전에는 요청하지 않는다. deptId 가 null 이면 첫 소속 기준. */
export function useDefaultLine(formId: number | null, deptId: number | null) {
  return useQuery({
    queryKey: approvalKeys.defaultLine(formId ?? 0, deptId),
    queryFn: () => approvalApi.defaultLine(formId as number, deptId ?? undefined).then((r) => r.data),
    enabled: formId != null,
  })
}

/**
 * 임시 저장·상신 — 저장된 문서가 없으면 만들고 곧바로 onSaved 를 부른 뒤(submit 이면) 상신한다. 상신이 막혀도 화면이 만든 문서를 쥐고 있어
 * 다시 눌러도 문서가 둘이 되지 않는다. 저장된 문서는 고치기 또는 상신(내용 포함) 한 번만 보내며, 새 version 은 결과 문서에서 읽는다.
 * 저장된 양식은 「최근 쓴 양식」에 기록한다(WP-3399) — 화면을 떠나도 남게 mutationFn 안에서 한다.
 * 성공·실패와 상관없이 결재 캐시 전체를 무효화한다. 화면이 있으면 결과를 부른 쪽이 알리고, 보내는 중에 화면을 떠났으면 여기서 토스트로 알린다.
 */
export function useSaveApproval() {
  const queryClient = useQueryClient()
  const owner = useStorageOwner()
  // 이 훅을 쓰는 화면이 아직 있는가 — mutate() 에 준 콜백은 화면이 사라지면 불리지 않는다.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return useMutation({
    mutationFn: async ({
      saved,
      req,
      submit,
      onSaved,
    }: {
      saved: { id: number; version: number } | null
      req: ApprovalDocumentRequest
      submit: boolean
      onSaved: (doc: ApprovalDocument) => void
    }): Promise<ApprovalDocument> => {
      // 서버에 저장이 된 뒤에만 부른다 — 실패한 고치기·상신은 기록하지 않는다.
      const remember = () => {
        if (req.formId != null) rememberRecentForm(owner, req.formId)
      }
      let target = saved
      if (!target) {
        const doc = (await approvalApi.create(req)).data
        // 상신이 뒤에서 막혀도 문서는 저장됐으므로 만들기 직후에 기록한다.
        remember()
        onSaved(doc)
        if (!submit) return doc
        target = doc
      }
      const body = { ...req, version: target.version }
      const doc = (await (submit ? approvalApi.submit(target.id, body) : approvalApi.update(target.id, body))).data
      remember()
      return doc
    },
    onSettled: async (_doc, error, { submit }) => {
      const refreshed = queryClient.invalidateQueries({ queryKey: approvalKeys.all })
      // 성공은 다시 받은 뒤에 옮겨 가야 옛 상태가 비치지 않는다. 실패는 기다리지 않고 바로 알린다.
      if (!error) await refreshed
      // 화면이 있는지는 부른 쪽 콜백이 불리기 직전에 본다 — 먼저 보면 기다리는 사이 떠난 경우를 아무도 알리지 않는다.
      if (mounted.current) return
      if (error) {
        toast.error(submit ? '상신하지 못했습니다' : '임시 저장하지 못했습니다', {
          description: extractApiError(error, '') || undefined,
        })
      } else toast.success(submit ? '상신했습니다' : '임시 저장했습니다')
    },
  })
}
