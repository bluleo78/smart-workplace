// WP-2636 「AI 위임 작업」 상자 — 개인 체크리스트(list)·보드(strip) 맨 위에서 AI 가 맡은 열린 작업을 모아 내 할 일과 분리한다.
// 머리는 접이식 button(aria-expanded, 상태는 글자로도), AI 표식(AiIcon)은 머리에 한 번만 두고 안의 상태 배지는 아이콘을 뺀다(hideIcon).
// 행 표시는 /me/ai-tasks 의 부품(RecurrenceMarker·AgentNextRun·reportLine·AssigneeAvatar)을 그대로 재사용한다.
// 접힘 상태는 localStorage 로 기억한다(기본 펼침). 모바일은 접힘 머리에 「내가 처리할 것」만 배지로, 펼침 행은 보고 시각을 숨긴다.
import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';

import { AgentNextRun, AgentStateBadge } from '@/components/ai/agentWork/AgentWorkBits';
import { AiIcon } from '@/components/ai/AiIcon';
import { relTime } from '@/components/ai/relTime';
import { AgentWorkRowMenu } from '@/components/issue/agentWork/AgentWorkRowMenu';
import { RecurrenceMarker } from '@/components/issue/recurrence/RecurrenceMarker';
import { AssigneeAvatar } from '@/components/users/UserAvatar';
import { useHistoryParam } from '@/hooks/useHistoryParam';
import { useIsMobile } from '@/hooks/useIsMobile';
import { usePersistentToggle } from '@/hooks/usePersistentToggle';
import { displayStale, displayState, primaryWork, reportLine } from '@/lib/agentWork';
import { cn } from '@/lib/utils';
import type { IssueResponse } from '@/types/issue';

import { aiDelegationStatusCounts, sortAiDelegated } from './aiDelegation';

/** 접힘 상태 저장 키 — 프로젝트와 무관하게 한 사용자의 취향이라 하나로 둔다. */
export const AI_BOX_OPEN_KEY = 'wp.aiDelegationBox.open';

/** 상태별 건수 배지 한 줄 — 사람이 할 일은 ai-accent 로 강조하고 글자로도 읽힌다(「검토 필요 1」). */
function CountBadges({ items, humanOnly }: { items: IssueResponse[]; humanOnly: boolean }) {
  const counts = aiDelegationStatusCounts(items).filter((c) => !humanOnly || c.human);
  if (counts.length === 0) return null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs" data-testid="ai-box-counts">
      {counts.map((c) => (
        <span
          key={c.label}
          className={cn('whitespace-nowrap', c.human ? 'font-medium text-ai-accent' : 'text-muted-foreground')}
        >
          {c.label} {c.count}
        </span>
      ))}
    </span>
  );
}

