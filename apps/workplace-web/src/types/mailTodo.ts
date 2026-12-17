// 메일 할 일 제안(WP-2392) 타입 — 서버 MailTodo* DTO(WP-2391)와 1:1.

/** 제안 종류 — 내가 할 일 / 보낸 메일의 답을 기다리는 일. */
export type MailTodoKind = 'MY_TASK' | 'AWAITING_REPLY';

/** 제안 상태 — 대기·이슈로 담음·할 일 아님·이미 완료(사용자가 직접 완료로 옮김, WP-2973). */
export type MailTodoStatus = 'SUGGESTED' | 'ACCEPTED' | 'DISMISSED' | 'COMPLETED';

/** 「완료된 듯」 판정 종류 — 완료(내가 보낸 회신)·취소(받은 메일)·동료가 처리(받은 메일, WP-2395). */
export type MailTodoLikelyDoneKind = 'DONE' | 'CANCELED' | 'DONE_BY_OTHER';

/** 목록 조회 상태 — 저장 상태 + 「완료」(답장으로 자동 완료된 건, WP-2394). */
export type MailTodoListStatus = MailTodoStatus | 'DONE';

/** 제안 한 건. dueDate 는 날짜 전용 YYYY-MM-DD, receivedAt·createdAt 은 ISO 시각. */
export interface MailTodoSuggestion {
  id: number;
  kind: MailTodoKind;
  status: MailTodoStatus;
  title: string;
  dueDate: string | null;
  evidence: string | null;
  messageId: number;
  accountId: number;
  subject: string | null;
  fromName: string | null;
  fromAddress: string | null;
  receivedAt: string | null;
  /** 원본 메일을 여는 앱 내부 경로. */
  mailUrl: string;
  issueKey: string | null;
  createdAt: string;
  /** 답장 기다리는 일이 기한을 넘겨 지연으로 표시됐는가(WP-2394). */
  delayed: boolean;
  /** 답장으로 자동 완료된 시각(아니면 null). */
  autoCompletedAt: string | null;
  /** 자동 완료 근거 답장 인용. */
  replyExcerpt: string | null;
  /** 근거 답장을 여는 앱 내부 경로. */
  replyMailUrl: string | null;
  /** 자동 완료를 되돌릴 수 있는가. */
  undoable: boolean;
  /** AI 가 스레드의 새 메일을 보고 내린 「완료된 듯」 판정(없으면 null, WP-2395). */
  likelyDoneKind: MailTodoLikelyDoneKind | null;
  /** 「완료된 듯」을 표시한 시각. */
  likelyDoneAt: string | null;
  /** 판정 근거 인용. */
  likelyDoneExcerpt: string | null;
  /** 근거 메일을 여는 앱 내부 경로. */
  likelyDoneMailUrl: string | null;
  /** 사용자가 처리(담기·이미 완료·할 일 아님)한 시각 — 대기 중이면 null(WP-2973). */
  decidedAt: string | null;
}

/** 목록 응답 — suggested·accepted·doneCount 는 조회한 상태와 무관한 건수(배지·탭 숫자용). */
export interface MailTodoList {
  items: MailTodoSuggestion[];
  suggestedCount: number;
  acceptedCount: number;
  doneCount: number;
  defaultProjectKey: string | null;
}

/** 「완료 확정」 응답 — closed: 이번에 이슈를 닫았는지(false 면 이미 닫혀 표시만 지움). */
export interface MailTodoConfirmDoneResponse {
  closed: boolean;
}

/** 담기 요청 — title 비우면 제안 제목, clearDueDate 면 마감 없이 담는다(dueDate 무시). */
export interface MailTodoAcceptRequest {
  projectKey: string;
  title?: string;
  dueDate?: string;
  clearDueDate?: boolean;
  /** true 면 이미 끝낸 일로 보고 완료 상태 이슈로 담는다(WP-2973). */
  done?: boolean;
}

/** 「되돌리기」 응답 — 이슈가 없던 제안은 SUGGESTED, 담았던 제안은 ACCEPTED 로 돌아간다. */
export interface MailTodoReopenResponse {
  status: 'SUGGESTED' | 'ACCEPTED';
}
