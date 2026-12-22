// 조건을 바꾼 뒤 새 결과를 받는 동안의 표시(WP-1049) — 이전 결과를 흐리게 그대로 두고 위에 얇은 진행 막대를 돌린다.
// 왜: 저장한 뷰·필터를 바꿀 때 이전 목록 → 스켈레톤 → 새 목록으로 화면이 세 번 바뀌어 중간 상태가 비쳤다.
//     이전 결과를 자리채움(placeholderData)으로 두고 새 결과가 오면 한 번에 바꾼다 — 레이아웃이 흔들리지 않는다.
// 흐린 동안은 입력을 막는다(inert) — 옛 행을 눌러 열거나 고르면 지금 조건과 다른 이슈를 다루게 된다.
// 초점 복귀(WP-3149): inert 가 걸리면 안쪽에 있던 초점(예: 눌러서 정렬을 바꾼 머리 단추)이 body 로 떨어져 키보드 사용자가 길을 잃는다.
//     마지막으로 초점을 가졌던 요소를 기억해 두었다가, 새로 고침이 끝났을 때 초점이 갈 곳 없이 body 에 있으면 되돌린다.
import { type ReactNode, useRef } from 'react';

import { useRestoreFocusOnExit } from '@/hooks/useRestoreFocusOnExit';
import { cn } from '@/lib/utils';

export function RefreshingResults({
  refreshing,
  className,
  children,
}: {
  /** 이전 조건의 결과를 자리채움으로 보이는 중인가(쿼리의 isPlaceholderData). */
  refreshing: boolean;
  /** 바깥 상자 클래스 — 높이를 받는 부모 안이면 h-full 을 준다(안쪽 상자도 h-full 로 이어 받는다). */
  className?: string;
  children: ReactNode;
}) {
  // 안쪽 상자에서 마지막으로 초점을 가졌던 요소 — 상자 밖으로 초점이 나가면 비운다.
  const lastFocused = useRef<HTMLElement | null>(null);
  // 새로 고침이 끝났을 때 초점이 body 에 빠져 있으면 그 요소로 되돌린다(사라진 요소의 focus 는 아무 일도 하지 않는다).
  useRestoreFocusOnExit(refreshing, lastFocused);

  return (
    <div className={cn('relative', className)} aria-busy={refreshing || undefined}>
      {refreshing && (
        <span
          role="progressbar"
          aria-label="새 조건으로 불러오는 중"
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 overflow-hidden bg-primary/15"
          data-testid="results-refreshing"
        >
          {/* 문서 변환·메일 첨부와 같은 불확정 막대(animate-convert-indeterminate) — 움직임 줄이기 설정이면 멈춰 둔다. */}
          <span className="block h-full animate-convert-indeterminate bg-primary motion-reduce:animate-none" />
        </span>
      )}
      <div
        inert={refreshing}
        className={cn('h-full transition-opacity', refreshing && 'opacity-50')}
        onFocusCapture={(e) => {
          // 포털(메뉴 등)로 간 초점은 React 이벤트로 올라와도 상자 밖이라 기억하지 않는다.
          if (e.currentTarget.contains(e.target)) lastFocused.current = e.target as HTMLElement;
        }}
        onBlurCapture={(e) => {
          // 상자 안 요소 사이를 오간 blur 는 곧 focus 가 새 요소로 갱신하니 둔다. 상자 밖으로 나갈 때만 비운다.
          // relatedTarget 이 없는 blur(빈 곳 클릭·창 전환)도 비운다 — 다만 inert 가 걸려 생긴 blur 는 되돌릴 대상이라 둔다.
          const next = e.relatedTarget;
          const leftBox = next instanceof Node ? !e.currentTarget.contains(next) : !e.currentTarget.hasAttribute('inert');
          if (leftBox) lastFocused.current = null;
        }}
      >
        {children}
      </div>
    </div>
  );
}