/** 상자 안 한 건 — list 는 2줄 행, strip 은 카드. 클릭은 ?task=N(cardTo 를 주면 그 링크). */
function BoxRow({
  projectKey,
  issue,
  variant,
  isMobile,
  cardTo,
}: {
  projectKey: string;
  issue: IssueResponse;
  variant: 'list' | 'strip';
  isMobile: boolean;
  cardTo?: (issue: IssueResponse) => string;
}) {
  const taskParam = useHistoryParam('task');
  const state = displayState(issue);
  const work = primaryWork(issue.agentWork);
  const { note, lastAt: ownAt } = reportLine(issue);
  const lastAt = ownAt ?? work?.updatedAt;
  const assignee = work?.worker ?? issue.assignees.find((a) => a.kind === 'AGENT');
  const isOpen = taskParam.value === String(issue.number);
  const isStrip = variant === 'strip';
  const className = cn(
    'flex min-h-11 w-full min-w-0 gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    // strip 은 제목이 두 줄까지 늘어나므로 내용을 위쪽에 맞춘다(list 는 한 줄이라 가운데).
    // 카드 래퍼가 기본 items-stretch 라 행이 카드 높이를 다 채워 한 줄 제목에도 hover·선택 배경이 아래 빈 띠로 남지 않는다.
    isStrip ? 'items-start' : 'items-center',
    isOpen && 'bg-accent',
  );
  // 경과 시간·상태 배지는 두 배치가 같은 요소를 쓰고 놓이는 자리만 다르다(strip: 메타 줄 안, list: 오른쪽 묶음). 둘 다 줄어들지 않는다.
  // 모바일은 보고 시각을 숨겨 폭을 제목에 준다.
  const lastEl =
    !isMobile && lastAt ? (
      <span className="shrink-0 text-xs text-muted-foreground" data-testid={`ai-box-last-${issue.number}`}>
        {relTime(lastAt)}
      </span>
    ) : null;
  const badgeEl = state ? (
    <span className="shrink-0">
      <AgentStateBadge state={state} stale={displayStale(issue)} hideIcon />
    </span>
  ) : null;
  // list 는 반복·다음 실행을 줄어들지 않게 두고, strip 은 줄어들게 둔다(긴 규칙은 말줄임하고 뒤의 배지가 잘리지 않는다). 단 strip 에서도 보고 문구(note)는 shrink-[999] 로 훨씬 먼저 줄어 다음 실행·반복이 같이 잘리지 않는다.
  const fixedCls = isStrip ? undefined : 'shrink-0';
  const body = (
    <>
      {assignee && <AssigneeAvatar user={assignee} size="xs" />}
      <span className={cn('flex min-w-0 flex-1 flex-col', isStrip && 'gap-0.5')}>
        {/* strip: 카드(w-96)에서 제목이 배지에 밀려 잘리지 않도록 두 줄까지 보이고, 긴 한 단어도 break-words 로 카드 안에서 꺾는다(WP-3025). */}
        <span
          className={isStrip ? 'line-clamp-2 break-words text-sm' : 'truncate text-sm'}
          title={isStrip ? issue.title : undefined}
          data-testid={`ai-box-title-${issue.number}`}
        >
          {issue.title}
        </span>
        {/* strip 의 둘째 줄은 경과 시간·상태 배지를 함께 담고, 넘치면 줄이 잘라 이웃 카드로 번지지 않게 한다. 상태가 없어도 줄 높이를 지킨다. */}
        <span
          className={cn('flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground', isStrip && 'min-h-4 overflow-hidden')}
          data-testid={`ai-box-meta-${issue.number}`}
        >
          {work && <AgentNextRun w={work} className={fixedCls} data-testid={`ai-box-next-${issue.number}`} />}
          {issue.recurrence && <RecurrenceMarker recurrence={issue.recurrence} className={fixedCls} data-testid={`ai-box-recur-${issue.number}`} />}
          {isStrip && lastEl}
          {isStrip && badgeEl}
          {note && (
            <span className="min-w-0 shrink-[999] truncate" data-testid={`ai-box-note-${issue.number}`}>
              {note}
            </span>
          )}
        </span>
      </span>
      {!isStrip && (
        <span className="flex shrink-0 items-center gap-2">
          {lastEl}
          {badgeEl}
        </span>
      )}
    </>
  );
  // 행 전체가 button/Link 라 ⋯ 메뉴(WP-2834)는 그 자식이 될 수 없다(상호작용 요소 중첩 금지) — flex 래퍼 안의 형제로 오른쪽에 둔다.
  // hover·선택 스타일은 래퍼가 아니라 행에 그대로 둔다. 카드(strip)의 테두리·배경·폭은 ⋯ 까지 감싸도록 래퍼가 가진다.
  const rowTestId = `ai-box-row-${issue.number}`;
  const menuEl = <AgentWorkRowMenu issue={issue} testId={rowTestId} />;
  // strip 래퍼는 기본 items-stretch 라 행이 카드 높이를 채우고, ⋯ 메뉴만 위쪽에 붙인다.
  // strip: ⋯ 단추의 -my-1 이 카드 위쪽 테두리를 덮지 않도록 위쪽 여백을 준다(WP-3123) — mt-2(8px) = -my-1(4px) 상쇄 + 테두리 안쪽 4px(우측 pr-1 과 대칭).
  const menu = isStrip ? <span className="mt-2 self-start">{menuEl}</span> : menuEl;
  const wrapperClassName = cn('flex min-w-0 gap-0.5', isStrip ? 'w-96 max-w-full shrink-0 rounded-md border bg-card pr-1' : 'w-full items-center');
  const row = cardTo ? (
    <Link to={cardTo(issue)} className={className} data-testid={rowTestId}>
      {body}
    </Link>
  ) : (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      onClick={() => (isOpen ? taskParam.close() : taskParam.open(String(issue.number)))}
      className={className}
      data-testid={rowTestId}
      data-project={projectKey}
    >
      {body}
    </button>
  );
  return (
    <div className={wrapperClassName}>
      {row}
      {menu}
    </div>
  );
}

