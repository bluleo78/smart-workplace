// 결재 API client — 관리자 양식(WP-3192)·결재 문서(WP-3194).
// baseURL `/api/v1` 가 client 에 포함되어 있어 경로는 상대로 쓴다. 모든 함수는 AxiosResponse 반환 — 호출처에서 .data unwrap.
import type {
  ApprovalAttachment,
  ApprovalBox,
  ApprovalDocument,
  ApprovalDocumentPage,
  ApprovalDocumentRequest,
  ApprovalForm,
  ApprovalFormRequest,
  ApprovalSetting,
  DefaultLineSuggestion,
} from '../types/approval'
import { client } from './client'
import { uploadFile } from './upload'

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
  /** 기안할 때 고를 사용 중인 양식. */
  forms: () => client.get<ApprovalForm[]>('/approval/forms'),
  /** 양식의 기본 결재선 — deptId 를 안 주면 첫 소속 기준. */
  defaultLine: (formId: number, deptId?: number) =>
    client.get<DefaultLineSuggestion>(`/approval/forms/${formId}/default-line`, { params: { deptId } }),
  /** 임시 저장 만들기. */
  create: (req: ApprovalDocumentRequest) => client.post<ApprovalDocument>('/approval/documents', req),
  /** 임시 저장 고치기 — req.version 필수. */
  update: (id: number, req: ApprovalDocumentRequest) => client.put<ApprovalDocument>(`/approval/documents/${id}`, req),
  /** 상신 — 내용을 함께 보내면 서버가 먼저 고친 뒤 상신한다. */
  submit: (id: number, req: ApprovalDocumentRequest & { version: number }) =>
    client.post<ApprovalDocument>(`/approval/documents/${id}/submit`, req),
  /** 첨부로 쓸 파일 임시 업로드 — 돌려준 fileId 를 attachmentFileIds 에 담는다. */
  uploadAttachment: (file: File) => uploadFile<ApprovalAttachment>('/approval/attachments', file),
  /** 드라이브 파일의 사본을 임시 파일로 만든다 — 원본 권한이 바뀌어도 첨부는 남는다. */
  copyFromDrive: (driveFileId: number) =>
    client.post<ApprovalAttachment>('/staged-files/copy', { source: 'drive', driveFileId }),
  remove: (id: number, version: number) => client.delete<void>(`/approval/documents/${id}`, { params: { version } }),
  /** 재기안 — 본문 없이 새 임시 저장 문서를 만든다. */
  redraft: (id: number) => client.post<ApprovalDocument>(`/approval/documents/${id}/redraft`),
}
