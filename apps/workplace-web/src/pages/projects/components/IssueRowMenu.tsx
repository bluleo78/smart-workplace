// 이슈 행·카드 「⋯」/우클릭 메뉴 — 데스크톱 전용(WP-273, 시안 A). 모바일은 useIssueRowActions 의 바텀시트가 맡는다.
// 목록·보드가 메뉴 하나만 소유하고(행 memo 유지), 열린 위치(x,y)에 0 크기 고정 트리거를 두어 Radix 드롭다운을 띄운다.
// 행 안이 아니라 표 밖 형제로 렌더한다 — 포털이어도 React 이벤트는 부모로 버블하므로, 행 안에 두면 항목 클릭이
// <tr onClick>(상세 이동)·드래그 리스너까지 올라간다.
import { Bot, CircleDot, ExternalLink, Hash, Layers, Link2, MessageSquareShare, SignalHigh, Trash2, UserRound } from 'lucide-react';
import { Fragment } from 'react';

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu';
import { useMenuFocusReturn } from '@/components/overlay/useMenuFocusReturn';
import { StatusBadge } from '@/components/ui/status-badge';

import { EpicColorDot } from '../../../components/issues/EpicColorDot';
import { IssuePriorityBars } from '../../../components/issues/IssuePriorityBars';
import { IssueStatusIcon } from '../../../components/issues/IssueStatusIcon';
import { AssigneeAvatar, CandidateAvatar, UserAvatar } from '../../../components/users/UserAvatar';
import { assigneeCandidates } from '../../../lib/assigneeCandidates';
import { ASSIGNEE_SECTION_HEADING_CLASS, assigneeSectionTestId, splitAssigneeSections } from '../../../lib/assigneeSections';
import { ISSUE_PRIORITY_OPTIONS } from '../../../lib/issueGrouping';
import { type RowMenuItems, rowMenuLabel, toSummary } from '../../../lib/issueRowMenu';
import { isSameParent } from '../../../lib/parentRef';
import { isInactiveUser } from '../../../lib/userStatus';
import type { IssuePriority, IssueResponse } from '../../../types/issue';
import type { MemberResponse } from '../../../types/project';
import type { ProjectStatus } from '../../../types/projectStatus';

/** 메뉴가 열린 대상 — at 은 뷰포트 좌표(우클릭 지점 또는 ⋯ 버튼 아래 모서리). */
export interface RowMenuTarget {
  issue: IssueResponse;
  at: { x: number; y: number };
  /** ⋯ 버튼에서 열면 오른쪽 끝 정렬(버튼 아래로 펼침), 우클릭이면 커서에서 시작. */
  align: 'start' | 'end';
  /** 메뉴를 연 요소(행·카드 또는 ⋯ 버튼) — 초점 복귀 범위(WP-1778). */
  origin?: HTMLElement;
  /** 적용 대상 이슈 번호 — 다중 선택 행에서 열면 선택 전체, 아니면 [issue.number]. */
  numbers: number[];
}

