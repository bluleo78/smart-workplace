import { LoadErrorState } from '@/components/LoadErrorState';
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest';

import { WidgetPausedStatus } from './WidgetPausedAnnouncer';

/**
 * 홈 위젯 공통 인라인 에러 상태 — 데이터 fetch 실패(5xx 등) 시 표시(#205).
 * 거짓 '빈 상태'와 명확히 구분하기 위해 destructive 안내문 + '다시 시도'(refetch) 버튼을 제공한다.
 * 첫 조회 전에 연결이 끊긴 경우(interrupted)는 실패가 아니라 끊김을 말한다(WP-3604).
 * 끊김은 안내가 아니라 WidgetPausedStatus 가 읽는다 — 홈에서는 위젯이 여럿이어도 한 번만 읽히게.
 * 모양은 앱 공통 불러오기 실패 상태(LoadErrorState inline, WP-865)를 그대로 쓴다 — 위젯만 여백이 조금 넓다.
 */
export function WidgetError({
  message = '불러오지 못했습니다',
  onRetry,
  retrying,
  testId,
  hint,
  paused,
  interrupted,
}: {
  message?: string;
  onRetry: () => void;
  /** 다시 부르는 중 — 버튼을 잠근다(연타가 같은 요청을 거듭 보내지 않게). */
  retrying?: boolean;
  testId: string;
  /** 사용자가 직접 풀 수 있는 원인일 때 붙이는 안내 한 줄(예: 설정에서 값을 바꾸라는 말). */
  hint?: string;
  /** 다시 부르기가 연결 끊김으로 멈춤 — LoadErrorState 로 넘긴다(WP-3565). */
  paused?: boolean;
  /** 실패가 아닌 끊김 안내 — 제목을 끊김 문구로 바꾸고(message 무시) hint 를 숨기며 흐리게 그린다(WP-3604). */
  interrupted?: boolean;
}) {
  return (
    <>
      <LoadErrorState
        variant="inline"
        title={interrupted ? LIST_PAUSED_LABEL : message}
        onRetry={onRetry}
        retrying={retrying}
        paused={paused}
        muted={interrupted}
        silent={interrupted}
        className="px-4 py-6"
        testId={testId}
        action={hint && !interrupted ? <p className="text-xs text-muted-foreground">{hint}</p> : undefined}
      />
      <WidgetPausedStatus paused={!!interrupted && !!paused} />
    </>
  );
}
