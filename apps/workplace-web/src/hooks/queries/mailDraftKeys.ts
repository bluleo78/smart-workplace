// 메일 임시저장(WP-577) TanStack Query 키 — api·컴포넌트를 import 하지 않는 순수 파일이라 발송 훅(useMailMessages)도 가볍게 쓴다.
import type { QueryClient } from '@tanstack/react-query';

import type { MailDraftCount, MailDraftSummary, MailScheduledSummary } from '../../types/mailDraft';

/** 임시저장 쿼리 키 — 계정 단위 prefix 하나로 목록·개수를 함께 무효화한다. */
export const mailDraftKeys = {
  all: () => ['mail-drafts'] as const,
  account: (accountId: number) => ['mail-drafts', accountId] as const,
  list: (accountId: number) => ['mail-drafts', accountId, 'list'] as const,
  count: (accountId: number) => ['mail-drafts', accountId, 'count'] as const,
  scheduled: (accountId: number) => ['mail-drafts', accountId, 'scheduled'] as const,
  detail: (id: number) => ['mail-draft', id] as const,
};

/** 임시보관함 목록·개수를 다시 받는다(저장·삭제·발송 뒤). 열려 있는 쿼리만 실제로 다시 요청된다. */
export function invalidateMailDrafts(qc: QueryClient, accountId: number) {
  return qc.invalidateQueries({ queryKey: mailDraftKeys.account(accountId) });
}

/**
 * 바로 보냈거나 취소한 예약 행을 캐시에서 곧바로 뺀다(WP-1787 코드 리뷰) — 바로 보낸 행은 서버에선 스케줄러가 집을 때까지 몇 초 QUEUED 로 남아,
 * 다시 받으면 목록에 그대로 보이고 그 행을 열거나 「예약 취소」하면 방금 보낸 메일을 되돌리게 된다. 취소한 행도 여기서 빼 다시 받기가 실패해도
 * 남지 않는다(WP-3491). 개수 배지도 하나 줄이고, 가장 이른 예약 시각은 남은 목록의 첫 행으로 맞춘다.
 * 진행 중인 요청이 끝나거나 취소되며 뺀 행을 되살리지 않게 멈추기가 먼저다.
 */
export async function dropScheduledRow(qc: QueryClient, accountId: number, draftId: number) {
  await Promise.all([
    qc.cancelQueries({ queryKey: mailDraftKeys.scheduled(accountId) }),
    qc.cancelQueries({ queryKey: mailDraftKeys.count(accountId) }),
  ]);
  // 그사이 다시 받은 목록에서 이미 빠졌으면 개수도 반영된 것이라 또 줄이지 않는다(WP-3491).
  const cached = qc.getQueryData<MailScheduledSummary[]>(mailDraftKeys.scheduled(accountId));
  // 위에서 멈춘 개수 요청은 되살린다 — 안 그러면 배지가 다음 갱신까지 낡은 채 남는다(WP-3517).
  if (cached && !cached.some((r) => r.id === draftId)) {
    void qc.invalidateQueries({ queryKey: mailDraftKeys.count(accountId) });
    return;
  }
  const rows = qc.setQueryData<MailScheduledSummary[]>(mailDraftKeys.scheduled(accountId), (old) => old?.filter((r) => r.id !== draftId));
  qc.setQueryData<MailDraftCount>(mailDraftKeys.count(accountId), (old) =>
    old
      ? {
          ...old,
          scheduled: Math.max(0, old.scheduled - 1),
          ...(rows ? { nextSendAt: rows[0]?.sendAt ?? null } : {}),
        }
      : old,
  );
}

/**
 * 지웠거나 이미 없는 임시저장 행을 임시보관함 캐시에서 곧바로 빼고 개수를 하나 줄인다(WP-3517) — 다시 받기가 실패해도 남지 않게.
 * 캐시 목록에 없는 행(작성창에서만 만든 것 등)은 개수에 든 적이 있는지 알 수 없어 건드리지 않는다. 마지막에 목록·개수를 다시 받는다.
 */
export async function dropDraftRow(qc: QueryClient, accountId: number, draftId: number) {
  await Promise.all([
    qc.cancelQueries({ queryKey: mailDraftKeys.list(accountId) }),
    qc.cancelQueries({ queryKey: mailDraftKeys.count(accountId) }),
  ]);
  const key = mailDraftKeys.list(accountId);
  if (qc.getQueryData<MailDraftSummary[]>(key)?.some((r) => r.id === draftId)) {
    qc.setQueryData<MailDraftSummary[]>(key, (old) => old?.filter((r) => r.id !== draftId));
    qc.setQueryData<MailDraftCount>(mailDraftKeys.count(accountId), (old) => (old ? { ...old, count: Math.max(0, old.count - 1) } : old));
  }
  void invalidateMailDrafts(qc, accountId);
}
