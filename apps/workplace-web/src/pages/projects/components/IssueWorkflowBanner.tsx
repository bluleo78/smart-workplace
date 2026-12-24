// 워크플로우 사람 차례 배너(WP-1989) — 내가 담당인 사람 노드(human_task)에서 결과를 골라 다음 단계로 넘긴다.
// 왜: 노드는 사람이 옮기기 전에는 저절로 바뀌지 않는다. 질문이 와 있으면 그 글을 같이 보이고, 방금 쓴 코멘트·채팅 글을 의견으로 실어 보낼 수 있다.
// 보일 조건(WAITING · human_task · 내가 담당)이 아니면 아무것도 그리지 않는다.
// 결과가 answered 뿐인 질문 경로 노드(returnTo 있음)는 그리지 않는다(WP-2093) — 질문이 이슈 챗에 와 있고 챗 답 글이 실행을 움직이므로 결과 단추가 필요 없다.
// 질문 노드에 다른 결과도 있으면 배너는 보이되 answered 단추만 뺀다(답은 챗으로).
import { ChevronDown } from 'lucide-react'
import { memo, useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'

import { MarkdownMessage } from '@/components/ai/MarkdownMessage'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { focusRow } from '@/hooks/useListFocusRescue'
// 초점을 잃었을 때만 옮긴다 — 넘긴 뒤 재조회가 오기 전에 사용자가 다른 곳(코멘트 편집기 등)으로 옮겼으면 그 자리를 뺏지 않는다(WP-2055).
import { focusLostOrDetached as focusIsLost } from '@/hooks/useRestoreFocusOnExit'
import { issueChatPath } from '@/lib/agentWork'
import { extractApiErrorCode } from '@/lib/api-error'
import { formatRelativeTime, parseUtcDate } from '@/lib/formatters'
import { issueCommentPath } from '@/lib/issueCommentLink'
import { hasVisibleText } from '@/lib/visibleText'
import {
  bannerOutcomes,
  isAskWaiting,
  type IssueWorkflowView,
  useIssueWorkflow,
  useMoveIssueWorkflow,
  workflowErrorMessage,
  type WorkflowNodeView,
  type WorkflowOutcomeView,
} from '@/lib/workflow'
import { outcomeDisplayName, outputDisplayName } from '@/lib/workflowNames'
import { pendingQuestion } from '@/lib/workflowRuns'
import { WorkflowSelect } from '@/pages/projects/workflow/WorkflowSelect'

import { WorkflowHandoffBox } from './WorkflowHandoffBox'

interface Props {
  issueId: number
  projectKey: string
  meId: number
  /** 이슈 번호 — 있으면 「볼 것」 상자의 「댓글에서 보기」·「챗에서 보기」가 이슈 상세로 이동하는 링크가 된다(WP-2266). */
  issueNumber?: number
  /** 방금 코멘트·채팅에 쓴 글과 쓴 시각(ms) — 지금 노드에 들어온 뒤의 글만 「답으로 보내기」로 의견 칸에 담는다. */
  posted?: { body: string; at: number } | null
  /** 글을 의견으로 가져갔다 — 부모가 비운다. */
  onPostedBodyUsed?: () => void
  /** 내가 넘긴 뒤 배너가 더는 보이지 않게 됐을 때 한 번 불린다(WP-2055) — 부모가 초점을 둘 곳을 정한다. */
  onLeave?: () => void
  /** 「볼 것」 상자의 질문 줄과 「챗에서 보기」 링크를 둘 다 그리지 않는다(앞사람 의견은 그대로) — 질문 첫 줄과 「챗에서 답하기」가 이미 있는 맥락(내 차례 패널)에서 같은 내용이 두 번 보이지 않게. */
  hideQuestionAndChatLink?: boolean
}

/**
 * 「방금 넘김」 표지의 수명(ms, WP-2055 리뷰 후속) — 넘긴 뒤 재조회가 실패하거나 끝내 새 revision 이 오지 않아도
 * 표지가 남아 나중에 남이 옮긴 것까지 내가 넘긴 것으로 오해해 초점을 뺏지 않게 한다.
 */
const MOVED_TTL_MS = 10_000

/** 브라우저·서버 시계 차이 여유 — 「답으로 보내기」 후보 판정에만 쓴다. */
const CLOCK_SKEW_MS = 60_000

/** URL 인가 — 서버(OutputRules)와 같게 host 가 있는 http(s) 만 받는다('abc:def'·'javascript:x' 는 거절). */
function isUrl(s: string): boolean {
  try {
    const u = new URL(s)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname !== ''
  } catch {
    return false
  }
}

type RequiredOutput = WorkflowOutcomeView['requiredOutputs'][number]

/**
 * 필수 출력 하나를 검사하고 보낼 값으로 바꾼다 — 검사(넘기기 단추 활성)와 변환(보내기)이 같은 type 분기를 쓰게 한 곳에 둔다.
 * boolean 은 늘 유효(체크 안 함 = false), number 는 숫자로 읽혀야, url 은 URL 이어야, string 은 비어 있지 않아야 한다.
 * choice 는 항목 안의 값이어야 한다(WP-2181 — 서버가 항목 밖의 값을 거절한다). 항목을 모르는 옛 응답이면 비어 있지 않으면 된다.
 */
function readOutput(o: RequiredOutput, raw: string | boolean | undefined): { valid: boolean; value: unknown } {
  if (o.type === 'boolean') return { valid: true, value: raw === true }
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (o.type === 'number') return { valid: s !== '' && !Number.isNaN(Number(s)), value: Number(s) }
  if (o.type === 'url') return { valid: isUrl(s), value: s }
  if (o.type === 'choice' && o.options && o.options.length > 0) {
    // 항목은 글자 그대로 비교한다 — select 가 넘기는 값은 항목 원문이라 trim 하지 않는다
    const picked = typeof raw === 'string' ? raw : ''
    return { valid: o.options.includes(picked), value: picked }
  }
  return { valid: s !== '', value: s }
}

/**
 * 이 결과가 펼침 칸(담당 고르기·필수 출력·후보 없음 안내)을 거쳐야 하는지(WP-2344) — 아니면 단추 한 번이 곧 확정이다.
 * 후보가 정확히 1명이면 펼치지 않는다(웹이 그 id 를 보낸다). 후보 0명이면 넘길 수 없다는 안내만 펼쳐 보인다.
 */
function needsExpand(o: WorkflowOutcomeView): boolean {
  return o.requiredOutputs.length > 0 || needsAssigneePick(o) || (o.assigneeRequired === true && o.candidateAssignees.length === 0)
}

/**
 * 담당을 직접 골라야 하는 결과인지 — 후보가 둘 이상이고 자동 배정이 아닐 때(assigneeRequired 가 false 가 아님).
 * 왜 null 도 포함: decision 을 지나는 결과는 서버가 목적을 미리 몰라 required 를 null 로 주는데, 실제 이동은 후보가 여럿이면 고르라고 거절(422)한다.
 */
function needsAssigneePick(o: WorkflowOutcomeView): boolean {
  return o.assigneeRequired !== false && o.candidateAssignees.length >= 2
}

/**
 * 사람이 고르지 않아도 웹이 보내야 하는 단일 후보 — 후보가 1명이고 자동 배정이 아닐 때.
 * 왜: 서버는 keep 결과(필수 담당)에서는 후보가 한 명이어도 자동 배정하지 않아 assigneeIds 가 없으면 422 다.
 */
function soleCandidateId(o: WorkflowOutcomeView): number | null {
  return o.assigneeRequired !== false && o.candidateAssignees.length === 1 ? o.candidateAssignees[0].id : null
}

/**
 * 결과 단추 툴팁 글(WP-2344) — 「<다음 노드 이름> · <담당>」. 노드 이름을 모르는 옛 응답은 노드 키로 보인다.
 * 담당: 후보 1명이면 그 이름, 여럿이면 고르기 필요 시 「담당 고르기」·아니면 「자동 배정」, 0명이면 담당 부분을 뺀다.
 * 노드 이름·키가 둘 다 비면(null·빈 글자) 노드 부분을 뺀다 — 「null · 담당」·「 · 담당」이 보이지 않게(리뷰 후속). 둘 다 없으면 빈 글자다.
 */
function outcomeTooltip(o: WorkflowOutcomeView): string {
  // ?? 가 아니라 || — 빈 이름('')도 없는 것으로 보고 키로 넘어간다.
  const node = o.toNodeName?.trim() || o.toNode?.trim() || ''
  const n = o.candidateAssignees.length
  const who = n === 0 ? '' : n === 1 ? o.candidateAssignees[0].name : needsAssigneePick(o) ? '담당 고르기' : '자동 배정'
  return [node, who].filter((p) => p !== '').join(' · ')
}

/**
 * 펼침 칸을 열 때 스크린리더에 읽힐 안내 — 아래에서 할 일.
 * 넘기기 단추를 막는 조건(필수 출력·필수 담당·후보 없음)도 함께 알린다 — 안내대로 했는데 단추가 막혀 이유를 모르는 일이 없게.
 * 펼치지 않은 결과(단추 한 번에 이동)는 안내할 것이 없다.
 */
function announceText(outcome: WorkflowOutcomeView | undefined, noCandidate: boolean): string {
  if (!outcome) return ''
  const head = `「${outcomeDisplayName(outcome.key, outcome.name)}」 —`
  if (noCandidate) return `${head} 넘길 수 있는 담당 후보가 없어 넘길 수 없습니다.`
  const required = [...outcome.requiredOutputs.map((o) => outputDisplayName(o.key, o.name)), ...(needsAssigneePick(outcome) ? ['다음 담당'] : [])]
  if (required.length === 0) return ''
  return `${head} 아래에서 ${required.join('·')} 칸을 채우고 넘기세요.`
}

export function IssueWorkflowBanner({ issueId, projectKey, meId, issueNumber, posted, onPostedBodyUsed, onLeave, hideQuestionAndChatLink }: Props) {
  const view = useIssueWorkflow(issueId)
  const run = view.data
  const cur = run?.currentNode
  // 내가 넘기는 중·넘겼는지(WP-2055) — 넘긴 뒤 새 본문이 뜨면 제목으로 초점을 옮기고, 배너가 사라지면 onLeave 를 부른다.
  // 표지는 넘기기 요청 **전에** 세운다(리뷰 후속) — 성공 처리(재조회 대기)가 끝나기 전에 새 revision 이 먼저 와도 표지를 놓치지 않게.
  // 요청이 실패하면(409 낡음 빼고) 지우고, 재조회가 실패하거나 새 revision 이 오지 않아도 MOVED_TTL_MS 뒤에는 쓰지 않는다.
  // doneAt: 넘기기 응답을 받은 시각 — 그 뒤에 끝난 재조회도 같은 revision 이면 바뀐 것이 없어 표지를 지운다.
  const movedRef = useRef<{ key: string; at: number; doneAt?: number } | null>(null)
  /** 아직 유효한 표지 — 수명이 지났으면 지우고 null. */
  const liveMoved = () => {
    const moved = movedRef.current
    // 수명은 응답을 받은 뒤부터 센다 — 요청이 느려도 응답 전에 표지가 사라져 초점 잇기를 놓치지 않게.
    if (moved && Date.now() - (moved.doneAt ?? moved.at) > MOVED_TTL_MS) movedRef.current = null
    return movedRef.current
  }
  // 다른 이슈로 바뀌면(같은 인스턴스에서 issueId 만 바뀜) 앞 이슈의 표지를 버린다 — 새 이슈의 상태 변화를 내 떠남으로 보지 않게.
  useEffect(() => {
    movedRef.current = null
  }, [issueId])
  // 언마운트 때 쓸 최신 onLeave — 부모(실행 상세)가 배너를 통째로 내리는 경우에도 떠남을 알린다.
  const onLeaveRef = useRef(onLeave)
  useEffect(() => {
    onLeaveRef.current = onLeave
  }, [onLeave])
  const viewKey = run?.runId != null ? `${run.runId}:${run.revision}` : null
  const dataUpdatedAt = view.dataUpdatedAt
  const visible =
    !!run && run.runId != null && run.status === 'WAITING' && !!cur && cur.type === 'human_task' && !isAskWaiting(run) && cur.assignees.some((a) => a.id === meId)
  useEffect(() => {
    const moved = liveMoved()
    if (!moved) return
    if (viewKey === moved.key) {
      // 같은 상태 — 응답 뒤에 끝난 재조회도 그대로면 지운다. 넘기는 중·재조회 전이면 기다린다(남은 표지는 수명이 지나면 버린다).
      if (moved.doneAt != null && dataUpdatedAt >= moved.doneAt) movedRef.current = null
      return
    }
    // 상태가 달라졌다 — 보이면 새 본문의 마운트 효과가 이미 초점을 처리했고, 안 보이면 내가 넘겨 떠난 것이다. 어느 쪽이든 표지는 지운다.
    movedRef.current = null
    if (!visible && focusIsLost()) onLeave?.()
  }, [viewKey, visible, dataUpdatedAt, onLeave])
  useEffect(
    () => () => {
      // 넘긴 뒤 부모가 이 배너를 먼저 내렸다(실행 상세가 담당이 바뀐 것을 먼저 읽음) — 지워진 단추에서 초점이 body 로 떨어지므로,
      // DOM 이 정리된 다음 틱에 초점을 잃었는지 보고 onLeave 를 부른다.
      if (!liveMoved()) return
      movedRef.current = null
      setTimeout(() => {
        if (focusIsLost()) onLeaveRef.current?.()
      }, 0)
    },
    // 언마운트 때 한 번만.
    [],
  )
  if (!visible || !run || run.runId == null || !cur) return null
  // 노드·revision 이 바뀌면 입력을 새로 시작한다(key). 검증한 지금 노드·실행 id 를 그대로 넘긴다.
  const bodyKey = `${run.runId}:${run.revision}`
  return (
    <BannerBody
      key={bodyKey}
      run={run}
      cur={cur}
      runId={run.runId}
      issueId={issueId}
      projectKey={projectKey}
      issueNumber={issueNumber}
      hideQuestionAndChatLink={hideQuestionAndChatLink}
      posted={posted}
      onPostedBodyUsed={onPostedBodyUsed}
      onMoving={() => {
        movedRef.current = { key: bodyKey, at: Date.now() }
      }}
      onMoved={() => {
        // 응답 시각을 적는다 — 그 뒤 재조회가 같은 revision 을 돌려주면 위 효과가 표지를 지운다.
        if (movedRef.current) movedRef.current.doneAt = Date.now()
      }}
      onMoveFailed={() => {
        movedRef.current = null
      }}
      takeMoved={() => {
        // 넘긴 revision 과 다른 본문이 새로 마운트됐을 때만 초점을 옮긴다.
        const moved = liveMoved()
        if (!moved || moved.key === bodyKey) return false
        movedRef.current = null
        return true
      }}
    />
  )
}

/**
 * 노드 지시를 마크다운으로 그린다(WP-2158) — 이슈 댓글과 같은 앱 렌더러라 표·목록·제목이 서식대로 보이고 원시 HTML 은 막힌다.
 * 길이와 상관없이 늘 접어 두고 「지시 보기」로 펼친다(WP-2266) — 카드의 첫 자리는 앞사람이 남긴 의견(「볼 것」)이 차지하고, 결과 단추가 화면 밖으로 밀리지 않게.
 */
const Instructions = memo(function Instructions({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-1">
      <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? '지시 접기' : '지시 보기'}
      </Button>
      {open && (
        <div data-testid="issue-workflow-instructions">
          <MarkdownMessage className="text-xs text-muted-foreground">{text}</MarkdownMessage>
        </div>
      )}
    </div>
  )
})

