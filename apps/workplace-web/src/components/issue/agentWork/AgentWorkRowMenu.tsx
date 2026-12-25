// 이슈 목록 행의 ⋯ 메뉴(WP-2834) — 줄 링크 메뉴(RowLinkMenu: 링크 복사·키 복사·보내기…) 위에 「작업 기록 정리…」를 더한다.
// 왜: 끊긴 AI 작업 기록(무소식 WORKING·지난 예정 SCHEDULED)을 상세까지 들어가지 않고 목록에서 바로 끝낼 수 있게 한다.
// 어떤 행에 보일지는 서버가 행마다 싣는 viewerCanCancel(취소 API 와 같은 규칙)만 본다 — 웹은 권한을 다시 계산하지 않는다.
// 이 컴포넌트는 링크·버튼인 행 안에 놓인다 — 메뉴·확인 창은 포털이지만 React 이벤트는 부모 트리로 올라오므로,
// 감싼 요소에서 click·keydown·contextmenu 를 막아 행이 열리거나 행 단축키·우클릭 메뉴가 끼어들지 않게 한다.
import { MoreHorizontal } from 'lucide-react';
import { memo, useRef, useState } from 'react';

import { DropdownMenuItem } from '@/components/overlay/dropdown-menu';
import { RowLinkMenu } from '@/components/share/RowLinkMenu';
import { type RowLinkMenuAnchor, rowLinkMenuAnchorFromButton } from '@/components/share/rowLinkMenuAnchor';
import { Button } from '@/components/ui/button';
import { formatIssueKey } from '@/lib/issueKey';
import { issueShareTarget } from '@/lib/shareTarget';
import { stopPropagationProps } from '@/lib/stopPropagation';
import type { AgentWorkView, IssueResponse } from '@/types/issue';

import { AgentWorkCancelDialog } from './AgentWorkCancelDialog';

interface Props {
  issue: IssueResponse;
  /** 이 줄의 테스트 id 접두 — `${testId}-more`(⋯), `${testId}-menu`(메뉴), `${testId}-cancel-${작업자 id}`(정리 항목). */
  testId: string;
}

// 목록 행마다 달리므로 memo 로 감싼다 — 부모(행·목록)가 다시 그려져도 issue 가 그대로면 메뉴는 다시 그리지 않는다.
export const AgentWorkRowMenu = memo(function AgentWorkRowMenu({ issue, testId }: Props) {
  const [anchor, setAnchor] = useState<RowLinkMenuAnchor | null>(null);
  // 정리하려고 고른 행 — 작업자·상태를 고를 때 값으로 붙잡는다. 요청 중에 목록이 다시 읽혀 viewerCanCancel 이 꺼져도 확인 창이 유지된다.
  const [picked, setPicked] = useState<Pick<AgentWorkView, 'worker' | 'state'> | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);

  const cancelable = (issue.agentWork ?? []).filter((w) => w.viewerCanCancel);

  // 확인 창이 닫히면(닫기·Esc·정리 끝남) 고른 행을 비우고 ⋯ 로 초점을 돌려준다 — Radix 가 창의 초점을 거두고 난 다음 프레임에 준다.
  const handleDialogOpenChange = (open: boolean) => {
    if (open) return;
    setPicked(null);
    requestAnimationFrame(() => moreRef.current?.focus({ preventScroll: true }));
  };

  return (
    <span className="inline-flex shrink-0" {...stopPropagationProps}>
      <Button
        ref={moreRef}
        type="button"
        // icon-sm(32px) — 터치·포인터 최소 타깃(WP-2834 리뷰 후속, WP-2851 과 같은 기준). 세로는 -my-1 로 줄 높이를 늘리지 않는다.
        size="icon-sm"
        variant="ghost"
        className="-my-1"
        // 목록에 ⋯ 가 여럿이라 스크린 리더가 어느 이슈의 것인지 알 수 있게 이름에 키를 넣는다(WP-3572). 툴팁은 짧게 둔다.
        aria-label={`${formatIssueKey(issue.projectKey, issue.number)} 더 보기`}
        title="더 보기"
        aria-haspopup="menu"
        data-testid={`${testId}-more`}
        onClick={(e) => {
          // 링크(<a>) 안에 놓여도 이동하지 않는다.
          e.preventDefault();
          // Safari 는 마우스로 누른 단추에 초점을 주지 않는다(WP-3574) — 창 렌더링 표는 초점이 든 행을 고정하므로, 직접 주지 않으면
          // 메뉴·확인 창이 열린 채 재조회로 행이 창 밖에 옮겨 갈 때 함께 사라진다.
          e.currentTarget.focus({ preventScroll: true });
          setAnchor(rowLinkMenuAnchorFromButton(e.currentTarget));
        }}
      >
        <MoreHorizontal className="size-4" />
      </Button>
      {/* 메뉴는 열린 동안만 그린다(목록 줄마다 메뉴를 늘 마운트하지 않는다). */}
      {anchor && (
        <RowLinkMenu
          target={issueShareTarget(issue.projectKey, issue.number, issue.title)}
          anchor={anchor}
          onClose={() => setAnchor(null)}
          testId={`${testId}-menu`}
        >
          {cancelable.map((w) => (
            <DropdownMenuItem
              key={w.worker.id}
              data-testid={`${testId}-cancel-${w.worker.id}`}
              onSelect={() => setPicked({ worker: w.worker, state: w.state })}
            >
              {cancelable.length > 1 ? `작업 기록 정리… (${w.worker.name})` : '작업 기록 정리…'}
            </DropdownMenuItem>
          ))}
        </RowLinkMenu>
      )}
      {picked && (
        <AgentWorkCancelDialog
          projectKey={issue.projectKey}
          issueNumber={issue.number}
          worker={picked.worker}
          state={picked.state}
          open
          onOpenChange={handleDialogOpenChange}
        />
      )}
    </span>
  );
});
