// 메일 할 일 제안(WP-2392) API. baseURL '/api/v1' 가 client 에 포함.
import type { MailTodoAcceptRequest, MailTodoList, MailTodoListStatus } from '../types/mailTodo';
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

/** 「할 일 아님」 처리(204). */
export async function dismissMailTodo(id: number): Promise<void> {
  await client.post(`/mail/todo-suggestions/${id}/dismiss`);
}
