// notify.* SSE 핸들러 — 알림 목록 무효화, 메일 보내기 실패 알림이면 임시보관함도 다시 받는다(WP-1786), 모든 알림은 내 차례(workflow-turns)도 무효화한다(WP-2042).
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import { approvalKeys } from './queries/approvalKeys';
import { boardKeys } from './queries/boardKeys';
import { mailDraftKeys } from './queries/mailDraftKeys';
import { notificationKeys } from './queries/notificationKeys';
import { workflowRunKeys } from './queries/workflowRunKeys';
import { handleNotifyEvent } from './useNotificationStream';

describe('handleNotifyEvent', () => {
  it('MAIL_SEND_FAILED 알림이면 알림과 함께 임시보관함 쿼리도 무효화한다', () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    handleNotifyEvent(qc, 'notify.created', { type: 'MAIL_SEND_FAILED' });
    expect(spy).toHaveBeenCalledWith({ queryKey: notificationKeys.all });
    expect(spy).toHaveBeenCalledWith({ queryKey: mailDraftKeys.all() });
  });

  it('다른 알림은 임시보관함을 건드리지 않는다', () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    handleNotifyEvent(qc, 'notify.created', { type: 'MENTIONED' });
    handleNotifyEvent(qc, 'notify.created', undefined);
    // 이벤트마다 알림 목록·내 차례 두 번(WP-2042) — 두 이벤트에 4번, 임시보관함은 없다.
    expect(spy).toHaveBeenCalledTimes(4);
    expect(spy).not.toHaveBeenCalledWith({ queryKey: mailDraftKeys.all() });
  });

  // WP-2042: 차례 넘김은 할당·멘션 등 여러 알림으로 온다 — 유형과 무관하게 「내 차례」를 다시 읽는다.
  it('어떤 알림이든 내 차례(workflow-turns)도 무효화한다', () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    for (const data of [{ type: 'ASSIGNED' }, undefined]) {
      spy.mockClear();
      handleNotifyEvent(qc, 'notify.created', data);
      expect(spy).toHaveBeenCalledWith({ queryKey: workflowRunKeys.myTurns() });
    }
  });

  it('notify.created 가 아닌 이벤트는 아무것도 무효화하지 않는다', () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    handleNotifyEvent(qc, 'notify.read', { type: 'ASSIGNED' });
    expect(spy).not.toHaveBeenCalled();
  });

  // WP-3167: 다시 알림·새 글이 오면 떠 있는 필독 배지·홈 위젯이 곧바로 다시 읽는다.
  it.each(['BOARD_POST_CREATED', 'BOARD_POST_REMINDED'])('%s 알림이면 확인할 필독도 무효화한다', (type) => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    handleNotifyEvent(qc, 'notify.created', { type, boardId: 1, boardPostId: 101 });
    expect(spy).toHaveBeenCalledWith({ queryKey: boardKeys.mustReadAll() });
  });

  // WP-3196: 결재 알림이 오면 결재 대기 위젯·건수가 다시 읽힌다.
  it.each(['APPROVAL_TURN', 'APPROVAL_RESULT'])('%s 알림이면 결재 쿼리를 무효화한다', (type) => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    handleNotifyEvent(qc, 'notify.created', { type, approvalDocumentId: 5 });
    expect(spy).toHaveBeenCalledWith({ queryKey: approvalKeys.all });
  });

  it('결재 알림이 아니면 결재 쿼리를 건드리지 않는다', () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    handleNotifyEvent(qc, 'notify.created', { type: 'MENTIONED' });
    expect(spy).not.toHaveBeenCalledWith({ queryKey: approvalKeys.all });
  });

  it('게시판 글이 아닌 알림은 확인할 필독을 건드리지 않는다', () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    handleNotifyEvent(qc, 'notify.created', { type: 'MENTIONED' });
    handleNotifyEvent(qc, 'notify.created', undefined);
    expect(spy).not.toHaveBeenCalledWith({ queryKey: boardKeys.mustReadAll() });
  });

  // WP-3169: 초안 확인 부탁은 초안 목록·배지만 다시 읽는다 — 확인할 필독과 무관하다.
  it('BOARD_POST_DRAFT_REVIEW 알림이면 초안을 무효화하고 필독은 건드리지 않는다', () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    handleNotifyEvent(qc, 'notify.created', { type: 'BOARD_POST_DRAFT_REVIEW', boardId: 1, boardPostDraftId: 7 });
    expect(spy).toHaveBeenCalledWith({ queryKey: boardKeys.draftsAll() });
    expect(spy).not.toHaveBeenCalledWith({ queryKey: boardKeys.mustReadAll() });
  });
});
