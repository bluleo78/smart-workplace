// 메일 할 일 제안(WP-2392) API. baseURL '/api/v1' 가 client 에 포함.
import type { MailTodoAcceptRequest, MailTodoList, MailTodoStatus } from '../types/mailTodo';
import { client } from './client';

/** 내 제안 목록 — status 별. */
export async function listMailTodos(status: MailTodoStatus): Promise<MailTodoList> {
  const { data } = await client.get<MailTodoList>('/mail/todo-suggestions', { params: { status } });
  return data;
}

/** 제안을 이슈로 담는다 — 만든 이슈 키를 돌려준다. */
export async function acceptMailTodo(id: number, body: MailTodoAcceptRequest): Promise<{ issueKey: string }> {
  const { data } = await client.post<{ issueKey: string }>(`/mail/todo-suggestions/${id}/accept`, body);
  return data;
}

/** 「할 일 아님」 처리(204). */
export async function dismissMailTodo(id: number): Promise<void> {
  await client.post(`/mail/todo-suggestions/${id}/dismiss`);
}
