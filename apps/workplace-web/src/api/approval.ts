// 결재 문서 REST API client(WP-3194). 모든 함수는 AxiosResponse 반환 — 호출처에서 .data unwrap.
import type { ApprovalBox, ApprovalDocument, ApprovalDocumentPage } from '../types/approval'
import { client } from './client'

/** 의견을 받는 처리 동작(서버 경로 이름). */
export type ApprovalActRoute = 'approve' | 'agree' | 'disagree' | 'reject' | 'hold' | 'withdraw'

export const approvalApi = {
  /** 함 목록 — page 는 0부터. */
  list: (box: ApprovalBox, page: number, size = 20) =>
    client.get<ApprovalDocumentPage>('/approval/documents', { params: { box, page, size } }),
  get: (id: number) => client.get<ApprovalDocument>(`/approval/documents/${id}`),
  /** 승인·동의·반대·반려·보류·회수 — 낙관적 잠금 version 과 의견을 싣는다. */
  act: (id: number, action: ApprovalActRoute, body: { version: number; comment?: string }) =>
    client.post<ApprovalDocument>(`/approval/documents/${id}/${action}`, body),
  submit: (id: number, version: number) => client.post<ApprovalDocument>(`/approval/documents/${id}/submit`, { version }),
  remove: (id: number, version: number) => client.delete<void>(`/approval/documents/${id}`, { params: { version } }),
  /** 재기안 — 본문 없이 새 임시 저장 문서를 만든다. */
  redraft: (id: number) => client.post<ApprovalDocument>(`/approval/documents/${id}/redraft`),
}
