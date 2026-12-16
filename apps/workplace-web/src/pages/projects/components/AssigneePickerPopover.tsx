// 이슈 담당자 다중 선택 픽커 — LabelPickerPopover 와 동일 패턴.
// 팝오버가 열릴 때 current 를 selected 로 reset, 닫힐 때 바뀐 것(add/remove)만 PATCH 호출.

import { UserPlus } from 'lucide-react';
import { useMemo, useState } from 'react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/status-badge';
import { labelWithValue } from '@/lib/labelWithValue';
import { cn, usernameHandle } from '@/lib/utils';

import { INLINE_FIELD_CLASS, INLINE_FIELD_RAIL_CLASS } from '../../../components/issue/inlineField';
import { AgentBadge } from '../../../components/users/AgentBadge';
import { AgentGroupTag } from '../../../components/users/AgentGroupTag';
import { PersonCardTrigger } from '../../../components/users/personCard/PersonCardTrigger';
import { AssigneeAvatar, CandidateAvatar } from '../../../components/users/UserAvatar';
import { useProjectMembers } from '../../../hooks/queries/useProjectMembers';
import { useUpdateIssueAssignees } from '../../../hooks/queries/useUpdateIssueAssignees';
import { assigneeCandidates } from '../../../lib/assigneeCandidates';
import {
  ASSIGNEE_SECTION_HEADING_CLASS,
  assigneeSectionsForQuery,
  assigneeSectionTestId,
  isAssigneeSearch,
  matchesAssigneeQuery,
} from '../../../lib/assigneeSections';
import { diffIds, isEmptyDiff } from '../../../lib/idDiff';
import { toSummary } from '../../../lib/issueRowMenu';
import { displayNameWithStatus, isInactiveUser } from '../../../lib/userStatus';
import { assignHint, hasAssignedStartWorkflow, useAssignPreview } from '../../../lib/workflow';
import { useProjectWorkflows } from '../../../lib/workflows';
import type { UserSummary } from '../../../types/user';

/**
 * 담당 미리보기 안내 줄(WP-2120) — 지금 고른 집합이 워크플로우를 시작하면 「▶」, 새로 더한 AI 가 시작 조건에 안 맞으면 「⚠」.
 * 팝오버 내용 안에만 있어 열렸을 때만 묻는다. 담당 지정 트리거가 있는 켜진 워크플로우가 있고 새로 더한 사람이 있을 때만 묻고,
 * 미리보기가 실패하면 줄만 없다(저장은 그대로 된다).
 * WP-2182 리뷰 후속 — 기준은 IssueWorkflowCard 와 같은 hasAssignedStartWorkflow 다. 켜진 정의가 라벨 추가 등 다른 트리거만 가지면
 * 서버는 담당 지정으로 시작하지 않고 AI 를 그대로 깨우므로, 「AI 는 이 할당으로 일하지 않습니다」 경고는 틀린 말이 된다.
 */
function AssignStartHint({
  issueId,
  projectId,
  selected,
  hasAdded,
  addedAgents,
}: {
  issueId: number;
  projectId: number | undefined;
  selected: number[];
  /** 담당에 새로 더한 사람이 있는가 — 빼기만 하는 변경은 시작과 무관해 묻지 않는다. */
  hasAdded: boolean;
  addedAgents: { username: string; name: string }[];
}) {
  const wfList = useProjectWorkflows(projectId);
  // 미리보기는 편집기를 연 때의 담당(baseline)에서 고른 결과(selected)를 기준으로 한다 — 저장은 diff(add/remove)만 보내므로, 열어 둔 사이
  // 다른 세션이 담당을 바꿨다면 실제 결과와 안내가 어긋날 수 있다(안내는 참고용이고 저장 결과에는 영향이 없다, WP-2642 리뷰 후속).
  const enabled = hasAssignedStartWorkflow(wfList.data) && hasAdded && selected.length > 0;
  const preview = useAssignPreview(issueId, selected, enabled);
  const hint = enabled ? assignHint(preview.data, addedAgents) : null;
  if (!hint) return null;
  return (
    <p
      role="status"
      data-testid="assign-start-hint"
      className={cn('mt-2 border-t pt-2 text-xs', hint.kind === 'warn' ? 'text-warning-text' : 'text-muted-foreground')}
    >
      {hint.text}
    </p>
  );
}