export function IssueRowMenu({
  target,
  onClose,
  items,
  statuses,
  members,
  agents,
  epics,
  epicsLoading,
  assigneeIds,
  onStatus,
  onPriority,
  onToggleAssignee,
  onBulkAssign,
  onEpic,
  onDelegate,
  onCopyLink,
  onCopyKey,
  onSendToChat,
  onOpenTab,
  onDelete,
}: {
  target: RowMenuTarget | null;
  onClose: () => void;
  items: RowMenuItems;
  /** 프로젝트 상태 목록(표시 순서, WP-808) — 보드는 컬럼에 있는 상태만. */
  statuses: ProjectStatus[];
  members: MemberResponse[];
  agents: MemberResponse[];
  /** 지정 가능한 진행 중 에픽 — 에픽 항목을 열 때만 쓰인다. */
  epics: IssueResponse[];
  /** 에픽 목록을 불러오는 중 — 메뉴를 처음 열 때 조회가 시작되므로 빈 목록을 「에픽 없음」뿐으로 오해하지 않게 표시한다. */
  epicsLoading: boolean;
  /** 단건 메뉴의 현재 담당자 id — 체크 토글 중에도 메뉴가 열려 있으므로 호출처가 로컬 상태로 들고 있다. */
  assigneeIds: number[];
  onStatus: (s: ProjectStatus) => void;
  onPriority: (p: IssuePriority) => void;
  onToggleAssignee: (m: MemberResponse) => void;
  /** 다중 선택 담당자 지정 — 일괄 바와 같은 집합 교체(빈 배열 = 미지정). */
  onBulkAssign: (userIds: number[]) => void;
  onEpic: (epic: IssueResponse | null) => void;
  onDelegate: (agent: MemberResponse) => void;
  onCopyLink: () => void;
  onCopyKey: () => void;
  // 채팅·이슈로 보내기(WP-1236) — 링크 복사 묶음에 둔다.
  onSendToChat: () => void;
  onOpenTab: () => void;
  onDelete: () => void;
}) {
  // 닫힐 때 초점을 연 요소로 돌려준다(WP-1778).
  const focusReturn = useMenuFocusReturn(target != null, target?.origin);
  const issue = target?.issue;
  const count = target?.numbers.length ?? 0;
  const bulk = count > 1;
  // 단건 현재 값 — 라디오처럼 ✓ 를 보여 준다(다중 선택은 행마다 달라 표시하지 않음).
  const cur = bulk ? null : issue;
  // 메뉴 접근 이름(WP-3151) — 단건은 ⋯ 단추와 같은 말(rowMenuLabel), 다중 선택은 고른 개수.
  const menuLabel = cur ? rowMenuLabel(cur) : bulk ? `선택한 ${count}개 이슈 작업 메뉴` : undefined;

  return (
    <DropdownMenu open={target != null} onOpenChange={(o) => !o && onClose()} modal>
      <DropdownMenuTrigger asChild>
        {/* 0 크기 고정 앵커 — 우클릭 지점·⋯ 버튼 모서리. 탭 순서·스크린리더에서 뺀다. */}
        <span
          aria-hidden="true"
          tabIndex={-1}
          className="pointer-events-none fixed size-0"
          style={{ left: target?.at.x ?? 0, top: target?.at.y ?? 0 }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={target?.align ?? 'start'}
        sideOffset={4}
        className="w-56"
        data-testid="issue-row-menu"
        // Radix 는 메뉴 이름을 트리거(위의 aria-hidden 빈 앵커 span)에서 aria-labelledby 로 가져오는데, 앵커가 비어 있어
        // 이름이 공백이다(WP-3151). aria-label 로 이름을 주고 aria-labelledby 는 undefined 로 덮어 이름 계산이 aria-label 로 가게 한다
        // (Radix 가 contentProps 를 뒤에 펼치므로 덮어쓸 수 있다). 단건 문구는 ⋯ 단추의 aria-label 과 같은 말이다.
        aria-label={menuLabel}
        aria-labelledby={undefined}
        // 앵커가 보이지 않는 span 이라 Radix 기본 복귀는 막고, 앵커 span 대신 메뉴를 연 요소(⋯ 단추 등)로
        // 초점을 돌려준다 — 항목이 다른 입력기로 초점을 옮겼다면 건드리지 않는다(WP-1778).
        onCloseAutoFocus={focusReturn.onCloseAutoFocus}
      >
        {bulk && <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">선택한 {count}개 이슈</DropdownMenuLabel>}

        {/* 상태 목록을 아직 못 받았으면(로딩 중) 빈 하위 메뉴 대신 항목을 숨긴다. */}
        {items.status && statuses.length > 0 && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger data-testid="row-menu-status"><CircleDot />상태</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {statuses.map((s) => (
                <DropdownMenuCheckboxItem key={s.id} checked={cur?.statusId === s.id} onSelect={() => onStatus(s)} data-testid={`row-menu-status-${s.id}`}>
                  <IssueStatusIcon status={s.category} color={s.color} decorative />
                  {s.name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}

        {items.assignee && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger data-testid="row-menu-assignee"><UserRound />담당자</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-72 w-56 overflow-y-auto">
              {bulk && (
                <DropdownMenuItem onSelect={() => onBulkAssign([])} data-testid="row-menu-assignee-none">미지정</DropdownMenuItem>
              )}
              {/* 비활성 구성원은 후보에서 빼되, 단건이면 메뉴를 열 때 담당 중이던 사람은 남긴다(WP-487) — 지금 담당자로 다시 계산하면
                  정지된 사람을 해제하는 순간 줄이 말없이 사라졌다(WP-1160). 해제한 뒤에는 남겨 두되 다시 체크는 막는다 — 서버가 정지된 사람을
                  새로 담당자로 넣는 것을 거부한다(WP-487, 담당자 선택기와 같음). */}
              {/* 사람 → AI · 그룹 → AI · 그룹 없음 구역(WP-2918) — 비활성·지정 불가를 거른 뒤에 나눈다. 구역 안 AI 행엔 배지·꼬리표가 없다(머리말이 AI 임을 말한다). */}
              {splitAssigneeSections(assigneeCandidates(members, bulk ? [] : (target?.issue.assignees.map((a) => a.id) ?? []))).map((section) => (
                <Fragment key={section.key}>
                  <DropdownMenuLabel
                    data-testid={assigneeSectionTestId(section.key)}
                    className={ASSIGNEE_SECTION_HEADING_CLASS}
                  >
                    {section.heading}
                  </DropdownMenuLabel>
                  {section.members.map((m) =>
                    bulk ? (
                      <DropdownMenuItem key={m.userId} onSelect={() => onBulkAssign([m.userId])} data-testid={`row-menu-assignee-${m.userId}`}>
                        <AssigneeAvatar user={toSummary(m)} size="xs" />
                        <span className="truncate">{m.name}</span>
                      </DropdownMenuItem>
                    ) : (
                      // 단건은 다중 담당자 토글 — 고른 뒤에도 메뉴를 열어 두어 여러 명을 연달아 바꿀 수 있게 한다.
                      <DropdownMenuCheckboxItem
                        key={m.userId}
                        checked={assigneeIds.includes(m.userId)}
                        disabled={isInactiveUser(m) && !assigneeIds.includes(m.userId)}
                        onSelect={(e) => {
                          e.preventDefault();
                          onToggleAssignee(m);
                        }}
                        data-testid={`row-menu-assignee-${m.userId}`}
                      >
                        <CandidateAvatar user={toSummary(m)} />
                        <span className="truncate">{m.name}</span>
                        {isInactiveUser(m) && (
                          <StatusBadge type="inactive" className="shrink-0">
                            비활성
                          </StatusBadge>
                        )}
                      </DropdownMenuCheckboxItem>
                    ),
                  )}
                </Fragment>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}

        {items.priority && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger data-testid="row-menu-priority"><SignalHigh />우선순위</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {ISSUE_PRIORITY_OPTIONS.map((o) => (
                <DropdownMenuCheckboxItem key={o.value} checked={cur?.priority === o.value} onSelect={() => onPriority(o.value)} data-testid={`row-menu-priority-${o.value}`}>
                  <IssuePriorityBars priority={o.value} />
                  {o.label}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}

        {items.epic && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger data-testid="row-menu-epic"><Layers />에픽</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-72 w-64 overflow-y-auto">
              <DropdownMenuCheckboxItem checked={cur?.parent == null} onSelect={() => onEpic(null)} data-testid="row-menu-epic-none">
                에픽 없음
              </DropdownMenuCheckboxItem>
              {epicsLoading && (
                <DropdownMenuItem disabled data-testid="row-menu-epic-loading">불러오는 중…</DropdownMenuItem>
              )}
              {/* 체크는 프로젝트까지 비교한다 — 부모가 다른 프로젝트 에픽(CLA-5)이면 이 프로젝트 에픽 #5 에 체크하지 않는다(WP-1039). */}
              {epics.map((e) => (
                <DropdownMenuCheckboxItem key={e.number} checked={cur != null && cur.parent != null && isSameParent(cur.parent, e, cur.projectKey)} onSelect={() => onEpic(e)} data-testid={`row-menu-epic-${e.number}`}>
                  <EpicColorDot epic={e} />
                  <span className="min-w-0 flex-1 truncate">{e.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{e.childDoneCount}/{e.childCount}</span>
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}

        {items.ai &&
          (agents.length === 1 ? (
            <DropdownMenuItem onSelect={() => onDelegate(agents[0])} className="text-ai-accent [&_svg]:text-ai-accent" data-testid="row-menu-ai">
              <Bot />AI에게 맡기기
            </DropdownMenuItem>
          ) : (
            // AI 멤버가 여럿이면 누구에게 맡길지 고른다.
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className="text-ai-accent [&_svg]:text-ai-accent" data-testid="row-menu-ai"><Bot />AI에게 맡기기</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {agents.map((a) => (
                  <DropdownMenuItem key={a.userId} onSelect={() => onDelegate(a)} data-testid={`row-menu-ai-${a.userId}`}>
                    <UserAvatar user={toSummary(a)} size="xs" agent />
                    {a.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ))}

        {items.copy && (
          <>
            {(items.status || items.ai) && <DropdownMenuSeparator />}
            <DropdownMenuItem onSelect={onCopyLink} data-testid="row-menu-copy-link"><Link2 />링크 복사</DropdownMenuItem>
            <DropdownMenuItem onSelect={onCopyKey} data-testid="row-menu-copy-key">
              <Hash />키 복사
              <span className="ml-auto font-mono text-xs text-muted-foreground">{issue ? `${issue.projectKey}-${issue.number}` : ''}</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onSendToChat} data-testid="row-menu-send-to-chat"><MessageSquareShare />채팅·이슈로 보내기…</DropdownMenuItem>
            <DropdownMenuItem onSelect={onOpenTab} data-testid="row-menu-open-tab"><ExternalLink />새 탭에서 열기</DropdownMenuItem>
          </>
        )}

        {items.delete && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onDelete} data-testid="row-menu-delete">
              <Trash2 />{bulk ? `${count}개 삭제` : '삭제'}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
