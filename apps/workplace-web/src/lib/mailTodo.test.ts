// 메일 할 일 제안 순수 함수 테스트(WP-2392).
import { describe, expect, it } from 'vitest';

import type { MailTodoKind, MailTodoSuggestion } from '../types/mailTodo';
import {
  groupMailTodos,
  likelyDoneConfirmedToast,
  likelyDoneConfirmFailed,
  likelyDoneConfirmLabel,
  likelyDoneEvidenceHead,
  likelyDoneLabel,
  mailTodoDue,
  sameMailCounts,
} from './mailTodo';

// 2026-12-05 12:00 KST
const NOW = new Date('2026-12-05T03:00:00Z');

function todo(id: number, kind: MailTodoKind, messageId: number): MailTodoSuggestion {
  return { id, kind, status: 'SUGGESTED', title: `t${id}`, dueDate: null, evidence: null, messageId, accountId: 1, subject: null, fromName: null, fromAddress: null, receivedAt: null, mailUrl: '/mail', issueKey: null, createdAt: '2026-12-05T00:00:00Z', delayed: false, autoCompletedAt: null, replyExcerpt: null, replyMailUrl: null, undoable: false, likelyDoneKind: null, likelyDoneAt: null, likelyDoneExcerpt: null, likelyDoneMailUrl: null, decidedAt: null };
}

describe('mailTodoDue', () => {
  it('지난 마감은 overdue + 접두 라벨', () => {
    expect(mailTodoDue('2026-12-04', NOW)).toEqual({ tone: 'overdue', label: '지남 · 12월 4일(금)' });
  });
  it('오늘~2일 뒤는 soon', () => {
    expect(mailTodoDue('2026-12-05', NOW)?.tone).toBe('soon');
    expect(mailTodoDue('2026-12-07', NOW)).toEqual({ tone: 'soon', label: '12월 7일(월)' });
  });
  it('3일 뒤부터는 normal', () => {
    expect(mailTodoDue('2026-12-08', NOW)?.tone).toBe('normal');
  });
  it('마감 없음은 null', () => {
    expect(mailTodoDue(null, NOW)).toBeNull();
  });
});

describe('groupMailTodos', () => {
  it('내가 할 일이 먼저, 빈 묶음은 제외, 입력 순서 유지', () => {
    const g = groupMailTodos([todo(1, 'AWAITING_REPLY', 1), todo(2, 'MY_TASK', 2), todo(3, 'MY_TASK', 3)]);
    expect(g.map((x) => [x.kind, x.label, x.items.map((i) => i.id)])).toEqual([
      ['MY_TASK', '내가 할 일', [2, 3]],
      ['AWAITING_REPLY', '회신 대기', [1]],
    ]);
  });
  it('회신 대기만 있으면 묶음 하나', () => {
    expect(groupMailTodos([todo(1, 'AWAITING_REPLY', 1)])).toHaveLength(1);
  });
});

describe('sameMailCounts', () => {
  it('다른 종류에 흩어진 같은 메일을 합쳐 센다', () => {
    const m = sameMailCounts([todo(1, 'MY_TASK', 7), todo(2, 'AWAITING_REPLY', 7), todo(3, 'MY_TASK', 8)]);
    expect(m.get(7)).toBe(2);
    expect(m.get(8)).toBe(1);
  });
});

describe('likelyDone 문구', () => {
  it('종류별 배지 문구', () => {
    expect(likelyDoneLabel('DONE')).toBe('완료된 듯');
    expect(likelyDoneLabel('CANCELED')).toBe('취소된 듯');
    expect(likelyDoneLabel('DONE_BY_OTHER')).toBe('완료된 듯(동료 처리)');
  });
  it('근거 머리 — 보낸 회신(DONE)·받은 메일(그 밖)', () => {
    expect(likelyDoneEvidenceHead('DONE')).toBe('보낸 회신:');
    expect(likelyDoneEvidenceHead('CANCELED')).toBe('받은 메일:');
    expect(likelyDoneEvidenceHead('DONE_BY_OTHER')).toBe('받은 메일:');
  });
  it('확정 단추 — 취소된 듯만 「취소로 닫기」, 나머지는 「완료 확정」', () => {
    expect(likelyDoneConfirmLabel('CANCELED')).toBe('취소로 닫기');
    expect(likelyDoneConfirmLabel('DONE')).toBe('완료 확정');
    expect(likelyDoneConfirmLabel('DONE_BY_OTHER')).toBe('완료 확정');
  });
  it('확정 토스트 — 닫은 범주대로, 이미 닫혀 있었으면 표시만 지움', () => {
    expect(likelyDoneConfirmedToast('CANCELED', true)).toBe('이슈를 취소로 닫았습니다');
    expect(likelyDoneConfirmedToast('DONE', true)).toBe('이슈를 닫았습니다');
    expect(likelyDoneConfirmedToast('DONE_BY_OTHER', true)).toBe('이슈를 닫았습니다');
    expect(likelyDoneConfirmedToast('CANCELED', false)).toBe('이미 닫힌 이슈라 표시만 지웠습니다');
  });
  it('확정 실패 기본 문구', () => {
    expect(likelyDoneConfirmFailed('CANCELED')).toBe('취소로 닫지 못했습니다');
    expect(likelyDoneConfirmFailed('DONE')).toBe('완료로 확정하지 못했습니다');
  });
});
