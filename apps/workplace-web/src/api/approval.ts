// 결재 API client — 관리자 양식(WP-3192)·결재 문서(WP-3194).
// baseURL `/api/v1` 가 client 에 포함되어 있어 경로는 상대로 쓴다. 모든 함수는 AxiosResponse 반환 — 호출처에서 .data unwrap.
import type {
  ApprovalBox,
  ApprovalDocument,
  ApprovalDocumentPage,
  ApprovalForm,
  ApprovalFormRequest,
  ApprovalSetting,
} from '../types/approval'
import { client } from './client'

/** 관리자 양식·접두 설정 호출 — 화면이 상태 코드(409)를 보도록 AxiosResponse 를 그대로 돌려준다. */
export const approvalAdminApi = {
  listForms: () => client.get<ApprovalForm[]>('/admin/approval-forms'),
  getForm: (id: number) => client.get<ApprovalForm>('/admin/approval-forms/' + id),
  createForm: (req: ApprovalFormRequest) => client.post<ApprovalForm>('/admin/approval-forms', req),
  updateForm: (id: number, req: ApprovalFormRequest) => client.put<ApprovalForm>('/admin/approval-forms/' + id, req),
  getSetting: () => client.get<ApprovalSetting>('/admin/approval-settings'),
  /** docPrefix 를 null 로 보내면 기본 접두로 되돌린다. */
  updateSetting: (req: { docPrefix: string | null }) => client.put<ApprovalSetting>('/admin/approval-settings', req),
}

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
