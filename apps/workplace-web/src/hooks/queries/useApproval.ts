// 결재 함 목록·문서·처리 훅(WP-3194).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { type ApprovalActRoute, approvalApi } from '../../api/approval'
import type { ApprovalAction, ApprovalBox, ApprovalDocument } from '../../types/approval'
import { approvalKeys } from './approvalKeys'

/** 함 한 쪽의 문서 목록. */
export function useApprovalBox(box: ApprovalBox, page: number) {
  return useQuery({ queryKey: approvalKeys.box(box, page), queryFn: () => approvalApi.list(box, page).then((r) => r.data) })
}

/** 함 건수 — 한 건만 받아 total 만 쓴다(사이드바 배지). */
export function useApprovalBoxCount(box: ApprovalBox) {
  return useQuery({
    queryKey: approvalKeys.count(box),
    queryFn: () => approvalApi.list(box, 0, 1).then((r) => r.data.total),
  })
}

/**
 * 결재 문서 한 건 — id 가 null(숫자가 아닌 주소)이면 요청하지 않는다.
 * fresh 는 고치기 화면용(WP-3193) — 캐시가 있어도 다시 받아, 옛 version 으로 폼을 열지 않게 한다.
 */
export function useApprovalDocument(id: number | null, { fresh = false }: { fresh?: boolean } = {}) {
  return useQuery({
    queryKey: approvalKeys.detail(id ?? 0),
    queryFn: () => approvalApi.get(id as number).then((r) => r.data),
    enabled: id != null,
    refetchOnMount: fresh ? 'always' : true,
  })
}

/** 의견을 받는 동작 → 서버 경로. */
const ROUTES: Partial<Record<ApprovalAction, ApprovalActRoute>> = {
  APPROVE: 'approve',
  AGREE: 'agree',
  DISAGREE: 'disagree',
  REJECT: 'reject',
  HOLD: 'hold',
  WITHDRAW: 'withdraw',
}

/**
 * 처리 동작 하나를 서버에 보낸다 — 성공하면 결재 캐시 전체를 무효화(문서·목록·건수).
 * 결과는 처리 뒤 문서이고, 삭제는 null. 의견은 비면 보내지 않는다.
 */
export function useApprovalAction() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      doc,
      action,
      comment,
    }: {
      doc: Pick<ApprovalDocument, 'id' | 'version'>
      action: ApprovalAction
      comment?: string
    }): Promise<ApprovalDocument | null> => {
      if (action === 'DELETE') {
        await approvalApi.remove(doc.id, doc.version)
        return null
      }
      if (action === 'SUBMIT') return (await approvalApi.submit(doc.id, { version: doc.version })).data
      if (action === 'REDRAFT') return (await approvalApi.redraft(doc.id)).data
      const route = ROUTES[action]
      if (!route) throw new Error(`처리할 수 없는 동작입니다: ${action}`)
      // 의견은 비면 싣지 않는다 — 의견을 받는 처리 동작에만 쓰는 본문.
      const text = comment?.trim()
      const body = text ? { version: doc.version, comment: text } : { version: doc.version }
      return (await approvalApi.act(doc.id, route, body)).data
    },
    onSuccess: (_next, { doc, action }) => {
      // 삭제했으면 그 문서의 상세는 무효화하지 않는다 — 문서 화면이 아직 떠 있는 동안 무효화(또는 캐시 제거)하면
      // 이미 없는 문서를 다시 읽어 404 요청이 나간다. 화면은 곧 기안함으로 옮겨 가고, 남은 캐시는 쓰는 곳이 없어 저절로 치워진다.
      if (action === 'DELETE') {
        return queryClient.invalidateQueries({
          queryKey: approvalKeys.all,
          predicate: (q) => !(q.queryKey[1] === 'detail' && q.queryKey[2] === doc.id),
        })
      }
      return queryClient.invalidateQueries({ queryKey: approvalKeys.all })
    },
  })
}
