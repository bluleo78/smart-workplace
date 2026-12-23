import type { QueryClient } from '@tanstack/react-query';

import { isApprovalType, isBoardDraftType, isBoardPostType } from '@/components/home/notifTarget';

import { approvalKeys } from './queries/approvalKeys';
import { boardKeys } from './queries/boardKeys';
import { mailDraftKeys } from './queries/mailDraftKeys';
import { notificationKeys } from './queries/notificationKeys';
import { workflowRunKeys } from './queries/workflowRunKeys';

// notify.* SSE 이벤트 — 어떤 알림 이벤트든 캐시 무효화 → REST 가 최신 목록/카운트를 다시 가져온다.
// 메일 보내기 실패 알림(MAIL_SEND_FAILED, WP-1786)이면 임시보관함 목록·개수도 다시 받는다 — 서버가 그 메일을 FAILED 임시보관으로 되돌렸으므로
// 다음 조회를 기다리지 않고 행이 보이게. 이벤트 데이터에는 알림 유형(type)이 실린다.
// 「내 차례」(workflow-turns)도 무효화한다 — 남이 차례를 넘기면 할당·멘션 등 여러 알림으로 오고, 열어 둔 화면이 즉시 반영하게 한다.
// 게시판 새 글·필독 다시 알림이면 확인할 필독(사이드바 배지·홈 위젯)도 다시 받는다(WP-3167) — 떠 있는 화면이 「없음」으로 남지 않게.
// 관찰자(열린 화면)가 없으면 무효화는 조회를 일으키지 않아 비용이 없다(WP-2042).
export function handleNotifyEvent(qc: QueryClient, eventName: string, data?: unknown) {
  if (eventName === 'notify.created') {
    qc.invalidateQueries({ queryKey: notificationKeys.all });
    qc.invalidateQueries({ queryKey: workflowRunKeys.myTurns() });
    const type = (data as { type?: unknown } | undefined)?.type;
    if (type === 'MAIL_SEND_FAILED') {
      void qc.invalidateQueries({ queryKey: mailDraftKeys.all() });
    }
    // WP-3169: 초안 확인 부탁이면 초안 목록·배지를 다시 읽는다.
    if (isBoardDraftType({ type })) {
      void qc.invalidateQueries({ queryKey: boardKeys.draftsAll() });
    }
    if (isBoardPostType({ type })) {
      void qc.invalidateQueries({ queryKey: boardKeys.mustReadAll() });
    }
    // 결재 알림(WP-3196)이면 결재 대기 위젯·사이드바 건수·함 목록도 다시 읽는다 — 차례·완료 등이 곧바로 보이게.
    if (isApprovalType({ type })) {
      void qc.invalidateQueries({ queryKey: approvalKeys.all });
    }
  }
}