export function AssigneePickerPopover({
  projectKey,
  issueNumber,
  current,
  disabled = false,
  personCard = false,
  issueId,
  projectId,
  closed = false,
}: {
  projectKey: string;
  issueNumber: number;
  current: UserSummary[];
  /** 워크플로 편집 권한 없을 때 트리거 비활성화 — IssuePropertyRail 과 동일 idiom. */
  disabled?: boolean;
  /**
   * 담당자 이름을 누르면 사람 카드를 연다(WP-1767, 이슈 상세 레일). 켜면 고르기 단추가 필드 전체를 덮는 겹 단추가 되고
   * 이름(카드 단추)만 그 위에서 포인터를 받는다 — 단추 안에 단추를 둘 수 없어서다. 끄면 지금처럼 필드 전체가 한 단추.
   */
  personCard?: boolean;
  /** 이슈·프로젝트 숫자 id(WP-1989) — 둘 다 있고 담당 지정으로 시작될 수 있는 워크플로우가 켜져 있으면 담당 미리보기 안내 줄(WP-2120)을 보인다. */
  issueId?: number;
  projectId?: number;
  /** 닫힌(완료·취소) 이슈면 안내 줄을 보이지 않는다 — 서버도 닫힌 이슈에서는 시작하지 않는다. */
  closed?: boolean;
}) {
  const members = useProjectMembers(projectKey);
  const update = useUpdateIssueAssignees(projectKey, issueNumber, issueId);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<number[]>(() => current.map((u) => u.id));
  // 편집기를 연 시점의 담당 id — 닫을 때 current 가 아니라 이것과 비교한다(그사이 다른 세션이 넣은 담당을 지우지 않는다, WP-2642).
  // state 로 둔다 — 렌더 중 안내 계산(addedIds)도 같은 기준을 읽어야 해서다(ref 는 렌더 중 읽을 수 없다).
  const [baseline, setBaseline] = useState<number[]>(() => current.map((u) => u.id));

  // 이름·유저명·그룹명 부분일치 검색 — 대소문자 무시(WP-2918: 그룹명으로도 찾는다).
  const filtered = useMemo(() => {
    // 비활성 구성원은 후보에서 빼되, 이미 담당 중이면 해제할 수 있게 남긴다(WP-487). 구역 나누기는 이렇게 거른 뒤에 한다.
    return assigneeCandidates(members.data, current.map((u) => u.id)).filter((m) => matchesAssigneeQuery(m, search));
  }, [members.data, search, current]);
  // 검색 중이면 머리말 없는 평평한 목록, 아니면 사람 → AI · 그룹 → AI · 그룹 없음 구역(WP-2918).
  const searching = isAssigneeSearch(search);
  const sections = useMemo(() => assigneeSectionsForQuery(filtered, search), [filtered, search]);

  // 새로 더한 사람(selected 중 current 에 없는)과 그중 AI — 안내 줄의 질문·경고 대상(WP-2120).
  // 기준은 저장 diff 와 같은 baseline(연 시점) — 열어 둔 사이 current 가 바뀌어도 내가 더한 사람이 「새로 더한」 쪽에 남는다.
  const addedIds = selected.filter((id) => !baseline.includes(id));
  const addedAgents = (members.data ?? []).filter((m) => m.kind === 'AGENT' && addedIds.includes(m.userId));

  function toggle(id: number) {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  // 열릴 때: 외부 갱신 반영을 위해 selected 를 current 로 reset.
  // 닫힐 때: 열 때 집합 대비 바뀐 경우만 mutate — 동일하면 네트워크 호출 X.
  function onOpenChange(next: boolean) {
    if (next) {
      const ids = current.map((u) => u.id);
      setBaseline(ids);
      setSelected(ids);
      setSearch('');
    } else {
      const diff = diffIds(baseline, selected);
      if (!isEmptyDiff(diff)) {
        // 바꾼 것(add·remove)만 보낸다(WP-2642). 시작 여부는 보내지 않는다 — 서버가 시작 조건에 맞으면 같은 요청에서 시작한다(WP-2120).
        update.mutate(diff);
      }
    }
    setOpen(next);
  }

  // 담당자 칩 — 정지된 담당자는 흐린 이름 + 「비활성」 배지(WP-1080). AGENT 는 별도 칩 대신 아바타에 에이전트 표식(ring + Bot 마커).
  const chips =
    current.length === 0 ? (
      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
        <UserPlus className="h-4 w-4" />
        미지정
      </span>
    ) : (
      current.map((u) => {
        const inactive = isInactiveUser(u);
        const person = (
          <>
            {/* 카드 단추 안에서는 아바타를 장식으로 — 이름이 바로 옆에 있어 두 번 읽히지 않게(AI 여부는 단추 이름이 알린다). */}
            <AssigneeAvatar user={u} size="xs" decorative={personCard} />
            <span className={cn(inactive && 'text-muted-foreground', personCard && 'hover:underline')}>{u.name}</span>
          </>
        );
        return (
          <span key={u.id} className="inline-flex items-center gap-1" data-testid={`issue-assignee-${u.id}`}>
            {personCard ? (
              // 이름·아바타를 누르면 사람 카드 — 겹 단추 위에서 포인터를 받는다(pointer-events-auto).
              <PersonCardTrigger
                person={u}
                label={u.kind === 'AGENT' ? `${u.name} (에이전트)` : undefined}
                className="pointer-events-auto inline-flex items-center gap-1"
              >
                {person}
              </PersonCardTrigger>
            ) : (
              person
            )}
            {inactive && (
              <StatusBadge type="inactive" className="shrink-0" data-testid={`issue-assignee-${u.id}-inactive`}>
                비활성
              </StatusBadge>
            )}
          </span>
        );
      })
    );
  // 이름에 보이는 값(담당자 이름들/미지정)을 붙인다 — aria-label 이 안쪽 글자를 덮어써 값을 못 읽었다(WP-853).
  const triggerLabel = labelWithValue('담당자 편집', current.length === 0 ? '미지정' : current.map(displayNameWithStatus).join(', '));

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {personCard ? (
        // 담당자 필드 — 고르기 단추가 필드 전체를 덮고(빈 자리를 누르면 고르기), 칩 줄은 그 위에 얹되 포인터를 통과시킨다.
        <div className={cn('relative items-center border border-transparent text-left text-sm', INLINE_FIELD_RAIL_CLASS)}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={triggerLabel}
              data-testid="assignee-picker-trigger"
              disabled={disabled}
              className={cn('absolute inset-0', INLINE_FIELD_CLASS)}
            />
          </PopoverTrigger>
          {/* 고르기를 못 쓰면(권한 없음·저장 중) 값 줄을 예전처럼 흐린다 — 겹 단추의 disabled:opacity-50 이 위에 얹은 칩까지는 닿지 않는다. 이름은 그래도 카드를 연다. */}
          <span
            className={cn('pointer-events-none relative flex flex-1 flex-wrap items-center gap-2', disabled && 'opacity-50')}
            data-testid="issue-assignees"
          >
            {chips}
          </span>
        </div>
      ) : (
        <PopoverTrigger asChild>
          {/* 담당자 필드 — 값(담당자/미지정)을 보여주는 풀폭 인라인 필드.
              평소 borderless, 호버 시 보더+배경(편집 가능 신호). 클릭→팝오버, 외부클릭→닫힘(Radix). */}
          <button
            type="button"
            aria-label={triggerLabel}
            data-testid="assignee-picker-trigger"
            disabled={disabled}
            className={cn(INLINE_FIELD_RAIL_CLASS, INLINE_FIELD_CLASS)}
          >
            <span className="flex flex-1 flex-wrap items-center gap-2" data-testid="issue-assignees">
              {chips}
            </span>
          </button>
        </PopoverTrigger>
      )}
      {/* WP-2058: role=dialog 이름 — 스크린리더가 어느 칸의 팝오버인지 읽게 한다 */}
      <PopoverContent className="w-80 p-2" data-testid="assignee-picker" aria-label="담당자 선택">
        <Input
          placeholder="멤버 검색"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="mb-2"
          aria-label="멤버 검색"
        />
        <div className="max-h-64 overflow-y-auto space-y-1">
          {sections.map((section) => (
            <div key={section.key} className="space-y-1">
              {/* 구역 머리말(WP-2918) — 검색 중에는 없다. */}
              {!searching && (
                <div
                  data-testid={assigneeSectionTestId(section.key)}
                  className={ASSIGNEE_SECTION_HEADING_CLASS}
                >
                  {section.heading}
                </div>
              )}
              {section.members.map((m) => (
                <label
                  key={m.userId}
                  // WP-461: 이름·아이디는 각자 한 줄 말줄임(멤버 검색 팝오버와 같은 규칙) — 긴 이름이 글자 단위로 여러 줄 쪼개지던 문제.
                  // 이름이 먼저 자기 폭을 갖고, 아이디는 남는 자리만 쓴다(basis-0 flex-1) — 짧은 이름이 긴 아이디 때문에 잘리지 않게. 전체 값은 title 로 본다.
                  className="flex min-w-0 items-center gap-2 cursor-pointer p-1 rounded hover:bg-accent"
                  data-testid={`assignee-option-${m.userId}`}
                  data-agent={m.kind === 'AGENT' ? 'true' : undefined}
                  title={`${m.name} ${usernameHandle(m.username)}`}
                >
                  <input
                    type="checkbox"
                    className="shrink-0"
                    checked={selected.includes(m.userId)}
                    // 비활성 구성원은 해제만 — 다시 고르면 서버가 거부한다(WP-487).
                    disabled={isInactiveUser(m) && !selected.includes(m.userId)}
                    onChange={() => toggle(m.userId)}
                    aria-label={m.name}
                  />
                  {/* 위쪽 담당자 칸과 같은 표기(WP-1100) — 정지된 구성원은 회색 아바타 + 「비활성」 배지.
                      이름·AgentBadge·「비활성」 배지가 글자로 함께 있어 아바타는 장식으로 두고 AI 표식도 뺀다(WP-1160 — AI·비활성을 두 번 표시·낭독). */}
                  <CandidateAvatar user={toSummary(m)} />
                  <span className="min-w-0 truncate text-sm">{m.name}</span>
                  <span className="min-w-0 flex-1 basis-0 truncate text-xs text-muted-foreground">{usernameHandle(m.username)}</span>
                  {/* 구역 안에서는 머리말이 AI 임을 말하므로 배지·그룹 꼬리표는 검색 중(머리말이 없을 때)만 붙인다(WP-2918). */}
                  {searching && m.kind === 'AGENT' && <AgentBadge size="xs" />}
                  {searching && m.agentGroup && (
                    <AgentGroupTag data-testid={`assignee-group-${m.userId}`} name={m.agentGroup.name} />
                  )}
                  {isInactiveUser(m) && (
                    <StatusBadge type="inactive" className="shrink-0" data-testid={`assignee-option-${m.userId}-inactive`}>
                      비활성
                    </StatusBadge>
                  )}
                </label>
              ))}
            </div>
          ))}
          {filtered.length === 0 && (
            <p className="text-xs text-muted-foreground py-2 text-center">결과 없음</p>
          )}
        </div>
        {issueId != null && !closed && (
          <AssignStartHint
            issueId={issueId}
            projectId={projectId}
            selected={selected}
            hasAdded={addedIds.length > 0}
            addedAgents={addedAgents}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