function BannerBody({
  run,
  cur,
  runId,
  issueId,
  projectKey,
  issueNumber,
  hideQuestionAndChatLink,
  posted,
  onPostedBodyUsed,
  onMoving,
  onMoved,
  onMoveFailed,
  takeMoved,
}: Omit<Props, 'meId' | 'onLeave'> & {
  run: IssueWorkflowView
  cur: WorkflowNodeView
  runId: number
  /** 넘기기 요청 직전 — 「방금 넘김」 표지를 세운다. */
  onMoving: () => void
  /** 넘기기 요청이 성공했다(재조회는 이 뒤에 끝날 수 있다). */
  onMoved: () => void
  /** 넘기기가 실패했다(낡은 화면 409 빼고) — 표지를 지운다. */
  onMoveFailed: () => void
  /** 내가 넘긴 직후의 마운트인지 읽고 지운다 — 렌더 중에 ref 를 읽지 않으려 마운트 효과에서만 부른다. */
  takeMoved: () => boolean
}) {
  const move = useMoveIssueWorkflow(issueId, projectKey)
  // 펼쳐 둔 결과 key — 펼침 칸(담당·필수 출력)이 열린 결과. 없으면 null.
  const [expanded, setExpanded] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  // 필수 의견이 비어 넘기지 못했을 때의 오류 문구 — 의견을 고치면 지운다.
  const [commentError, setCommentError] = useState<string | null>(null)
  const commentRef = useRef<HTMLTextAreaElement>(null)
  const [outputs, setOutputs] = useState<Record<string, string | boolean>>({})
  const [assigneeId, setAssigneeId] = useState<number | null>(null)
  // 빠른 두 번 클릭 방어 — 상태 갱신 전에 들어오는 두 번째 클릭을 막는다.
  const sending = useRef(false)
  // 제목 — 넘긴 뒤 새 단계가 뜨면 여기로 초점을 옮긴다(WP-2055: 눌렀던 단추가 사라져 초점이 body 로 떨어지는 것을 막는다).
  const titleRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // takeMoved 는 표지를 지우므로 항상 먼저 부른다 — 초점이 이미 다른 곳에 있으면 옮기지 않는다.
    if (takeMoved() && titleRef.current && focusIsLost()) focusRow(titleRef.current)
    // 마운트 때 한 번만 — 이후 렌더에서 초점을 다시 뺏지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const q = pendingQuestion(run.context, cur.key)
  // 방문이 바뀌면 key 로 새로 마운트해 「볼 것」·지시의 접힘 상태를 처음으로 되돌린다.
  const visitKey = `${cur.key}:${cur.enteredAt ?? ''}`
  // 고를 수 있는 결과 — 질문 노드의 answered 는 이슈 챗 답으로만 고른다(WP-2093).
  const outcomes = bannerOutcomes(cur.returnTo, run.outcomes)
  // 펼침 칸이 열린 결과
  const outcome: WorkflowOutcomeView | undefined = outcomes.find((o) => o.key === expanded)

  // 펼침 칸의 확인 조건 — 필수 출력·필수 담당(후보 2명 이상일 때 직접 고름). 의견은 누를 때 검사한다.
  const outputsOk = (outcome?.requiredOutputs ?? []).every((o) => readOutput(o, outputs[o.key]).valid)
  const assigneeOk = !outcome || !needsAssigneePick(outcome) || assigneeId != null
  const canConfirm = outcome != null && outputsOk && assigneeOk && !move.isPending
  // 의견 칸 안내 — 의견이 필수인 결과 이름을 알려 준다.
  const requireNames = outcomes.filter((o) => o.requireComment).map((o) => outcomeDisplayName(o.key, o.name))
  const commentPlaceholder = requireNames.length > 0 ? `의견 (${requireNames.join('·')} 할 땐 필수)` : '의견 (선택)'

  // 이 노드에 들어온 뒤에 쓴 글만 답 후보 — 몇 시간 전 글이 「방금 쓴 글」로 뜨지 않게 한다.
  // 글 시각은 브라우저 시계, enteredAt 은 서버 시계라 차이가 날 수 있어 1분 여유를 둔다(늦은 시계에서 버튼이 숨는 것을 막는다).
  // enteredAt 을 모르면 후보로 보지 않는다(0 으로 두면 오래된 글이 후보가 된다).
  const enteredMs = cur.enteredAt ? parseUtcDate(cur.enteredAt).getTime() - CLOCK_SKEW_MS : null
  const postedBody = posted && enteredMs != null && posted.at >= enteredMs ? posted.body : null
  // 필수 담당인데 고를 후보가 없으면 넘길 수 없다 — 이유를 보인다.
  const noCandidate = outcome?.assigneeRequired === true && outcome.candidateAssignees.length === 0

  // 스크린리더용 안내 — 펼침 칸이 열렸음을 알린다(보이는 모양은 그대로, 초점도 옮기지 않는다).
  // 왜: 칸은 단추 뒤에 조용히 붙어 스크린리더 사용자가 알 수 없었다. status 는 열기 전에도 있어야 변경이 낭독된다.
  const announce = announceText(outcome, noCandidate)
  // 고른 결과의 표시 이름 — 입력 묶음 aria 에 쓴다.
  const outcomeLabel = outcome ? outcomeDisplayName(outcome.key, outcome.name) : ''
  // 고른 담당 이름 — 확인 단추 문구에 쓴다. 후보 밖 id 는 무시한다.
  const pickedName = outcome?.candidateAssignees.find((u) => u.id === assigneeId)?.name
  // 오류 문단·「다음 담당」 제목 id — 한 화면에 배너가 둘일 수 있어 useId 로 만든다.
  const uid = useId()
  const commentErrorId = `${uid}-comment-error`
  const assigneeTitleId = `${uid}-assignee`

  // 결과 단추 — 펼침이 필요한 결과면 펼침 칸을 열고 닫고, 아니면 의견을 검사한 뒤 바로 넘긴다(WP-2344).
  // 다른 결과를 펼치면 이전 결과에서 채운 담당·출력은 비운다 — 다른 결과의 후보 밖 사람이 그대로 실려 가지 않게.
  // 결과를 누르면 앞서 다른 결과로 띄운 의견 오류(문구·aria-invalid)는 지운다 — 이 결과의 검사는 submit 이 다시 한다(리뷰 후속).
  // 펼침 칸은 접을 때도 담당·출력을 비운다 — 다시 열었을 때 지난번 고른 값이 남아 모르고 그대로 넘기지 않게(리뷰 후속).
  function onOutcomeClick(o: WorkflowOutcomeView) {
    if (needsExpand(o)) {
      setCommentError(null)
      setAssigneeId(null)
      setOutputs({})
      setExpanded((prev) => (prev === o.key ? null : o.key))
      return
    }
    void submit(o)
  }

  // 필수 의견이 비었으면 넘기지 않고 의견 칸에 초점 + 오류를 보인다.
  function checkComment(o: WorkflowOutcomeView): boolean {
    // 서버 MoveRules 와 같은 「그려지는 글자」 기준 — 제로폭만 있는 의견이 화면을 통과해 서버 422 로 막히지 않게(WP-3073: 질문 결과는 늘 의견 필수)
    if (!o.requireComment || hasVisibleText(comment)) return true
    setCommentError(`${outcomeDisplayName(o.key, o.name)} 하려면 의견을 적어 주세요`)
    commentRef.current?.focus()
    return false
  }

  // 방금 쓴 글을 의견 칸에 담는다(훅이 아니라 이벤트 처리 함수).
  function applyPostedBody() {
    if (postedBody == null) return
    // 의견 칸에 담기만 한다 — 어느 결과로 보낼지는 사람이 단추로 정한다.
    setComment(postedBody)
    setCommentError(null)
    onPostedBodyUsed?.()
  }

  // 넘기기의 단일 관문 — 필수 의견 검사도 여기서 해 결과 단추·확인 단추가 같은 규칙을 탄다.
  async function submit(target: WorkflowOutcomeView) {
    if (sending.current || !checkComment(target)) return
    // 검사를 통과했으면 앞 시도의 의견 오류를 지운다 — 같은 결과를 다시 눌러 또 막힐 때는 오류를 그대로 두어 지웠다 다시 쓰는 깜박임을 막는다(리뷰 후속).
    setCommentError(null)
    sending.current = true
    try {
      // 요청 전에 표지를 세운다 — 성공 처리(재조회)가 mutateAsync 보다 먼저 끝나 새 본문이 마운트돼도 초점을 잇는다.
      onMoving()
      // 펼친 칸의 입력(담당·출력)은 그 결과에만 쓴다 — 다른 결과를 펼쳐 고른 사람이 한 번 누르기 결과에 실려 가지 않게.
      const own = target.key === expanded
      // 고른 담당(그 결과의 후보일 때만, 방어) → 없으면 단일 후보 자동 지정 → 없으면 보내지 않음.
      const pickedId = own && assigneeId != null && target.candidateAssignees.some((u) => u.id === assigneeId) ? assigneeId : soleCandidateId(target)
      const typed = Object.fromEntries(target.requiredOutputs.map((o) => [o.key, readOutput(o, own ? outputs[o.key] : undefined).value]))
      await move.mutateAsync({
        fromNode: cur.key,
        outcome: target.key,
        outputs: target.requiredOutputs.length > 0 ? typed : undefined,
        // 고른 결과의 후보에 있는 사람만 보낸다(방어). 고르지 않았어도 단일 후보면 그 id 를 보낸다.
        assigneeIds: pickedId != null ? [pickedId] : undefined,
        comment: comment.trim() !== '' ? comment.trim() : undefined,
        expectedRevision: run.revision,
        runId,
      })
      onMoved()
      toast.success('다음 단계로 넘겼어요.')
    } catch (e) {
      // 낡은 화면(409 WORKFLOW_STALE)이면 훅이 새로 읽어 revision 이 바뀌고 본문이 다시 마운트된다 — 표지를 남겨 새 제목(또는 떠남)으로 초점을 잇는다.
      // 그 밖의 실패는 상태가 그대로라 표지를 지운다(남겨 두면 나중에 남이 옮긴 것에 초점을 뺏는다).
      // 낡음이면 응답 시각을 적어, 다시 읽은 것이 같은 revision 이면 표지가 지워지게 한다.
      if (extractApiErrorCode(e) === 'WORKFLOW_STALE') onMoved()
      else onMoveFailed()
      // 안내는 toast 로 — 재조회로 revision 이 바뀌면 이 컴포넌트가 key 로 새로 마운트돼 안의 상태는 지워진다.
      toast.error(workflowErrorMessage(e, '다음 단계로 넘기지 못했어요.'))
    } finally {
      sending.current = false
    }
  }

  return (
    <div className="space-y-3 rounded-md border border-warning/40 bg-warning-subtle p-3 text-sm" data-testid="issue-workflow-banner">
      {/* 첫 자식으로 둔다 — space-y 가 마지막 자식이 아닌 요소 아래에 여백을 넣어, 마지막이면 결과 단추 줄에 12px 여백이 새로 생긴다. */}
      <p role="status" className="sr-only">
        {announce}
      </p>
      <div ref={titleRef} data-testid="issue-workflow-banner-title" className="font-medium text-warning-text">{`${cur.name ?? cur.key} — 내 차례`}
        {cur.enteredAt && <span className="ml-1 text-xs font-normal">{`· ${formatRelativeTime(cur.enteredAt)}`}</span>}
      </div>
      {/* 「볼 것」 상자(WP-2266) — 질문(있으면)과 앞사람이 남긴 의견을 제목 바로 아래, 노드 지시보다 먼저 보인다. */}
      <WorkflowHandoffBox
        key={visitKey}
        handoff={cur.handoff}
        question={hideQuestionAndChatLink ? null : q}
        questionMentions={cur.questionMentions}
        commentTo={cur.handoff && issueNumber != null ? issueCommentPath(projectKey, issueNumber, cur.handoff.commentId) : undefined}
        chatTo={issueNumber != null && !hideQuestionAndChatLink ? issueChatPath(projectKey, issueNumber) : undefined}
      />
      {/* 노드(방문)가 바뀌면 key 로 새로 마운트해 접힘 상태를 처음(접힘)으로 되돌린다(WP-2158 리뷰 후속). */}
      {cur.instructions && <Instructions key={visitKey} text={cur.instructions} />}
      {/* 질문 노드(WP-2093) — 질문에 대한 답은 결과 단추가 아니라 이슈 챗 글로 한다. */}
      {cur.returnTo && <p className="text-xs text-muted-foreground">질문에 대한 답은 이슈 챗에 쓰면 됩니다.</p>}
      {postedBody != null && postedBody.trim() !== '' && (
        <Button type="button" size="sm" variant="outline" onClick={applyPostedBody}>
          방금 쓴 글을 답으로 보내기
        </Button>
      )}
      {/* 의견 칸은 늘 보인다(WP-2344) — 결과 단추가 곧 확정이라 고르기 전에도 적을 수 있어야 한다. */}
      <div className="space-y-1">
        <Textarea
          ref={commentRef}
          aria-label="의견"
          placeholder={commentPlaceholder}
          value={comment}
          aria-invalid={commentError != null}
          aria-describedby={commentError != null ? commentErrorId : undefined}
          onChange={(e) => {
            setComment(e.target.value)
            setCommentError(null)
          }}
          rows={3}
        />
        {commentError != null && (
          <p id={commentErrorId} role="alert" className="text-xs text-destructive">
            {commentError}
          </p>
        )}
      </div>
      {/* 첫 결과(주 흐름)가 오른쪽 끝의 주 단추 — 역순으로 늘어놓고 오른쪽 정렬한다. */}
      {/* 앱 전역 Provider 가 없는 화면(이슈 상세·실행 상세)에서도 뜨도록 단추 줄이 자기 Provider 를 가진다. */}
      <TooltipProvider>
        <div className="flex flex-wrap justify-end gap-2">
          {[...outcomes].reverse().map((o) => {
            const expandable = needsExpand(o)
            const tip = outcomeTooltip(o)
            return (
              <Tooltip key={o.key}>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant={o.key === outcomes[0].key ? 'default' : 'outline'}
                    aria-disabled={move.isPending || undefined}
                    aria-expanded={expandable ? expanded === o.key : undefined}
                    onClick={() => {
                      // 넘기는 중에는 누름을 무시한다 — disabled 를 쓰면 툴팁(다음 단계·담당)이 열리지 않아 aria-disabled 로 막는다.
                      if (!move.isPending) onOutcomeClick(o)
                    }}
                  >
                    {outcomeDisplayName(o.key, o.name)}
                    {expandable && <ChevronDown aria-hidden="true" className="size-3.5" />}
                  </Button>
                </TooltipTrigger>
                {/* 보일 글이 없으면(노드·담당 모두 없음) 빈 말풍선을 띄우지 않는다. */}
                {tip !== '' && <TooltipContent>{tip}</TooltipContent>}
              </Tooltip>
            )
          })}
        </div>
      </TooltipProvider>
      {outcome && (
        <div role="group" aria-label={`「${outcomeLabel}」 결과 입력`} className="space-y-2">
          {outcome.requiredOutputs.map((o) => {
            const label = outputDisplayName(o.key, o.name)
            return (
              <label key={o.key} className="flex items-center gap-2">
                <span className="w-24 shrink-0 text-xs text-muted-foreground">{label}</span>
                {o.type === 'boolean' ? (
                  <Checkbox
                    aria-label={label}
                    checked={outputs[o.key] === true}
                    onCheckedChange={(c) => setOutputs((s) => ({ ...s, [o.key]: c === true }))}
                  />
                ) : o.type === 'choice' && o.options && o.options.length > 0 ? (
                  // 선택 출력(WP-2181) — 항목 중 하나를 고른다. 고르기 전에는 「고르세요」 자리표시(다시 고를 수 없다)
                  <WorkflowSelect
                    aria-label={label}
                    value={typeof outputs[o.key] === 'string' ? (outputs[o.key] as string) : ''}
                    onChange={(e) => setOutputs((s) => ({ ...s, [o.key]: e.target.value }))}
                  >
                    <option value="" disabled>고르세요</option>
                    {o.options.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
                  </WorkflowSelect>
                ) : (
                  <Input
                    aria-label={label}
                    type={o.type === 'number' ? 'number' : 'text'}
                    value={typeof outputs[o.key] === 'string' ? (outputs[o.key] as string) : ''}
                    onChange={(e) => setOutputs((s) => ({ ...s, [o.key]: e.target.value }))}
                  />
                )}
              </label>
            )
          })}
          {needsAssigneePick(outcome) && (
            <div className="space-y-1">
              <div id={assigneeTitleId} className="text-xs text-muted-foreground">다음 담당</div>
              <RadioGroup
                aria-labelledby={assigneeTitleId}
                value={assigneeId != null ? String(assigneeId) : ''}
                onValueChange={(v) => setAssigneeId(Number(v))}
                className="space-y-1"
              >
                {outcome.candidateAssignees.map((u) => (
                  <label key={u.id} className="flex cursor-pointer items-center gap-2">
                    <RadioGroupItem value={String(u.id)} aria-label={u.name} />
                    {u.name}
                  </label>
                ))}
              </RadioGroup>
            </div>
          )}
          {noCandidate && <p className="text-xs text-muted-foreground">넘길 수 있는 담당 후보가 없습니다. 프로젝트 관리자에게 알려 주세요.</p>}
          {!noCandidate && (
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                disabled={!canConfirm}
                onClick={() => void submit(outcome)}
              >
                {pickedName ? `${pickedName}에게 넘기기` : '넘기기'}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
