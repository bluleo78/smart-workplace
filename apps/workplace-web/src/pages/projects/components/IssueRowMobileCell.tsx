// 모바일 이슈 행 셀 — 표 칸 대신 한 칸(colSpan) 안에 2줄 블록을 그린다(WP-194).
// 1줄: 상태 아이콘 + 제목(최대 2줄). 2줄: 키 · ◆에픽 · 높음 · 마감 · 하위 n/m · 첫 라벨(+N) … 담당자.
// 표 구조(<tr>)를 유지해야 평면/그룹/사이클 구간 목록이 같은 행 컴포넌트를 계속 공유할 수 있다.
import { CheckCircle2 } from 'lucide-react';
import { Link } from 'react-router-dom';

import { IssueStatusIcon } from '../../../components/issues/IssueStatusIcon';
import { issueClosedTitleClass } from '../../../lib/issueClosedTitle';
import { cn } from '../../../lib/utils';
import type { IssueResponse } from '../../../types/issue';
import type { OpenRowMenu } from '../hooks/useIssueRowActions';
import { IssueMobileMeta } from './IssueMobileMeta';
import { RowMenuButton } from './RowMenuButton';

export function IssueRowMobileCell({
  issue: it,
  projectKey,
  to,
  selected,
  menuOpen,
  hideEpic,
  colSpan,
  onOpenMenu,
  treeChild = false,
}: {
  issue: IssueResponse;
  projectKey: string;
  to: string;
  selected: boolean;
  /** 모바일 작업 시트가 열린 행 — 강조 배경 위 종료 제목의 대비를 유지한다. */
  menuOpen: boolean;
  hideEpic: boolean;
  /** 표 컬럼 수 — IssueListRow 가 넘긴다(상수를 여기서 import 하면 순환 참조). */
  colSpan: number;
  /** 「⋯」 → 액션 시트(WP-273 시안 M1). 선택 모드에선 탭이 선택 토글이라 숨긴다. */
  onOpenMenu?: OpenRowMenu;
  /** 트리 하위 행(WP-2652) — 왼쪽을 들여쓰고 └ 를 앞에 둔다. 모바일 메타엔 부모 칩이 없어 숨길 것은 없다. */
  treeChild?: boolean;
}) {
  return (
    <td colSpan={colSpan} className={cn('py-2.5', treeChild ? 'pr-1 pl-5' : 'px-1')}>
      <div className="flex min-w-0 items-start gap-2">
        {treeChild && (
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-muted-foreground" data-testid={`issue-row-${it.number}-tree-guide`}>
            └
          </span>
        )}
        <span className="mt-0.5 shrink-0">
          {/* 선택 표시는 상태 아이콘과 같은 18px — 바뀌어도 제목이 밀리지 않게. */}
          {selected ? (
            <CheckCircle2 className="h-[18px] w-[18px] text-primary" aria-label="선택됨" />
          ) : (
            <IssueStatusIcon status={it.status} name={it.statusName} color={it.statusColor} />
          )}
        </span>
        <div className="min-w-0 flex-1">
          {/* 제목 = 실제 링크(접근점). 행 onClick 과 history 이중 push 를 막으려 stopPropagation. */}
          <Link
            to={to}
            onClick={(e) => e.stopPropagation()}
            data-testid={`issue-row-${it.number}-title`}
            className={cn(
              'line-clamp-2 break-words text-sm font-medium leading-snug [-webkit-touch-callout:none]',
              issueClosedTitleClass(it.status),
              // 선택 배경 위에서도 종료 제목을 전경색으로 보여 대비를 지킨다.
              (selected || menuOpen) && 'text-foreground',
            )}
          >
            {it.title}
          </Link>
          <IssueMobileMeta issue={it} projectKey={projectKey} testIdPrefix={`issue-row-${it.number}`} hideEpic={hideEpic} selected={selected} />
        </div>
        {onOpenMenu && <RowMenuButton issue={it} onOpenMenu={onOpenMenu} alwaysVisible testId={`issue-row-${it.number}-menu`} />}
      </div>
    </td>
  );
}
