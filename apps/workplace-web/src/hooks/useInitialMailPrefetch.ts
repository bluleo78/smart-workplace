// 인증 뒤 첫 주소가 메일 받은편지함(/mail·/mail/:id)이면 계정·설정·안 읽은 수·기본 목록을 미리 요청한다(WP-3212).
// 메일 화면 청크를 받고 계정 목록이 와야 비로소 목록 요청이 나가던 직렬 구간을, 청크 받기와 나란히 돌려 첫 화면을 앞당긴다.
// useInitialIssuePrefetch 와 같은 모양이다 — 쿼리 키·조회 함수는 화면 훅과 같은 정의(queryOptions)를 써서 화면이 캐시를 그대로 이어 받는다.
// 이 파일은 주소 판정·문서당 한 번만 갖고(진입 번들), 요청 실행부는 initialMailPrefetchRun.ts 를 동적으로 불러온다.
import type { QueryClient } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { useAuth } from '@/hooks/useAuth';
import { currentHistoryState, hasOpenMark } from '@/lib/historyParam';
import { navigatesInPlace, peekPendingPushTarget } from '@/lib/push/openTarget';

// 문서당 한 번만 — 메일 주소에서 요청을 보냈거나, 앱 셸(AppLayout)이 첫 커밋 뒤에 한 번 불렀으면 true 다.
// 토큰 직후 경로(AuthContext)가 메일이 아닌 주소(예: /login)에서 불린 것은 소비하지 않고, 셸의 첫 호출은 주소와 무관하게 소비한다(이슈 미리 받기와 같은 규칙).
let done = false;

/** 테스트 전용 — 문서당 한 번 플래그를 되돌린다. */
export function resetInitialMailPrefetchForTest(): void {
  done = false;
}

/**
 * 주소가 미리 받을 메일 화면인지 판정한다(순수).
 * accountId — 경로의 계정 번호(/mail 이면 null, 첫 계정으로 본다). list — 기본 받은편지함 목록까지 받을지:
 * 검색·폴더·분류 등 다른 보기를 뜻하는 쿼리가 하나라도 있으면 false(계정·설정만). 열린 메일(messageId)은 목록 보기를 바꾸지 않아 허용한다.
 * 계정 없는 /mail 은 화면이 mailRootRedirect 로 첫 계정 주소로 옮기며 쿼리를 버리거나(할 일 화면만 유지) 다른 보기로 가므로, 쿼리가 하나라도 있으면 list=false 다.
 * 메일 화면이 아니면(/mail/compose·/mail/abc 등) null.
 */
export function mailPrefetchTarget(pathname: string, search: string): { accountId: number | null; list: boolean } | null {
  const m = /^\/mail(?:\/(\d+))?\/?$/.exec(pathname);
  if (!m) return null;
  const keys = [...new URLSearchParams(search).keys()];
  return { accountId: m[1] === undefined ? null : Number(m[1]), list: keys.length === 0 || (m[1] !== undefined && keys.every((k) => k === 'messageId')) };
}

/**
 * 첫 주소가 메일 받은편지함이면 계정·설정·안 읽은 수·메일함·기본 목록을 미리 요청한다 — 문서당 한 번.
 * AuthContext 가 토큰을 받은 직후에 먼저 부르고, 그때 못 불린 경로는 AppLayout 훅이 첫 커밋 뒤에 부른다.
 * 요청을 시작했으면 끝을 알리는 promise 를 돌려준다(실패는 삼킨다 — 화면이 다시 요청한다). 테스트가 끝 신호로 기다린다.
 * inAppSelection — 열린 메일이 앱 안 선택인지(목록 보기를 정한다). 주지 않으면 지금 history.state 의 열림 마크로 본다(새로고침한 주소).
 */
export function startInitialMailPrefetch(
  queryClient: QueryClient,
  loc: { pathname: string; search: string } = window.location,
  inAppSelection?: boolean,
): Promise<void> | undefined {
  if (done) return undefined;
  const target = mailPrefetchTarget(loc.pathname, loc.search);
  // 메일 주소가 아니면 done 을 세우지 않는다 — /login 에서 시작해 메일로 이동하는 경우처럼 나중 호출이 요청할 수 있어야 한다.
  if (!target) return undefined;
  done = true;
  // 주소·열림 마크는 지금 한 번 복사해 넘긴다 — 동적 import 를 받는 사이 화면이 주소를 옮기면(mailRootRedirect 등) 늦게 읽은 값이 첫 주소와 달라진다.
  const search = loc.search;
  const selected = inAppSelection ?? hasOpenMark(currentHistoryState(), 'messageId');
  // 응답 모양이 어긋나 판정 중 던져도 처리되지 않은 거부로 새지 않게 삼킨다 — 미리 받기는 덤이고 화면이 제 요청을 다시 낸다.
  // 실행부는 메일 주소일 때만 불러온다 — 메일 쿼리 모듈이 진입 번들에 실리지 않게 한다.
  return import('./initialMailPrefetchRun')
    .then(({ prefetchMail }) => prefetchMail(queryClient, target.accountId, target.list, search, selected))
    .catch(() => undefined);
}

/**
 * AppLayout 첫 커밋 뒤 미리 요청 — 토큰 직후 경로가 이미 돌았으면 아무것도 하지 않는다.
 * 로그인 전에 탭한 알림 목적지가 남아 있으면 셸은 / 에서 그려진 뒤 그 목적지로 옮기므로, 지금 주소 대신 그 목적지를 본다(이슈 미리 받기 WP-2116 과 같은 규칙).
 * 다른 테넌트 목적지는 전체 리로드로 옮겨 가므로 받지 않는다.
 */
export function useInitialMailPrefetch(): void {
  const queryClient = useQueryClient();
  const { activeTenant } = useAuth();
  const activeTenantId = activeTenant?.tenantId ?? null;
  useEffect(() => {
    if (done) return;
    const pending = peekPendingPushTarget();
    if (!pending) startInitialMailPrefetch(queryClient);
    else if (navigatesInPlace(pending, activeTenantId)) {
      // safeTarget 을 거친 같은 origin 상대 경로라 new URL 이 던지지 않는다.
      const url = new URL(pending.url, window.location.origin);
      // 알림 이동은 열림 마크 없는 딥링크라 앱 안 선택이 아니다 — 지금(/) 문서의 history.state 를 읽지 않고 바로 false 로 준다.
      startInitialMailPrefetch(queryClient, { pathname: url.pathname, search: url.search }, false);
    }
    // 셸의 첫 호출은 메일 주소였든 아니든 소비한다 — 이후 앱 안 이동·셸 재마운트에서 「첫 진입 미리 요청」이 다시 돌지 않게 한다.
    done = true;
    // 첫 커밋 뒤 한 번만 — 테넌트 변경으로 다시 돌지 않게 activeTenantId 는 의존성에서 뺀다(이슈 미리 받기와 같다).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient]);
}