/**
 * AI 위임 상자. items 가 비면 아무것도 그리지 않는다(본 목록 그대로).
 * hasMore — 상자 쿼리에 다음 페이지가 남았으면 건수 칩에 「+」를 붙인다(100건 상한 안내).
 */
export function AiDelegationBox({
  projectKey,
  items,
  variant = 'list',
  cardTo,
  hasMore = false,
  defaultOpen = true,
  bodyClassName,
  storageKey = AI_BOX_OPEN_KEY,
}: {
  projectKey: string;
  items: IssueResponse[];
  variant?: 'list' | 'strip';
  cardTo?: (issue: IssueResponse) => string;
  hasMore?: boolean;
  /** 저장된 접힘 값이 없을 때의 처음 상태 — 모바일 보드는 접어 한 줄로 시작한다(WP-2636). */
  defaultOpen?: boolean;
  /** 펼친 본문 추가 클래스 — 모바일 보드가 높이 상한을 걸어 보드 영역을 지킨다. */
  bodyClassName?: string;
  /** 접힘 상태 저장 키 — 모바일 보드 띠는 체크리스트와 다른 키를 써서, 거기서 펴 둬도 「접힌 한 줄로 시작」이 깨지지 않게 한다(WP-2636). */
  storageKey?: string;
}) {
  const isMobile = useIsMobile();
  const [open, toggle] = usePersistentToggle(storageKey, defaultOpen);
  if (items.length === 0) return null;
  const sorted = sortAiDelegated(items);
  return (
    <section className="rounded-lg border bg-card" aria-label="AI 위임 작업" data-testid="ai-delegation-box">
      <div className="flex min-h-8 items-center gap-2 px-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="ai-box-head"
        >
          <ChevronRight className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden="true" />
          <AiIcon className="h-4 w-4 shrink-0 text-ai-accent" />
          <span className="shrink-0 text-sm font-semibold">AI 위임 작업</span>
          <span className="shrink-0 rounded-full bg-muted px-2 text-xs text-muted-foreground" data-testid="ai-box-count">
            {items.length}
            {hasMore ? '+' : ''}
          </span>
          {/* 접힘 한 줄 — 데스크톱은 상태별 건수 전부, 모바일은 내가 처리할 것만. */}
          {!open && <CountBadges items={items} humanOnly={isMobile} />}
        </button>
        <Link to="/me/ai-tasks" className="inline-flex min-h-8 shrink-0 items-center rounded px-1 text-xs text-muted-foreground hover:text-foreground">
          전체 보기 ›
        </Link>
      </div>
      {open && (
        <div
          className={cn('px-1 pb-1', variant === 'strip' ? 'flex gap-2 overflow-x-auto' : 'space-y-0.5', bodyClassName)}
          data-testid="ai-box-body"
        >
          {sorted.map((it) => (
            <BoxRow key={it.id} projectKey={projectKey} issue={it} variant={variant} isMobile={isMobile} cardTo={cardTo} />
          ))}
        </div>
      )}
    </section>
  );
}
