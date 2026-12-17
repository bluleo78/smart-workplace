// 메일 할 일 제안(WP-2392) API. baseURL '/api/v1' 가 client 에 포함.
import type {
  MailTodoAcceptRequest,
  MailTodoConfirmDoneResponse,
  MailTodoList,
  MailTodoListStatus,
  MailTodoReopenResponse,
} from '../types/mailTodo';
import { client } from './client';

/** 내 제안 목록 — status 별. */
export async function listMailTodos(status: MailTodoListStatus): Promise<MailTodoList> {
  const { data } = await client.get<MailTodoList>('/mail/todo-suggestions', { params: { status } });
  return data;
}

/** 제안을 이슈로 담는다 — 만든 이슈 키를 돌려준다. */
export async function acceptMailTodo(id: number, body: MailTodoAcceptRequest): Promise<{ issueKey: string }> {
  const { data } = await client.post<{ issueKey: string }>(`/mail/todo-suggestions/${id}/accept`, body);
  return data;
}

/** 자동 완료를 되돌려 이슈를 다시 연다(204, 이미 상태가 바뀌었으면 409). */
export async function undoMailTodoComplete(id: number): Promise<void> {
  await client.post(`/mail/todo-suggestions/${id}/undo-complete`);
}

/** 「완료된 듯」 판정을 사람이 확정해 이슈를 닫는다(200 {closed} — 이미 닫혀 있었으면 false, 이미 상태가 바뀌었으면 409). */
export async function confirmMailTodoDone(id: number): Promise<MailTodoConfirmDoneResponse> {
  const { data } = await client.post<MailTodoConfirmDoneResponse>(`/mail/todo-suggestions/${id}/confirm-done`);
  return data;
}

/** 「완료된 듯」 판정을 걷고 담은 할 일로 돌려놓는다(204). */
export async function keepMailTodoOpen(id: number): Promise<void> {
  await client.post(`/mail/todo-suggestions/${id}/keep-open`);
}

/** 「할 일 아님」 처리(204). */
export async function dismissMailTodo(id: number): Promise<void> {
  await client.post(`/mail/todo-suggestions/${id}/dismiss`);
}

/** 「이미 완료」 — 이슈 없이 제안만 완료로 옮긴다(204, 이미 처리된 제안이면 409). */
export async function completeMailTodo(id: number): Promise<void> {
  await client.post(`/mail/todo-suggestions/${id}/complete`);
}

/** 「이미 완료」 되돌리기 — 이슈가 없으면 제안으로, 있으면 담은 할 일로 돌려놓는다(200 {status}, 완료 상태가 아니면 409). */
export async function reopenMailTodo(id: number): Promise<MailTodoReopenResponse> {
  const { data } = await client.post<MailTodoReopenResponse>(`/mail/todo-suggestions/${id}/reopen`);
  return data;
}
