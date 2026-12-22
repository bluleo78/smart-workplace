// 결재 양식 API(WP-3192) — 관리자용(approval_form:manage).
// baseURL `/api/v1` 가 client 에 포함되어 있어 경로는 상대로 쓴다.
import type { ApprovalForm, ApprovalFormRequest, ApprovalSetting } from '../types/approval'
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
