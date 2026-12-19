// AI 위임 작업 모바일 목록(WP-377) — 프로젝트 이슈 목록 모바일 행(IssueRowMobileCell)과 같은 구조:
// 1줄 상태 아이콘 + 제목(2줄) / 2줄 메타(키 · AI 진행 · 에이전트 유형 · 진행률 · 마지막 보고 … 담당자) / 3줄 최근 보고(한 줄).
// 메타 줄은 잘리지도 말줄임되지도 않는다 — 진행률은 막대 없이 글자만 두고, 그래도 폭이 모자라면(긴 상태+진행률+시각)
// 뒤쪽 항목이 다음 줄로 넘어간다(에이전트 유형·마지막 보고는 항상 전체 글자).
// 프로젝트 구간(WP-426): 서버가 프로젝트 단위로 이어 준 행을 프로젝트 머리(배지·이름·키 · 건수) 아래에 묶어 그린다.
// 에픽 묶음(WP-375): 서버가 묶음 단위로 정렬해 준 행을 머리(아이콘·키·제목·└ n/m) 아래에 이어 그린다. 하위 행은 기존 행 그대로.
import { Fragment, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

import {
  AgentLastReport,
  AgentNextRun,
  AgentProgress,
  AgentStateBadge,
  AgentToolChip,
} from '@/components/ai/agentWork/AgentWorkBits'
import { relTime } from '@/components/ai/relTime'
import { AgentWorkRowMenu } from '@/components/issue/agentWork/AgentWorkRowMenu'
import { ProjectRunHead } from '@/components/issue/ProjectRunHead'
import { RecurrenceMarker } from '@/components/issue/recurrence/RecurrenceMarker'
import { IssueStatusIcon } from '@/components/issues/IssueStatusIcon'
import { ParentChip } from '@/components/issues/ParentChip'
import { displayState, lastReportKind, primaryWork, reportLine, stateLinkPath } from '@/lib/agentWork'
import { splitByProject } from '@/lib/projectRuns'
import { cn } from '@/lib/utils'
import type { IssueResponse } from '@/types/issue'

import { type AiTaskEntry, familyLastReport, familyReportAt, familyStale, groupAiTasks } from './aiTaskGroups'
import { AiTaskAssignee } from './AiTasksTable'
import { EpicHeadTitle, NoEpicHeadTitle } from './EpicHeadTitle'

/**
 * 기존 모바일 행 그대로(묶음 안에서도 같은 모양).
 * showParent — 가족 하위(depth 2) 중 실제 부모가 가족 머리가 아닌 손자 행에만 켠다(WP-1800 리뷰 후속). 들여쓰기만으로는 머리의
 * 직접 하위처럼 읽혀, 데스크톱 표처럼 실제 부모 칩을 제목 아래에 보인다.
 */
function MobileRow({ it, depth = 1, showParent = false }: { it: IssueResponse; depth?: 1 | 2; showParent?: boolean }) {
  const w = primaryWork(it.agentWork)
  const state = displayState(it)
  // 최근 보고 줄·마지막 보고 — 조치 필요(WP-2362)는 멈춘 까닭·시각이(AI 작업이 있어도), 사람 차례만 있는 행(WP-2265)은 workflowTurn 이 채운다.
  const { note, lastAt: ownAt } = reportLine(it)
  // 가족 머리 행은 하위까지 본 가장 최근 시각 기준 — 서버 정렬과 표시를 맞춘다(WP-2362 리뷰 후속).
  const lastAt = familyReportAt(it, ownAt)
  // 마지막 보고 칸에 보일 작업(가족 기준)과 담당 AI 오프라인 여부(WP-3006).
  const lastWork = w ? familyLastReport(it, w) : null
  const offline = !!lastWork && lastReportKind(lastWork) === 'offline'
  const tid = `ai-row-${it.id}`
  return (
    <li className={cn('border-b px-1 py-2.5', depth === 2 && 'pl-10')} data-testid={tid}>
      <div className="flex min-w-0 items-start gap-2">
        <span className="mt-0.5 shrink-0"><IssueStatusIcon status={it.status} name={it.statusName} color={it.statusColor} /></span>
        <div className="min-w-0 flex-1">
          <Link
            to={`/projects/${it.projectKey}/issues/${it.number}`}
            className="line-clamp-2 break-words text-sm font-medium leading-snug"
          >
            {it.title}
          </Link>
          {showParent && it.parent && (
            <div className="mt-1 flex min-w-0" data-testid={`${tid}-parent`}>
              <ParentChip projectKey={it.projectKey} parent={it.parent} issueNumber={it.number} showKey />
            </div>
          )}
          <div className="mt-1 flex min-w-0 items-center gap-2">
            {/* 메타 줄 — 항목은 줄지 않고(shrink-0) 넘치면 줄바꿈(flex-wrap). overflow-hidden 으로 자르지 않는다. */}
            <div
              className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 whitespace-nowrap text-xs text-muted-foreground"
              data-testid={`${tid}-meta`}
            >
              <span className="shrink-0 font-mono">{it.projectKey}-{it.number}</span>
              {state && (
                <AgentStateBadge
                  state={state}
                  // 무소식(WP-2689)은 배지에 안 넘김 — 마지막 보고(AgentLastReport)가 그린다.
                  to={stateLinkPath(it, state)}
                  data-testid={`${tid}-state`}
                />
              )}
              {w && <AgentNextRun w={w} className="shrink-0" data-testid={`${tid}-next-run`} />}
              {/* 반복 작업(WP-989) — 예정 라벨 옆에 「↻ 매주 월·수 08:30」. */}
              {it.recurrence && <RecurrenceMarker recurrence={it.recurrence} className="shrink-0" data-testid={`${tid}-recurrence`} />}
              {w && <AgentToolChip tool={w.tool} data-testid={`${tid}-tool`} />}
              {w && <AgentProgress w={w} variant="text" hideEmpty className="shrink-0" data-testid={`${tid}-progress`} />}
              {/* 가족 머리는 하위까지 본 최근 보고 기준(WP-1800). */}
              {/* 담당 AI 오프라인(WP-3006)은 멈춘 실행의 시각(lastAt)보다 먼저 — 데스크톱 표와 같은 규칙. */}
              {lastWork && (offline || !it.workflowSuspended) && <AgentLastReport w={lastWork} className="shrink-0" endedLabel data-testid={`${tid}-last`} />}
              {lastAt && !offline && (
                <span className="shrink-0 text-xs text-muted-foreground" title={`마지막 보고 ${relTime(lastAt)}`} data-testid={`${tid}-last`}>
                  {relTime(lastAt)}
                </span>
              )}
            </div>
            <AiTaskAssignee issue={it} work={w} />
            {/* 행 ⋯ 메뉴(WP-2834) — 담당자 뒤 줄 끝. 줄어들지 않는다. */}
            <AgentWorkRowMenu issue={it} testId={tid} />
          </div>
          {note && (
            <p className="mt-1 truncate text-xs text-muted-foreground" title={note} data-testid={`${tid}-note`}>
              {note}
            </p>
          )}
        </div>
      </div>
    </li>
  )
}

/** 묶음 머리 — 이슈 목록 모바일 그룹 머리(bg-muted/40)와 같은 모양의 한 줄에 제목 조각(에픽 아이콘·키·제목·하위 진행, 「에픽 없음」 대시·건수 — WP-1211).
 *  에픽 자신의 AI 작업이 있을 때만 머리 아래 메타 한 줄에 AI 진행·최근 보고. */
function MobileGroupHead({ tid, head, children }: { tid: string; head: IssueResponse | null; children: ReactNode }) {
  const w = head ? primaryWork(head.agentWork) : null
  const state = head ? displayState(head) : null
  // 최근 보고 글·마지막 보고 시각 — 조치 필요(WP-2362)·사람 차례만 있는 머리(WP-2265)는 멈춤·workflowTurn 이 채운다.
  const { note, lastAt } = head ? reportLine(head) : { note: undefined, lastAt: undefined }
  return (
    <li className="border-b bg-muted/40 px-1 py-2" data-testid={tid}>
      <div className="flex min-h-7 min-w-0 items-center gap-1.5">
        {children}
        {/* 에픽 자신의 AI 작업이 있는 머리(head 있음)만 ⋯ 메뉴(WP-2834) — 상태·무소식·마지막 보고를 보이는 만큼 끊긴 기록도 여기서 정리한다. 「에픽 없음」 묶음(head 없음)은 제외. */}
        {head && <AgentWorkRowMenu issue={head} testId={`ai-row-${head.id}`} />}
      </div>
      {head && state && (
        <div className="mt-1 flex min-w-0 items-center gap-1.5 pl-[22px] text-xs text-muted-foreground" data-testid={`${tid}-meta`}>
          {/* 묶음 머리에는 AgentLastReport 칸이 없어 무소식 경고가 여기뿐이다(WP-2689) — 표·행과 같은 가족 기준(familyLastReport)으로 넘긴다. */}
          <AgentStateBadge state={state} stale={familyStale(head, w)} to={stateLinkPath(head, state)} />
          {w && <AgentNextRun w={w} className="shrink-0" data-testid={`${tid}-next-run`} />}
          {note && <span className="min-w-0 truncate" title={note}>{note}</span>}
          {lastAt && <span className="shrink-0" title={`마지막 보고 ${relTime(lastAt)}`}>{relTime(lastAt)}</span>}
        </div>
      )}
    </li>
  )
}

/** 묶음 항목의 머리 — 에픽 묶음은 에픽 제목, 「에픽 없음」 묶음은 건수. */
function mobileGroupHead(e: Exclude<AiTaskEntry, { kind: 'row' }>) {
  if (e.kind === 'noEpic') {
    const tid = `ai-no-epic-${e.projectKey}`
    return <MobileGroupHead tid={tid} head={null}><NoEpicHeadTitle size={e.size} tid={tid} /></MobileGroupHead>
  }
  const tid = `ai-epic-${e.epic.number}`
  return <MobileGroupHead tid={tid} head={e.head}><EpicHeadTitle epic={e.epic} tid={tid} /></MobileGroupHead>
}

export function AiTasksMobileList({ items }: { items: IssueResponse[] }) {
  return (
    <ul className="text-sm">
      {splitByProject(items).map((run, i) => {
        const tid = `ai-project-${run.key}-head`
        return (
          <Fragment key={`${run.key}-${run.items[0].id}`}>
            <li className={cn('border-b px-1 pb-2', i === 0 ? 'pt-1' : 'pt-6')} data-testid={tid}>
              <ProjectRunHead run={run} tid={tid} />
            </li>
            {groupAiTasks(run.items).map((e) =>
              e.kind === 'row' ? (
                <MobileRow key={e.issue.id} it={e.issue} />
              ) : (
                <Fragment key={e.key}>
                  {mobileGroupHead(e)}
                  {/* 진행 중인 하위(WP-1800)는 머리 카드 바로 뒤에 들여써 잇는다. */}
                  {e.children.map((c) => (
                    <Fragment key={c.id}>
                      <MobileRow it={c} />
                      {/* 부모가 머리(c)면 바로 위라 칩을 숨기고, 손자는 실제 부모 칩을 남긴다(데스크톱 표와 같은 규칙). */}
                      {e.subRows[c.id]?.map((s) => (
                        <MobileRow key={s.id} it={s} depth={2} showParent={s.parent?.number !== c.number} />
                      ))}
                    </Fragment>
                  ))}
                </Fragment>
              ),
            )}
          </Fragment>
        )
      })}
    </ul>
  )
}
