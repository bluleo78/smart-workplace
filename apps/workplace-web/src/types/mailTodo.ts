// 메일 할 일 제안(WP-2392) 타입 — 서버 MailTodo* DTO(WP-2391)와 1:1.

/** 제안 종류 — 내가 할 일 / 보낸 메일의 답을 기다리는 일. */
export type MailTodoKind = 'MY_TASK' | 'AWAITING_REPLY';

/** 제안 상태 — 대기·이슈로 담음·할 일 아님. */
export type MailTodoStatus = 'SUGGESTED' | 'ACCEPTED' | 'DISMISSED';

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
}

/** 목록 응답 — suggestedCount 는 조회한 상태와 무관한 대기 건수(배지용). */
export interface MailTodoList {
  items: MailTodoSuggestion[];
  suggestedCount: number;
  defaultProjectKey: string | null;
}

/** 담기 요청 — title 비우면 제안 제목, clearDueDate 면 마감 없이 담는다(dueDate 무시). */
export interface MailTodoAcceptRequest {
  projectKey: string;
  title?: string;
  dueDate?: string;
  clearDueDate?: boolean;
}
