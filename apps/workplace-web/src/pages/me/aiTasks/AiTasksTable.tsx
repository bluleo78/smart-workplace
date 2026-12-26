// AI 위임 작업 데스크톱 표(WP-377) — 공유 IssueListTable 대신 이 화면 전용(내 작업 화면 무영향).
// 이 화면은 분류 화면: 이슈 상태·우선순위는 프로젝트 이슈 목록처럼 앞쪽 아이콘으로 낮추고, AI 진행 정보를 본문으로 둔다.
// 행 순서는 서버가 준 급한 순 그대로(클라이언트 재정렬 금지 — 무한 스크롤 페이지 경계와 어긋나지 않게).
// 프로젝트별 구간(WP-426): 서버가 프로젝트 단위로 이어 준 행을 머리 줄(배지·이름·키 · 건수) 아래에 묶어 그린다.
// 에픽 묶음은 서버가 묶음 단위로 정렬해 연속으로 준다(WP-375) — 화면은 묶음 머리 + 들여쓴 하위 행으로 그린다.
// 행이 많으면 창 렌더링(WP-3574) — 머리 줄까지 한 줄로 편 항목(aiTaskTableEntries) 중 화면 근처만 그리고 나머지는 높이만 차지하는 빈 줄로 둔다.
import { memo, type ReactNode, type Ref, useDeferredValue, useEffect, useImperativeHandle, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

import {
  AgentLastReport,
  AgentOverdueMark,
  AgentProgress,
  AgentStateBadge,
  AgentToolChip,
} from '@/components/ai/agentWork/AgentWorkBits'
import { relTime } from '@/components/ai/relTime'
import { AgentWorkRowMenu } from '@/components/issue/agentWork/AgentWorkRowMenu'
import { ProjectRunHead } from '@/components/issue/ProjectRunHead'
import { RecurrenceMarker } from '@/components/issue/recurrence/RecurrenceMarker'
import { ChildProgress } from '@/components/issues/ChildProgress'
import { IssuePriorityBars } from '@/components/issues/IssuePriorityBars'
import { IssueStatusIcon } from '@/components/issues/IssueStatusIcon'
import { ParentChip } from '@/components/issues/ParentChip'
import { IssueTypeBadge } from '@/components/issueTypes/IssueTypeBadge'
import { AssigneeAvatar } from '@/components/users/UserAvatar'
import { useMeasuredRowWindow } from '@/hooks/useMeasuredRowWindow'
import { useResetOnChange } from '@/hooks/useResetOnChange'
import { agentToolLabel, displayState, humanTurnOnly, isNextRunOverdue, lastReportKind, nextRunTooltip, primaryWork, progressView, reportLine, stateLinkPath } from '@/lib/agentWork'
import { formatIssueKey } from '@/lib/issueKey'
import { LIST_HEAD_CELL_CLASS } from '@/lib/listStyles'
import { ROW_WINDOW_THRESHOLD } from '@/lib/rowWindow'
import { isInactiveUser, withInactiveSuffix } from '@/lib/userStatus'
import { cn } from '@/lib/utils'
import { clipSegments, entryPosition } from '@/pages/projects/components/issueListWindow'
import type { AgentWorkView, IssueResponse } from '@/types/issue'

import { type AiTaskEntry, familyLastReport, familyReportAt } from './aiTaskGroups'
import { KEY_COL_MIN_REM, keyColumnRem } from './aiTaskKeyColumn'
import { type AiTableEntry, buildAiTableEntries, entryOriginKey } from './aiTaskTableEntries'
import { EpicHeadTitle, NoEpicHeadTitle } from './EpicHeadTitle'

/** 행 점진 마운트(WP-2804) — 처음에 붙이는 행 수와, 이어서 한 걸음마다 더 붙이는 행 수·걸음 사이 간격.
 *  간격 0 이면 두 걸음이 한 작업으로 이어 붙어(실측 103ms) 나눈 효과가 사라지므로 한 프레임(16ms)을 두어 그리기·입력에 양보한다. */
const INITIAL_ROWS = 40
const ROWS_STEP = 40
const ROWS_STEP_DELAY_MS = 16

/** 창 렌더링이 아직 재지 않은 줄의 어림 높이(px, 1440 폭 실측) — 첫 프로젝트 머리 · 그다음 프로젝트 머리(위 여백이 큼) · 묶음 머리 · 행. */
const FIRST_PROJECT_HEAD_H = 41
const PROJECT_HEAD_H = 53
const GROUP_HEAD_H = 37
const ROW_H = 39

/** 초점 줄의 앞뒤로 함께 그릴 줄 수 — 행 사이에 링크 없는 머리 줄이 둘(프로젝트·「에픽 없음」) 끼어도 Tab·Shift+Tab 이 바로 옆 행으로 간다. */
const PIN_NEIGHBORS = 3

/** 항목의 어림 높이. */
function estimateHeight(entry: AiTableEntry) {
  if (entry.kind === 'project') return entry.first ? FIRST_PROJECT_HEAD_H : PROJECT_HEAD_H
  return entry.kind === 'head' ? GROUP_HEAD_H : ROW_H
}

/** 줄의 위치 속성 — data-index 는 늘(창이 꺼진 동안에도 높이를 재고 초점을 기억한다), aria-rowindex 는 그리지 않은 줄이 있는 창 렌더링 중에만(머리 행이 1번). */
function rowPosition(index: number, windowed: boolean) {
  return { 'data-index': index, ...entryPosition(windowed ? index : undefined) }
}

const DASH = <span className="text-muted-foreground">—</span>

/** 최근 보고 칸의 반복 표식 줄어듦 규칙(WP-2997) — 최소 2.25rem 은 지키며 보고 글(shrink 1)보다 먼저(shrink 2) 줄어든다.
 *  60% 상한은 보고 글이 있을 때만 건다(MARKER_WITH_NOTE_CLASS) — 보고 글이 없으면 반복 표식이 칸 폭을 다 쓰게.
 *  행마다 cn 을 부르지 않게 경우별 문자열을 미리 둔다. */
const MARKER_CLASS = 'min-w-9 shrink-[2]'
const MARKER_WITH_NOTE_CLASS = `${MARKER_CLASS} max-w-[60%]`

/** 반복 표식을 가장 좁은 3단계(표 폭 49.75rem 미만, 안쪽 약 52px)에서 숨기는 클래스 — 그 폭에는 표식 하나만 들어간다.
 *  예정 지남 경고나 보고 글이 함께 있으면 그쪽을 남기고 숨긴다. 둘 다 없으면 반복 표식이 유일한 내용이라 숨기지 않는다.
 *  숨은 반복 일정은 이슈 상세에서 본다. */
const RECURRENCE_HIDE_NARROW_CLASS = 'hidden @min-[49.75rem]/ai:inline-flex'


/*
 * 좁은 폭 접기(WP-917) — 표 래퍼(@container/ai) 폭으로 판정한다(사이드바 펼침·접힘에 따라 같은 화면 폭에서도 표 폭이 달라서).
 * 제목 외 고정 칸 합은 45.25rem(WP-2834: 마지막 보고 칸을 「무소식 아이콘 + 23시간 전 + ⋯」 한 줄 몫 6.5rem 으로 넓힌 2rem 은 담당자 3rem·최근 보고 1rem 감소로 상쇄 — 임계값 불변.
 * WP-3544: 「AI 오프라인 + ⋯」(113~114px)가 잘리지 않게 마지막 보고 칸을 7.25rem 으로 넓힌 0.75rem 은 최근 보고가 낸다 — 합·임계값 불변) — 제목 칸 15rem 을 지키려면 60.25rem 미만에서 에이전트 유형(7rem)을 먼저 숨기고,
 * 53.25rem 미만에서 진행률(5rem)을 숨겨 AI 진행 배지에 합친다. th·td(에픽 머리 줄의 빈 칸 포함)가 같은 클래스를 써야 칸이 밀리지 않는다.
 * 최근 보고를 넓히는 기준(9.25rem → 14.25rem)도 화면 폭이 아니라 표 폭 65.25rem(= 60.25 + 5)이다 — 앱 레일을 펼친 1440 화면에서도 제목 15rem 이 남게.
 * 3단계 — 진행률을 합친 단계의 고정 칸은 34.75rem(AI 진행이 합친 배지 몫 7.25rem 으로 넓어짐)이라 49.75rem(= 34.75 + 15) 미만에서는
 * 최근 보고를 9.25rem → 4.5rem 으로 줄인다(한 줄 말줄임 + title 툴팁). 4.5rem 은 표식 하나만 들어가는 폭이라 더 줄이지 않아,
 * 그때 고정 칸은 30rem(WP-3544 의 0.75rem 은 제목이 낸다) — 1024 기본 배치(표 712px = 44.5rem)에서 제목 14.5rem.
 * 위 합은 ID 열 4.5rem 기준이다 — 긴 키가 늘린 몫(16자 키에서 3.44rem, WP-3679)은 제목 칸이 내고, 3단계에서는 표 최소 폭에 더해 제목 최소 몫 11rem 을 지킨다.
 */
const TOOL_COL_CLASS = 'hidden @min-[60.25rem]/ai:table-cell'
const PROGRESS_COL_CLASS = 'hidden @min-[53.25rem]/ai:table-cell'

/** 담당자 칸 — 아바타만(AI 구성원은 아바타의 에이전트 표식으로 구분).
 *  대표 작업 작업자 → 없으면 첫 AI 담당자 → 그 외 첫 담당자. 진행 중 작업이 2건 이상이면 +N. */
export function AiTaskAssignee({ issue, work, testId }: { issue: IssueResponse; work: AgentWorkView | null; testId?: string }) {
  // 작업자 요약에도 서버가 active 를 싣는다(WP-1160) — 담당에서 빠진 작업자도 정지 여부를 안다.
  // 사람 차례만 있는 행(WP-2265)은 노드 담당(사람)이 담당자 — 여럿이면 +N.
  // 조치 필요 행(WP-2362)은 AI 작업 기록이 없으면 멈춘 방문의 담당이 담당자다 — 이슈 담당과 노드 담당이 달라도 「—」가 되지 않게.
  const stuckUsers = work ? [] : (issue.workflowSuspended?.assignees ?? [])
  const turn = stuckUsers.length ? null : humanTurnOnly(issue)
  // 노드 담당이 비면 이슈의 AI 담당으로 떨어지지 않고 빈 칸(「—」)으로 둔다 — 사람 차례의 담당자는 노드 담당뿐이다.
  const u = stuckUsers.length
    ? stuckUsers[0]
    : turn
      ? turn.assignees[0]
      : (work?.worker ?? issue.assignees.find((a) => a.kind === 'AGENT') ?? issue.assignees[0])
  if (!u) return DASH
  const more = stuckUsers.length ? stuckUsers.length - 1 : turn ? turn.assignees.length - 1 : (issue.agentWork?.length ?? 0) - 1
  // 좁은 폭에서 에이전트 유형 칸이 숨어도 도구를 알 수 있게 툴팁에 「이름 · 도구」(WP-917). 도구를 모르면 이름만.
  const tool = work?.tool ? agentToolLabel(work.tool) : null
  // 정지된 담당자는 담당자 칸·작업 목록처럼 회색 아바타 + 「(비활성)」(WP-1100).
  const name = withInactiveSuffix(u.kind === 'AGENT' ? `${u.name} (에이전트)` : u.name, isInactiveUser(u))
  const title = tool ? `${name} · ${tool}` : name
  return (
    <span className="inline-flex shrink-0 items-center gap-1" title={title} data-testid={testId}>
      <AssigneeAvatar user={u} size="xs" title={tool ? title : undefined} />
      {more > 0 && <span className="text-xs text-muted-foreground">+{more}</span>}
    </span>
  )
}

/** AI 진행 6칸(AI 진행·최근 보고·진행률·담당자·에이전트 유형·마지막 보고) — 일반 행과 에픽 머리 줄이 함께 쓴다.
 *  it 가 없으면(에픽 자신의 AI 작업이 없는 묶음) 빈 칸 6개. */
function AiCells({ it, tid }: { it: IssueResponse | null; tid: string }) {
  if (!it)
    return (
      <>
        <td /><td /><td className={PROGRESS_COL_CLASS} /><td /><td className={TOOL_COL_CLASS} /><td />
      </>
    )
  const w = primaryWork(it.agentWork)
  const state = displayState(it)
  const to = stateLinkPath(it, state)
  // 최근 보고·마지막 보고 — 조치 필요 행(WP-2362)은 멈춘 까닭·시각, 사람 차례만 있는 행(WP-2265)은 workflowTurn(진행률·에이전트 유형은 비움).
  // 살아 있는 AI 작업이 있어도 조치 필요가 우선이며 진행률·에이전트 유형 칸은 그 작업 그대로다.
  const { note, lastAt: ownAt } = reportLine(it)
  // 가족 머리 행은 하위까지 본 가장 최근 시각 기준 — 서버 정렬(가족 최근 시각)과 표시를 맞춘다.
  const lastAt = familyReportAt(it, ownAt)
  // 마지막 보고 칸에 보일 작업(가족 기준) — 보일 것이 없으면(작업 예정이 미시작 아님) 「—」(WP-3006).
  const lastWork = w ? familyLastReport(it, w) : null
  // 마지막 보고 칸의 갈래 — 한 번만 판정해 아래 삼항이 같은 값을 다시 계산하지 않게 한다.
  const lastKind = lastWork ? lastReportKind(lastWork) : 'none'
  const markerCls = note ? MARKER_WITH_NOTE_CLASS : MARKER_CLASS
  // 다음 회차 대기 예정 시각은 배지 툴팁(WP-3422) — 배지가 조치 필요·답변 필요면 붙이지 않는다.
  const hint = state === 'SCHEDULED' && w ? nextRunTooltip(w) : undefined
  // 예정 지남 경고는 배지가 아니라 대표 작업 기록을 따른다(조치 필요 행에도 남는다).
  const overdue = !!w && isNextRunOverdue(w)
  return (
    <>
      <td>
        {/* 무소식(WP-2689)은 배지에 안 넘김 — 마지막 보고 칸(AgentLastReport)이 그린다.
            배지 두 벌 — 진행률 칸이 보이는 폭은 상태만, 진행률 칸이 숨는 좁은 폭은 「작업 중 64%」처럼 진행률을 합친 배지(WP-917).
            조치 필요는 AI 작업 진행률과 무관한 멈춤이라 진행률을 붙이지 않는다(WP-2362). */}
        {state ? (
          <>
            <span className="hidden @min-[53.25rem]/ai:inline-flex">
              <AgentStateBadge state={state} to={to} hint={hint} data-testid={`${tid}-state`} />
            </span>
            <span className="inline-flex @min-[53.25rem]/ai:hidden">
              <AgentStateBadge
                state={state}
                to={to}
                hint={hint}
                suffix={w && state !== 'ACTION_REQUIRED' ? progressView(w)?.text : undefined}
                data-testid={`${tid}-state-compact`}
              />
            </span>
          </>
        ) : DASH}
      </td>
      {/* 자르기는 칸(td)이 아니라 안쪽 줄에서 한다(overflow-hidden) — 칸 패딩(pr-4)이 잘린 글과 옆 칸 사이 간격으로 남는다.
          반복 표식은 줄어들 수 있어(글이 말줄임, 전체는 title 툴팁) 칸이 넉넉하면 말줄임으로 끝난다. 예정 지남 경고 아이콘은 줄지 않는다.
          가장 좁은 3단계(4.5rem)에서 반복 표식을 숨기는 규칙은 RECURRENCE_HIDE_NARROW_CLASS, 보고 글은 최소 폭을 풀어 남는 폭에서만 보인다(전체는 title). */}
      {/* pl-1 — 왼쪽 「AI 진행」 칸의 긴 배지(「다음 회차 대기」)가 칸 폭(92px)을 거의 다 채워, 이 칸 글과 간격이 2px 로 붙지 않게 4px 을 띄운다(머리 th 도 같은 값). */}
      <td className="pl-1 pr-4">
        {/* 예정 지남 경고 → 반복 표식 → 보고 글 순의 한 줄. 폭이 모자라면 반복 표식(shrink 2)이 보고(shrink 1)보다 먼저 줄며 보고 글은 2단계 이상에서 최소 3rem 을 지킨다. */}
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
          {overdue && <AgentOverdueMark data-testid={`${tid}-overdue`} />}
          {/* 반복 작업(WP-989) — 「↻ 매주 월·수 08:30」. */}
          {it.recurrence && (
            <RecurrenceMarker
              recurrence={it.recurrence}
              className={overdue || note ? `${markerCls} ${RECURRENCE_HIDE_NARROW_CLASS}` : markerCls}
              data-testid={`${tid}-recurrence`}
            />
          )}
          {/* 보고 글이 없을 때 「—」는 반복 표식이 없을 때만 — 표식 옆의 「—」는 자리만 먹어 표식을 줄였다(WP-2997 리뷰 후속). 경고 아이콘 옆에는 그린다(WP-3422). */}
          {(note || !it.recurrence) && (
            <p className="truncate @min-[49.75rem]/ai:min-w-12 font-normal text-muted-foreground" title={note ?? undefined} data-testid={`${tid}-note`}>
              {note ?? '—'}
            </p>
          )}
        </div>
      </td>
      <td className={PROGRESS_COL_CLASS}>{w ? <AgentProgress w={w} data-testid={`${tid}-progress`} /> : DASH}</td>
      <td className="pr-2"><AiTaskAssignee issue={it} work={w} testId={`${tid}-assignee`} /></td>
      <td className={TOOL_COL_CLASS}>{w?.tool ? <AgentToolChip tool={w.tool} className="max-w-full" data-testid={`${tid}-tool`} /> : DASH}</td>
      {/* 가족 머리 행은 하위까지 본 가장 최근 보고 시각·정체 여부로 보인다(WP-1800).
          행 ⋯ 메뉴(WP-2834)는 칸을 더하지 않고(헤더 수·e2e 열 수 유지) 이 마지막 칸 오른쪽 끝에 한 줄 flex 로 놓는다 — 줄어들지 않고 보고 시각만 줄어든다. */}
      <td>
        <div className="flex min-w-0 items-center justify-between gap-1.5">
          {/* 시각 글이 칸보다 길어도(예: 긴 라벨) 말줄임으로 자르고, ⋯ 메뉴 밑으로 밀려들지 않게 한다(WP-2997). 전체 글은 각 요소 title.
              감싸개는 flex + min-w-0 — 무소식 갈래(⚠ + 시각)는 inline-flex 라 블록 truncate 로는 말줄임이 그려지지 않아, 각 요소가 제 안에서 자른다(AgentLastReport 는 스스로 자른다). */}
          <div className="flex min-w-0" data-testid={`${tid}-last-wrap`}>
            {/* 담당 AI 오프라인(WP-3006)은 멈춘 실행·사람 차례의 시각(lastAt)보다 먼저 — 시각만 보이면 연결이 끊긴 AI 가 가려진다. */}
            {lastWork && lastKind === 'offline' ? (
              <AgentLastReport w={lastWork} data-testid={`${tid}-last`} />
            ) : lastAt ? (
              <span className="truncate text-xs text-muted-foreground" title={`마지막 보고 ${relTime(lastAt)}`} data-testid={`${tid}-last`}>
                {relTime(lastAt)}
              </span>
            ) : lastWork && lastKind !== 'none' ? <AgentLastReport w={lastWork} data-testid={`${tid}-last`} /> : DASH}
          </div>
          <AgentWorkRowMenu issue={it} testId={tid} />
        </div>
      </td>
    </>
  )
}

/** 일반 행 — inGroup 이면 제목 칸만 들여쓴다. 에픽 묶음 하위는 부모 칩을 숨기고(이슈 목록 groupBy epic 의 hideEpic 과 같은 규칙),
 *  「에픽 없음」 묶음 하위(showParent — 다른 프로젝트 에픽·비에픽 부모, WP-1211)는 머리가 부모를 말하지 않으니 칩을 남긴다.
 *  memo — props 가 원시값·같은 행 객체 참조라 얕은 비교로 충분해, 쪽이 붙거나 필터를 되돌려도 안 바뀐 행은 건너뛴다(WP-2804). */
const AiTaskRow = memo(function AiTaskRow({ it, inGroup, showParent, depth, index, windowed }: { it: IssueResponse; inGroup: boolean; showParent: boolean; depth: 1 | 2; index: number; windowed: boolean }) {
  const tid = `ai-row-${it.id}`
  return (
    // 상세를 닫고 돌아왔을 때 열었던 행을 다시 찾는 표식(WP-3344) — 이슈 키와 제목 링크.
    <tr className="row-divider hover:bg-accent" data-testid={tid} data-menu-origin={formatIssueKey(it.projectKey, it.number)} {...rowPosition(index, windowed)}>
      <td className="py-2.5"><IssueStatusIcon status={it.status} name={it.statusName} color={it.statusColor} /></td>
      <td><IssuePriorityBars priority={it.priority} /></td>
      {/* 이슈 목록(IssueListTable)과 같은 작은 고정폭 글자 한 줄 — 열 폭은 가장 긴 키에 맞춘다(WP-3679). */}
      <td className="whitespace-nowrap font-mono text-xs text-muted-foreground">{formatIssueKey(it.projectKey, it.number)}</td>
      {/* overflow-hidden 은 패딩 없는 안쪽 줄에 둔다 — 표 min-w 가 제목 최소 몫을 지키지만, 부모 칩·하위 진행 표시처럼 더 붙는 행이 옆 칸을 덮지 않게 안전망으로 자른다.
          간격(pr-4)·들여쓰기는 바깥 감싸개에 둔다 — 자르는 상자와 같은 곳에 두면 넘친 칩이 패딩 자리까지 채워 옆 칸과 붙는다. */}
      <td>
        <div className={cn('pr-4', inGroup && (depth === 2 ? 'pl-10' : 'pl-5'))}>
          <div className="flex min-w-0 items-center gap-2 overflow-hidden">
            {it.type && (
              <span className="shrink-0"><IssueTypeBadge type={it.type} size="sm" iconOnly /></span>
            )}
            {/* 부모 칩이 붙는 행은 제목을 줄이지 않고 칩 몫으로 9rem 을 남긴다(키 뒤에 부모 제목 앞 글자가 보이게).
                들여쓴 「에픽 없음」 묶음 행(WP-1211)은 제목 최소 폭을 들여쓰기(1.25rem)만큼 줄여, 좁은 표에서도 칩 몫이 들여쓰기 전과 같게 남는다. */}
            <Link
              data-row-title
              to={`/projects/${it.projectKey}/issues/${it.number}`}
              className={cn(
                'truncate font-medium hover:underline',
                it.parent && showParent && inGroup ? 'min-w-[4.75rem]' : 'min-w-[6rem]',
                it.parent && showParent && 'shrink-0 max-w-[calc(100%-9rem)]',
              )}
              title={it.title}
            >
              {it.title}
            </Link>
            <ChildProgress done={it.childDoneCount} total={it.childCount} testId={`${tid}-child-progress`} />
            {it.parent && showParent && (
              <span className="ml-auto flex min-w-0 justify-end overflow-hidden">
                <ParentChip projectKey={it.projectKey} parent={it.parent} issueNumber={it.number} showKey />
              </span>
            )}
          </div>
        </div>
      </td>
      <AiCells it={it} tid={tid} />
    </tr>
  )
})

/** 묶음 머리 줄 — 앞 4칸(상태·우선순위·ID·제목)을 합쳐 제목 조각(에픽 「Layers · 키 · 제목 · └ n/m」, 「에픽 없음」 「대시 · 에픽 없음 · n건」 — WP-1211),
 *  뒤 6칸은 에픽 자신의 AI 작업(없거나 「에픽 없음」이면 비움). */
function GroupHeadRow({ tid, head, originKey, index, windowed, children }: { tid: string; head: IssueResponse | null; originKey?: string; index: number; windowed: boolean; children: ReactNode }) {
  return (
    <tr className="row-divider bg-muted/40" data-testid={tid} data-menu-origin={originKey} {...rowPosition(index, windowed)}>
      <td colSpan={4} className="py-2">
        <div className="flex min-w-0 items-center gap-1.5 pr-4">{children}</div>
      </td>
      <AiCells it={head} tid={head ? `ai-row-${head.id}` : tid} />
    </tr>
  )
}

/** 묶음 항목의 머리 줄 — 에픽 묶음은 에픽 제목, 「에픽 없음」 묶음은 건수. */
function groupHead(e: Exclude<AiTaskEntry, { kind: 'row' }>, key: string, index: number, windowed: boolean) {
  if (e.kind === 'noEpic') {
    const tid = `ai-no-epic-${e.projectKey}`
    return <GroupHeadRow key={key} tid={tid} head={null} index={index} windowed={windowed}><NoEpicHeadTitle size={e.size} tid={tid} /></GroupHeadRow>
  }
  const tid = `ai-epic-${e.epic.number}`
  // 초점 복귀 키는 머리 행이 아니라 에픽 요약에서(WP-3344) — 에픽 행이 목록에 없는 묶음도 머리 링크로 돌아와야 한다.
  return <GroupHeadRow key={key} tid={tid} head={e.head} originKey={formatIssueKey(e.epic.projectKey, e.epic.number)} index={index} windowed={windowed}><EpicHeadTitle epic={e.epic} tid={tid} /></GroupHeadRow>
}

/** done — 완료 보기(WP-396): 마지막 칸이 마지막 보고 대신 종료 시각이라 칸 제목을 「종료」로 바꾼다.
 *  resetKey — 목록을 낳은 조회 조건(칩·범위·facet)의 키. 바뀌면 행을 앞에서부터 다시 나눠 붙인다(WP-2804). */
export function AiTasksTable({
  items,
  done = false,
  resetKey = '',
  onRowsCommitted,
  scrollEl = null,
  hasMore = false,
  pinRowRef,
}: {
  items: IssueResponse[]
  done?: boolean
  resetKey?: string
  /** 화면의 스크롤 영역 — 창 렌더링이 보이는 범위를 여기서 읽는다. */
  scrollEl?: HTMLElement | null
  /** 아직 받지 않은 쪽이 있다 — 창 렌더링 중 전체 줄 수를 모른다고(-1) 알린다. */
  hasMore?: boolean
  /** 이슈 키의 줄을 창 밖이어도 그리게 하는 함수를 건넨다(상세에서 돌아온 초점, WP-3574) — 불러온 줄에 있으면 true. */
  pinRowRef?: Ref<(issueKey: string) => boolean>
  /** 받은 행을 끝까지 붙인 뒤 그 배열을 알린다(WP-3344) — 지연 값·나눠 붙이기의 커밋은 부모를 다시 그리지 않아, 부모의 초점 복귀 판정이 이것으로 깨어난다. */
  onRowsCommitted?: (items: IssueResponse[]) => void
}) {
  // 큰 목록(141행)의 재렌더를 React 가 양보하며 그리게 지연 값으로 받는다 — 입력·클릭 응답이 먼저(INP). 항목 순서는 서버 순서 그대로.
  const shown = useDeferredValue(items)
  // 한 번에 141행을 붙이면 commit 이 길어 INP 가 나빠지므로 서버 순서의 앞부분만 먼저 붙이고 나머지는 걸음마다 잇는다(무한 스크롤과 같은 모양 — 묶음 머리·구간이 어긋나지 않는다).
  // 조회 조건이 바뀐 목록만 처음부터 다시 붙인다 — 백그라운드 재조회로 행이 늘거나 주는 것(작업 완료·새 급한 행·쪽 추가)까지 되돌리면 141행이 40행으로 접혀 스크롤 위치가 눌린다.
  const key = useDeferredValue(resetKey)
  const [limit, setLimit] = useResetOnChange(key, INITIAL_ROWS)
  // 행이 많으면(100 초과) 창 렌더링이 화면 근처만 그리므로 나눠 붙이지 않고 한 번에 넘긴다(WP-3574).
  // 두 「100 초과」의 세는 대상은 다르다 — 나눠 붙이기 생략은 행 수, 창 렌더링(훅)은 머리 줄까지 포함한 항목 수로 판정한다.
  const manyRows = shown.length > ROW_WINDOW_THRESHOLD
  useEffect(() => {
    if (limit >= shown.length) return
    // useProgressiveRows 는 뒤에서부터 한 번만 붙고 리셋 키가 없어 쓰지 않는다 — 앞에서부터 붙이고 실측한 16ms 간격을 쓴다.
    const timer = setTimeout(() => setLimit(manyRows ? shown.length : limit + ROWS_STEP), ROWS_STEP_DELAY_MS)
    return () => clearTimeout(timer)
  }, [limit, setLimit, shown.length, manyRows])
  // 지금 붙일 행 수 — 아래 항목 배열은 limit 이 아니라 이것에 의존해, 전부 넘긴 뒤의 limit 변화로 다시 만들지 않는다.
  const count = manyRows ? shown.length : Math.min(limit, shown.length)
  // ID 열 폭 — 지금 붙인 행이 아니라 불러온 행 전체로 정해, 나눠 붙이기·창 렌더링 중에 열이 흔들리지 않는다(WP-3679).
  const keyRem = useMemo(() => keyColumnRem(shown), [shown])
  const drawnAll = count === shown.length
  // 건수가 같은 재조회도 알려야 해 위 효과와 나눠 배열 참조에 건다(WP-3344) — boolean 이면 옛 목록의 「다 그림」과 구분되지 않는다.
  useEffect(() => {
    if (drawnAll) onRowsCommitted?.(shown)
  }, [drawnAll, shown, onRowsCommitted])
  const { entries, sections } = useMemo(() => buildAiTableEntries(shown.slice(0, count)), [shown, count])
  const keys = useMemo(() => entries.map((e) => e.key), [entries])
  const estimate = useMemo(() => entries.map(estimateHeight), [entries])
  const [tableEl, setTableEl] = useState<HTMLTableElement | null>(null)
  const { segments, offsets, onFocusCapture, onBlurCapture, pinKey } = useMeasuredRowWindow({
    keys, scrollEl, bodyEl: tableEl, estimate, resetKey: key, pinNeighbors: PIN_NEIGHBORS,
  })
  const windowed = segments !== null
  useImperativeHandle(pinRowRef, () => (issueKey: string) => {
    const entry = entries.find((e) => entryOriginKey(e) === issueKey)
    if (entry) pinKey(entry.key)
    return entry !== undefined
  }, [entries, pinKey])
  /** 항목 하나를 줄로 그린다. */
  const renderEntry = (index: number) => {
    const entry = entries[index]
    if (entry.kind === 'row')
      return <AiTaskRow key={entry.key} it={entry.issue} inGroup={entry.inGroup} showParent={entry.showParent} depth={entry.depth} index={index} windowed={windowed} />
    if (entry.kind === 'head') return groupHead(entry.group, entry.key, index, windowed)
    const tid = `ai-project-${entry.run.key}-head`
    return (
      <tr key={entry.key} className="row-divider" data-testid={tid} {...rowPosition(index, windowed)}>
        {/* 접히는 두 칸(진행률·에이전트 유형)은 colSpan 에 넣지 않고 같은 숨김 클래스의 빈 칸으로 둔다 —
            colSpan=10 이면 칸이 숨는 폭에서 table-fixed 가 빈 열 2개를 더 만들어 제목 칸 폭을 나눠 가진다(WP-917). */}
        <td colSpan={8} className={cn('pb-2', entry.first ? 'pt-3' : 'pt-6')}>
          <ProjectRunHead run={entry.run} tid={tid} />
        </td>
        <td className={PROGRESS_COL_CLASS} />
        <td className={TOOL_COL_CLASS} />
      </tr>
    )
  }
  return (
    <div className="@container/ai overflow-x-auto" data-testid="ai-tasks-table">
      {/* table-fixed — 제목·최근 보고 두 칸이 남는 폭을 나눠 갖고 말줄임한다(긴 글이 표를 밀어내지 않게). */}
      {/* min-w — 두 칸을 접고도 표가 좁으면(앱 레일을 펼친 1024 등) 제목이 8rem 아래로 줄어 옆 칸을 덮지 않게 가로 스크롤로 넘긴다(WP-917).
          41rem = 3단계까지 접은 고정 칸 30rem + 가장 깊은 행(가족 하위, depth 2 — WP-1800) 제목 최소 몫 11rem
          (들여쓰기 pl-10 2.5 + 유형 아이콘 1 + gap 0.5 + 링크 min-w 6 + pr-4 1) — 이보다 좁으면 링크가 잘리지 않고 말줄임(…)으로 줄어든다.
          ID 열이 긴 키로 늘어난 만큼은 여기에도 더한다(위 「좁은 폭 접기」 설명, WP-3679). */}
      <table
        ref={setTableEl}
        className="w-full table-fixed text-sm"
        style={{ minWidth: `${41 + keyRem - KEY_COL_MIN_REM}rem` }}
        onFocusCapture={onFocusCapture}
        onBlurCapture={onBlurCapture}
        aria-rowcount={windowed ? (hasMore ? -1 : entries.length + 1) : undefined}
      >
        <thead>
          {/* 열 머리 모양은 공용 LIST_HEAD_CELL_CLASS(작은 회색·보통 굵기) — 다른 이슈 목록과 같게(WP-917). */}
          <tr className="border-b" aria-rowindex={windowed ? 1 : undefined}>
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-7')}><span className="sr-only">상태</span></th>
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-7')}><span className="sr-only">우선순위</span></th>
            <th className={LIST_HEAD_CELL_CLASS} style={{ width: `${keyRem}rem` }}>ID</th>
            <th className={LIST_HEAD_CELL_CLASS}>제목</th>
            {/* 진행률을 배지에 합치는 좁은 폭에서는 「검토 필요 100%」가 다음 칸을 덮지 않게 92px → 7.25rem 으로 넓힌다. */}
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-[7.25rem] @min-[53.25rem]/ai:w-[92px]')}>AI 진행</th>
            {/* 묶음 들여쓰기·부모 칩이 들어오는 제목 칸에 폭을 더 준다 — 최근 보고는 고정 폭(말줄임 + title 툴팁).
                표 49.75rem 미만 4.5rem(3단계) · 기본 9.25rem · 65.25rem 이상은 14.25rem(WP-3544: 0.75rem 을 「마지막 보고」 칸에 넘김). */}
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-[4.5rem] pl-1 @min-[49.75rem]/ai:w-[9.25rem] @min-[65.25rem]/ai:w-[14.25rem]')}>최근 보고</th>
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-20', PROGRESS_COL_CLASS)}>진행률</th>
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-12')}>담당자</th>
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-28', TOOL_COL_CLASS)}>에이전트 유형</th>
            {/* 7.25rem — 「⚠ AI 오프라인」 + 간격 + 32px ⋯ 가 잘리지 않는 폭(WP-3544). */}
            <th className={cn(LIST_HEAD_CELL_CLASS, 'w-[7.25rem]')}>{done ? '종료' : '마지막 보고'}</th>
          </tr>
        </thead>
        {/* 프로젝트마다 tbody 하나(WP-426) — 창 렌더링으로 건너뛴 구간은 같은 높이의 빈 줄로 둔다. */}
        {sections.map((section) => (
          <tbody key={section.key} data-testid={`ai-project-${section.key}`}>
            {clipSegments(segments, section.start, section.end).map((part) =>
              part.kind === 'entry' ? (
                renderEntry(part.index)
              ) : (
                // 빈 줄은 data-index 를 달지 않는다(행 높이로 재면 안 된다). 칸 구성은 프로젝트 머리와 같아야 숨는 폭에서 빈 열이 생기지 않는다.
                // row-divider 는 다른 줄과 같아야 한다 — border-collapse 표는 아래 선 1px 를 이웃 줄과 0.5px 씩 나누므로, 빈 줄에 선이 없으면
                // 그 옆 행이 0.5px 어긋나게 재지고 그만큼은 다시 재도 고쳐지지 않아 전체 높이가 쌓여 틀어진다.
                <tr key={`spacer-${part.from}`} className="row-divider" aria-hidden="true" style={{ height: offsets[part.to] - offsets[part.from] }}>
                  <td colSpan={8} className="p-0" />
                  <td className={cn('p-0', PROGRESS_COL_CLASS)} />
                  <td className={cn('p-0', TOOL_COL_CLASS)} />
                </tr>
              ),
            )}
          </tbody>
        ))}
      </table>
    </div>
  )
}
