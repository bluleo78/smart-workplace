// 메일 서명 쿼리/뮤테이션(WP-1517) — 설정 › 메일 계정 「서명」 카드가 읽고 저장하며, 작성창이 자동 넣기에 읽는다.
import { onlineManager, type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { toast } from 'sonner';

import { getMailSignature, updateMailSignature } from '../../api/mailSignature';
import { handleApiError, isTimeoutError } from '../../lib/api-error';
import { withTimeout } from '../../lib/withTimeout';
import type { MailSignature, UpdateMailSignatureRequest } from '../../types/mailSignature';

const mailSignatureKey = ['mail', 'signature'] as const;

/**
 * 내 서명 조회 옵션 — 훅과 미리 받기(usePrefetchMailSignature)가 같은 값을 쓴다.
 * 작성창은 본문을 먼저 그리고 서명이 오면 그때 넣으므로(아직 안 쓴 본문에만) 재시도로 오래 끌지 않는다 — 실패는 펜이 「다시 시도」로 알린다.
 * 서명은 자주 바뀌지 않아 5분 동안은 다시 부르지 않는다(저장하면 캐시를 바로 바꾼다).
 */
const mailSignatureQuery = {
  queryKey: mailSignatureKey,
  queryFn: getMailSignature,
  retry: false,
  staleTime: 5 * 60_000,
} as const;

/** 내 서명. */
export function useMailSignature() {
  return useQuery(mailSignatureQuery);
}

/**
 * 메일 화면에 들어오면 서명을 미리 받아 둔다 — 작성창을 열 때 이미 캐시에 있으면 처음 본문에 서명이 바로 들어가
 * 늦게 끼워 넣는 일(쓰기 시작한 뒤라 못 넣는 경우)이 줄어든다. 실패해도 조용히 넘긴다(작성창이 다시 부른다).
 */
export function usePrefetchMailSignature() {
  const qc = useQueryClient();
  useEffect(() => {
    void qc.prefetchQuery(mailSignatureQuery);
  }, [qc]);
}

/** 저장할 값과, 연 뒤 손대지 않은 칸(최신 서버 값으로 바꿔 보낼 칸). */
export interface SaveMailSignatureInput {
  body: UpdateMailSignatureRequest;
  untouched: { content: boolean; autoNew: boolean; autoReply: boolean };
}

/** 저장 전에 최신 서명을 기다리는 상한 — 멈춘 조회 때문에 「저장 중…」에 머물지 않게(WP-3619). */
export const SIGNATURE_REFRESH_WAIT_MS = 10_000;

/** 최신 서명을 받지 못해 저장하지 않았다 — 저장 요청(PUT)의 실패와 알림·후처리가 다르다(WP-3619). */
class SignatureRefreshError extends Error {}

/** 최신 서명을 받는다(진행 중인 조회가 있으면 합류) — 오프라인·실패·시간 초과면 SignatureRefreshError(WP-3619). */
async function fetchLatestSignature(qc: QueryClient): Promise<MailSignature> {
  // 끊겨 있으면 조회가 멈춘 채 끝나지 않으므로 기다리지 않는다.
  if (!onlineManager.isOnline()) throw new SignatureRefreshError();
  // 시간이 넘어도 조회는 취소하지 않는다 — 늦게 온 값이 폼에 채워져 다시 누르면 된다. 끝내 멈춘 조회는 요청 시간 제한이 끊는다.
  const latest = await withTimeout(
    qc.fetchQuery({ ...mailSignatureQuery, staleTime: 0 }),
    SIGNATURE_REFRESH_WAIT_MS,
  ).catch(() => undefined);
  if (!latest) throw new SignatureRefreshError();
  return latest;
}

/**
 * 최신으로 믿을 수 있는 캐시 값 — 받는 중이거나, 마지막 조회가 실패했거나, 오래됐거나(staleTime) 무효화됐으면 undefined.
 * 화면을 오래 열어 두면 재조회 없이 낡으므로 시간도 본다(WP-3619).
 */
function readFreshSignature(qc: QueryClient): MailSignature | undefined {
  const query = qc.getQueryCache().find<MailSignature>({ queryKey: mailSignatureKey });
  // 조회가 실패하면 react-query 가 무효화 표시를 남기므로 isStaleByTime 이 실패도 함께 거른다.
  if (!query || query.state.fetchStatus !== 'idle' || query.isStaleByTime(mailSignatureQuery.staleTime)) return undefined;
  return query.state.data;
}

/**
 * 보낼 값을 정한다(WP-3619) — 손대지 않은 칸을 최신 값으로 바꾼다(낡은 폼이 다른 기기나 앞 저장이 바꾼 값을 덮지 않게).
 * - 서명을 손대지 않았으면: 믿을 수 있는 캐시(readFreshSignature)를 쓰고, 없으면 받아 온다.
 * - 서명을 고쳤으면: 조회를 기다리지 않고 지금 캐시로 손대지 않은 스위치만 맞춘다.
 */
async function toRequest(qc: QueryClient, { body, untouched }: SaveMailSignatureInput): Promise<UpdateMailSignatureRequest> {
  const latest = untouched.content
    ? (readFreshSignature(qc) ?? (await fetchLatestSignature(qc)))
    : qc.getQueryData<MailSignature>(mailSignatureKey);
  if (!latest) return body;
  const content = untouched.content ? latest : body;
  return {
    html: content.html,
    pasted: content.pasted,
    autoNew: untouched.autoNew ? latest.autoNew : body.autoNew,
    autoReply: untouched.autoReply ? latest.autoReply : body.autoReply,
  };
}

/** 서명 저장 — 서버가 정리한 서명 전체를 돌려주므로 재조회 없이 캐시를 그 값으로 바꾼다. 실패는 서버 문구로 알린다. */
export function useUpdateMailSignature() {
  const qc = useQueryClient();
  return useMutation({
    // 서명 저장은 차례로 한다 — 화면을 떠났다 돌아와 다시 저장하면 앞 저장이 아직 기다리는 중일 수 있다. 겹치면 뒤 저장이 앞 저장의
    // 조회를 취소하고, 앞 저장은 옛 캐시 값을 최신으로 받아 방금 고친 서명을 덮는다(WP-3619).
    scope: { id: 'mail-signature' },
    // 기다림을 mutationFn 안에 둔다 — 누른 순간부터 isPending 이고, 화면을 떠나도 저장이 이어진다(WP-3619).
    mutationFn: async (input: SaveMailSignatureInput) => {
      const body = await toRequest(qc, input);
      // 진행 중인 재조회를 취소한다 — 저장 전 값으로 늦게 도착한 GET 이 저장 결과를 덮지 않게(알림 설정과 같은 이유).
      // 기다릴 조회를 취소하지 않도록 PUT 바로 전에 한다.
      await qc.cancelQueries({ queryKey: mailSignatureKey });
      return updateMailSignature(body);
    },
    // 저장하는 동안 시작된 재조회(다시 연결·작성창 열기)도 취소한다 — 저장 전 값이 뒤늦게 와 방금 저장한 서명을 되돌리지 않게.
    onSuccess: async (data) => {
      await qc.cancelQueries({ queryKey: mailSignatureKey });
      qc.setQueryData(mailSignatureKey, data);
    },
    onError: (e) => {
      if (e instanceof SignatureRefreshError) {
        // 방금 실패한 조회를 되풀이하지 않게 다시 조회하지 않는다(WP-3619).
        toast.error('최신 서명을 확인하지 못해 저장하지 않았습니다', { description: '잠시 뒤 다시 저장하세요' });
        return;
      }
      const timedOut = isTimeoutError(e);
      if (timedOut) {
        // 응답만 못 받았고 서버에는 저장됐을 수 있다 — 실패라고 단정하지 않는다(WP-3619).
        toast.error('서명이 저장됐는지 확인하지 못했습니다', { description: '잠시 뒤 다시 저장하세요' });
      } else {
        handleApiError(e, '서명을 저장하지 못했습니다');
      }
      // 최신 서명을 받던 조회는 PUT 전에 취소했다 — 다시 조회해 낡은 폼의 손대지 않은 칸을 채운다. 저장 단추가 바로 풀리게 기다리지 않는다(WP-3619).
      const refetched = qc.invalidateQueries({ queryKey: mailSignatureKey });
      // 시간이 넘은 저장은 서버에서 아직 처리 중일 수 있어, 방금 받은 값도 저장 전 값일 수 있다 — 믿지 않게 표시해 다음 저장이 다시 받게 한다(WP-3619).
      if (timedOut) void refetched.then(() => qc.invalidateQueries({ queryKey: mailSignatureKey, refetchType: 'none' }));
    },
  });
}
