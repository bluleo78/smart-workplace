// 진행 중 노드의 「담당 바꾸기」 창(WP-2242) — 실행 상세와 이슈 카드가 함께 쓴다. RecoverDialog 와 같은 모양.
// 왜: 노드 담당이 자리를 비우거나 막혔을 때 관리자가 같은 역할의 다른 구성원으로 사람 손으로 바꾼다. 후보는 그 노드가 맡은 역할의 구성원, 역할 없이 노드에 직접 지정했으면 그 지정 구성원뿐(WP-2697), 둘 다 없으면 프로젝트 구성원 누구나(WP-2698, scope=ANY).
import { Bot, User } from 'lucide-react'
import { Fragment, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { useProjectMembers } from '@/hooks/queries/useProjectMembers'
import { extractApiErrorCode } from '@/lib/api-error'
import { assigneeCandidates } from '@/lib/assigneeCandidates'
import {
  agentGroupLookup,
  ASSIGNEE_SECTION_HEADING_CLASS,
  type AssigneeSectionMember,
  assigneeSectionTestId,
  splitAssigneeSections,
} from '@/lib/assigneeSections'
import { failedWithoutData } from '@/lib/queryFailure'
import { isInactiveUser } from '@/lib/userStatus'
import { cn, sameUsername } from '@/lib/utils'
import { type ReassignScope, useIssueWorkflow, useReassignIssueWorkflow, workflowErrorMessage, type WorkflowUser } from '@/lib/workflow'
import { useWorkflowAssignments, type WorkflowModel } from '@/lib/workflows'

import { entryOf } from './assignmentModel'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  issueId: number
  projectKey: string
  /** 창을 열 때의 run.revision — 호출자가 고정해 넘긴다(창이 열린 동안 쿼리가 새로 고쳐져도 이 값으로 보낸다). */
  revision: number
  /** 담당을 바꿀 노드의 키·이름·맡은 역할 키 — 역할 키가 없으면 노드 직접 지정 노드로 보고 문구를 그에 맞춘다(WP-2697) */
  node: { key: string; name?: string | null; roleKey?: string | null }
  /** 담당 바꾸기 후보 범위(WP-2698) — 호출자가 서버 view 의 reassignScope 로 판정해 넘긴다. 부제·목록 이름·후보 출처(ANY 면 활성 프로젝트 구성원)를 정한다. */
  scope: ReassignScope
  /** 실행이 고정한 버전의 모델 — 역할 구성원(memberUsernames)을 여기서 읽는다. 못 읽었으면 undefined(후보가 없어 안내만 보인다). */
  model: WorkflowModel | undefined
  /** 워크플로우 정의 id — 서버 view 를 못 읽어 옛 방식(폴백)으로 갈 때 직접 지정 노드가 후보를 푸는 지정표(useWorkflowAssignments)를 읽는 데 쓴다(WP-2718). 없으면 지정표를 읽지 않는다. */
  workflowId?: number
  /** 지금 담당(그 노드 방문의 담당) */
  currentAssignees: WorkflowUser[]
  /** 바꾸기 성공 또는 낡은 화면(STALE) — 호출자가 상세·목록을 새로 읽는다. */
  onDone: () => void
}

/** 담당 바꾸기 창 — 닫히면 안의 입력(고른 사람·남길 말)이 함께 사라지도록 본문을 따로 둔다. */
export function ReassignDialog({ open, onOpenChange, ...rest }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <ReassignContent {...rest} onClose={() => onOpenChange(false)} />
    </Dialog>
  )
}

/**
 * 범위별 목록 이름·빈 안내·링크(WP-2698) — 같은 세 갈래 선택을 여러 곳에서 되풀이하지 않게 한 곳에 둔다.
 * ROLE·DIRECT 문구는 WP-2691·WP-2697 그대로, ANY 는 프로젝트 구성원 누구나(빈 안내는 프로젝트 설정으로 보낸다).
 */
const SCOPE_COPY: Record<ReassignScope, { list: string; empty: string; linkText: string; linkPath: 'workflow' | 'settings' }> = {
  ROLE: { list: '역할 구성원', empty: '바꿀 수 있는 다른 구성원이 없습니다. 워크플로우 담당 지정에서 역할에 사람을 더해 주세요.', linkText: '워크플로우 열기', linkPath: 'workflow' },
  DIRECT: { list: '직접 지정 구성원', empty: '바꿀 수 있는 다른 구성원이 없습니다. 워크플로우 담당 지정에서 이 노드의 직접 지정에 사람을 더해 주세요.', linkText: '워크플로우 열기', linkPath: 'workflow' },
  ANY: { list: '프로젝트 구성원', empty: '바꿀 수 있는 다른 구성원이 없습니다. 프로젝트에 구성원을 더해 주세요.', linkText: '프로젝트 설정', linkPath: 'settings' },
}

/** 실행이 고정한 옛 버전의 노드가 지금 워크플로우 정의에 직접 지정 노드로 없을 때의 안내(WP-2718 후속) — 사람을 더하라는 말이 맞지 않는다. */
const STALE_NODE_COPY = '이 노드는 지금 워크플로우 정의에서 직접 지정 노드가 아니라 후보를 찾을 수 없습니다. 워크플로우 담당 지정을 확인해 주세요.'

function ReassignContent({ node, model, scope, ...rest }: Omit<Props, 'open' | 'onOpenChange'> & { onClose: () => void }) {
  const role = model?.roles.find((r) => r.key === node.roleKey)
  // 부제는 범위(scope)로 정한다(WP-2698) — 역할 / 노드 직접 지정(WP-2697) / 프로젝트 구성원 누구나. 없는 「담당 역할」로 읽히지 않게.
  const scopeLabel = scope === 'ANY' ? '프로젝트 구성원 누구나' : scope === 'ROLE' ? `${role?.name ?? node.roleKey} 역할` : '노드에 직접 지정'
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>담당 바꾸기</DialogTitle>
        <DialogDescription>{`${node.name ?? node.key} · ${scopeLabel}`}</DialogDescription>
      </DialogHeader>
      <ReassignBody node={node} scope={scope} memberUsernames={role?.memberUsernames ?? []} {...rest} />
    </DialogContent>
  )
}

function ReassignBody({
  issueId, projectKey, revision, node, scope, memberUsernames, workflowId, currentAssignees, onDone, onClose,
}: Omit<Props, 'open' | 'onOpenChange' | 'model'> & { memberUsernames: string[]; onClose: () => void }) {
  const reassign = useReassignIssueWorkflow(issueId, projectKey)
  // 후보의 1순위 출처 — 서버 view 의 reassignCandidates(LIVE 담당 지정, WP-2691). 게시 스냅샷이 낡아도 지금 지정을 따른다.
  const view = useIssueWorkflow(issueId)
  // ANY 노드는 서버가 reassignCandidates 를 빈 배열([])로 보낸다 — 「후보 없음」으로 읽지 않도록 live 갈래를 아예 쓰지 않는다(WP-2698).
  const isAny = scope === 'ANY'
  const live = !isAny && view.data?.currentNode?.key === node.key ? view.data.currentNode.reassignCandidates : undefined
  // view 를 아직 못 읽었으면(로딩) 후보를 모른다 — 안내 문구를 성급히 보이지 않는다. 실패하면 옛 방식으로 되돌아간다.
  // ANY 는 view 를 쓰지 않으니 기다리지 않는다(WP-2698).
  const viewPending = !isAny && view.isPending
  // 창이 열릴 때(이 본문은 열릴 때만 그려진다) 한 번 다시 읽는다 — 이슈 카드가 같은 쿼리를 구독해 전역 staleTime(30초) 안에는 자동으로 다시 읽지 않아,
  // 그 사이 바뀐 LIVE 담당 지정이 후보에 안 보일 수 있다. 캐시 값이 있으면 그걸 먼저 쓰고(로딩 표시는 그대로) 응답이 오면 갱신된다. ANY 는 쓰지 않는 값이라 다시 읽지 않는다.
  const refetchView = view.refetch
  useEffect(() => { if (!isAny) void refetchView() }, [isAny, refetchView])
  const useLive = live !== undefined
  // 옛 방식(폴백)·ANY 의 후보 출처는 프로젝트 구성원이다. live 일 때도 에이전트 그룹을 덧붙이려고 아래에서 같은 구성원을 읽지만(WP-2918), 후보 판정은 live 를 따른다.
  const fallback = !useLive && !viewPending
  // WP-2918 — live 후보(서버 reassignCandidates)에는 에이전트 그룹이 없어 구역을 나눌 수 없다. live 일 때도 프로젝트 구성원을 읽어 그룹만 덧붙인다
  // (같은 쿼리 키라 담당자 선택 등이 이미 받아 둔 캐시를 쓴다). 못 읽으면 그룹 없는 AI 로 보일 뿐 후보·전송은 그대로다.
  // 읽는 때는 live 이거나 view 로딩이 끝났을 때(= fallback || live) — 로딩 중에는 읽지 않는다. 실패 안내(membersFailed)·「다른 구성원 없음」 판정은 계속 fallback 일 때만 이 조회를 따른다.
  const members = useProjectMembers(useLive || !viewPending ? projectKey : '')
  const currentIds = currentAssignees.map((u) => u.id)
  // 직접 지정 노드의 폴백 후보 출처(WP-2718) — 서버 view 를 못 읽었을 때 DIRECT 노드는 역할 구성원 같은 목록이 없어 직접 지정 지정표가 유일한 출처다.
  // 훅은 늘 부르고 id 를 undefined 로 주어 끈다(LIVE 로 풀리거나 view 로딩 중이거나 DIRECT 가 아니면 읽지 않는다).
  const directFallback = scope === 'DIRECT' && fallback
  const assignments = useWorkflowAssignments(directFallback ? workflowId : undefined)
  // 지정표 줄이 없거나 unused 면(실행이 고정한 옛 버전의 노드 키가 지금 정의에서 바뀌었거나 직접 지정이 아니게 됨) 후보를 못 푼다 — 빈 안내와 가려 맞는 문구를 보인다(WP-2718 후속).
  const directEntry = entryOf(assignments.data, 'NODE', node.key)
  const directStale = directFallback && assignments.isSuccess && (directEntry == null || directEntry.unused)
  const directIds = directStale ? undefined : directEntry?.users.map((u) => u.id)
  // 지정표를 한 번도 못 읽고 실패(403·500·네트워크)했으면 후보를 모르는 것이지 「후보 없음」이 아니다 — 설정을 고치라는 빈 안내 대신 다시 읽게 한다(WP-2718 후속).
  // 이미 읽어 둔 지정표가 있으면(편집기·앞서 연 창) 다시 읽기가 실패해도 그 값으로 후보를 보인다 — 값이 없을 때만 실패로 본다.
  // 실패 판정은 공용 failedWithoutData(WP-881) — 데이터 없이 실패한 쿼리를 다시 부르면 TanStack Query 가 isError 를 끄고 pending 으로 돌려, isError 로 보면 다시 시도 중에 실패 안내가 사라진다(WP-2724).
  const assignmentsFailed = directFallback && workflowId != null && failedWithoutData(assignments)
  // 폴백(ANY·ROLE·DIRECT)의 프로젝트 구성원 조회가 한 번도 못 읽고 실패했으면 후보를 모르는 것이다 — 빈 목록(또는 「다른 구성원 없음」 안내)으로 보이지 않게
  // 실패와 다시 시도를 보인다(WP-2724). 지정표 실패와 같은 규칙: 이미 읽어 둔 구성원(캐시)이 있으면 다시 읽기가 실패해도 그 값으로 후보를 보인다.
  const membersFailed = fallback && failedWithoutData(members)
  const loadFailed = assignmentsFailed || membersFailed
  // 후보 — ANY 면 담당자 후보 공용 판정(assigneeCandidates): 지정 가능한(assignable !== false, WP-2639) 프로젝트 구성원, 지금 담당은 지정 불가여도 남겨 뺄 수 있게.
  // 다만 비활성은 지금 담당이어도 뺀다 — 서버는 보낸 담당이 모두 활성 구성원이어야 받는다(비활성이 섞이면 422). live 면 그 값 그대로(id·이름·종류),
  // 아니면 역할 구성원 중 프로젝트 구성원으로 풀리는 사람(대소문자 구분 없이, 서버와 같게).
  // 폴백 세 갈래(ANY·ROLE·DIRECT)는 후보 풀만 다르고 같은 규칙(assigneeCandidates + 비활성 제외)을 쓴다(WP-2718) — 서버 후보 규칙과 어긋나
  // 비활성·지정 불가 구성원이 후보에 섞여 보내면 서버가 거절하는 일이 없게. 풀: ANY 는 프로젝트 구성원 전체, ROLE 은 역할 구성원, DIRECT 는 지정표 대상 중 프로젝트 구성원.
  const pool = isAny
    ? members.data
    : scope === 'ROLE'
      ? (members.data ?? []).filter((m) => memberUsernames.some((u) => sameUsername(u, m.username)))
      : (members.data ?? []).filter((m) => directIds?.includes(m.userId))
  const groupOf = agentGroupLookup(members.data)
  const candidates = useLive
    ? live.map((u) => ({ userId: u.id, username: u.username, name: u.name, kind: u.kind, agentGroup: groupOf(u.id) }))
    : assigneeCandidates(pool, currentIds).filter((m) => !isInactiveUser(m))
  // 사람 → AI · 그룹 → AI · 그룹 없음 구역(WP-2918) — 비활성·지정 불가를 거른 뒤에 나눈다. 이 창에는 검색창이 없어 늘 구역으로 보인다.
  const sections = splitAssigneeSections<AssigneeSectionMember>(candidates)
  // 고른 사람 — 건드리기 전(null)에는 지금 담당, 건드린 뒤에는 고른 값 — 어느 쪽이든 후보 안에 있는 사람만(역할에서 빠진 사람이 말없이 같이 전송되지 않게).
  // 열 때 다시 읽은 view 가 후보에서 사람을 뺐으면 이미 고른 그 사람도 보내지 않는다. 후보는 늦게 도착해도 따라간다.
  const [touched, setTouched] = useState<number[] | null>(null)
  const picked = (touched ?? currentIds).filter((id) => candidates.some((m) => m.userId === id))
  const [comment, setComment] = useState('')
  const [error, setError] = useState<string | null>(null)

  // 후보가 지금 담당뿐(또는 없음)이면 바꿀 수 없다 — 안내와 워크플로우 열기 링크.
  // DIRECT 폴백은 지정표 조회가 끝나야(실패 포함, workflowId 가 없으면 읽을 게 없어 끝난 것) 안내를 보인다 — 조회 중에 성급히 「다른 구성원 없음」으로 읽히지 않게.
  const assignmentsSettled = !directFallback || workflowId == null || !assignments.isPending
  const noOther = (useLive || members.isSuccess) && assignmentsSettled && !loadFailed && !candidates.some((m) => !currentIds.includes(m.userId))
  const copy = SCOPE_COPY[scope]
  // 실패 안내의 다시 시도가 읽을 조회 — 실패한 것만(둘 다 실패면 둘 다). 안내(LoadErrorState)가 다시 부르는 동안 잠그고 초점도 지킨다(WP-2724).
  const failedQueries = [...(assignmentsFailed ? [assignments] : []), ...(membersFailed ? [members] : [])]
  const sameAsNow = picked.length === currentIds.length && picked.every((id) => currentIds.includes(id))
  const canSubmit = picked.length > 0 && !sameAsNow && !reassign.isPending

  const toggle = (id: number, on: boolean) => setTouched((on ? [...picked, id] : picked.filter((x) => x !== id)))

  async function submit() {
    setError(null)
    try {
      await reassign.mutateAsync({
        nodeKey: node.key,
        expectedRevision: revision,
        assigneeIds: picked,
        ...(comment.trim() !== '' ? { comment: comment.trim() } : {}),
      })
      toast.success('담당을 바꿨어요.')
      onDone()
      onClose()
    } catch (e) {
      const message = workflowErrorMessage(e, '담당을 바꾸지 못했습니다.')
      if (extractApiErrorCode(e) === 'WORKFLOW_STALE') {
        // 낡은 화면(STALE) — 창을 연 순간의 revision 이 고정돼 열어 둬도 계속 STALE 이다. 토스트로 알리고 새로 읽게 한 뒤 닫는다.
        toast.error(message)
        onDone()
        onClose()
        return
      }
      // 그 밖의 실패는 창을 연 채 안에 이유를 보인다(남길 말을 지키고 다시 누를 수 있게).
      setError(message)
    }
  }

  return (
    <>
      <div className="space-y-3 text-sm">
        {loadFailed ? (
          // 지정표나 구성원을 못 읽었다 — 후보를 모르니 설정 안내·빈 목록 대신 실패와 다시 시도를 보인다.
          // 공용 LoadErrorState 를 써서 다시 부르는 동안 disabled 가 아닌 aria-disabled·aria-busy 로 잠가 키보드 초점이 대화상자 안에서 body 로 빠지지 않게 하고, 성공하면 초점을 후보로 옮긴다(WP-881).
          <LoadErrorState variant="inline" title="후보를 불러오지 못했습니다." testId="reassign-load-error" queries={failedQueries} />
        ) : noOther ? (
          <div className="space-y-1">
            {/* 범위별 안내와 링크 — 역할·직접 지정은 워크플로우 담당 지정으로, 구성원 누구나는 프로젝트 설정으로 보낸다(WP-2697·WP-2698) */}
            <p className="text-muted-foreground">{directStale ? STALE_NODE_COPY : copy.empty}</p>
            <Link className="text-primary hover:underline" to={`/projects/${projectKey}/${copy.linkPath}`}>{copy.linkText}</Link>
          </div>
        ) : (
          <ul aria-label={copy.list} className="max-h-64 space-y-1 overflow-y-auto">
            {sections.map((section) => (
              <Fragment key={section.key}>
                {/* 구역 머리말(WP-2918) — 목록 항목이 아니라 구분 글줄이라 presentation. */}
                <li role="presentation" data-testid={assigneeSectionTestId(section.key)} className={ASSIGNEE_SECTION_HEADING_CLASS}>
                  {section.heading}
                </li>
                {section.members.map((m) => {
                  const isCurrent = currentIds.includes(m.userId)
                  return (
                    <li key={m.userId}>
                      <label className="flex cursor-pointer items-center gap-2">
                        <Checkbox checked={picked.includes(m.userId)} aria-label={m.name} onCheckedChange={(c) => toggle(m.userId, c === true)} />
                        {m.kind === 'AGENT' ? <Bot className="size-4 text-ai-accent" aria-hidden="true" /> : <User className="size-4 text-muted-foreground" aria-hidden="true" />}
                        <span className="min-w-0 truncate">{m.name}</span>
                        {isCurrent && <span className={cn('ml-auto shrink-0 text-xs text-muted-foreground')}>지금 담당</span>}
                      </label>
                    </li>
                  )
                })}
              </Fragment>
            ))}
          </ul>
        )}
        <Textarea aria-label="남길 말" placeholder="남길 말(선택)" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>취소</Button>
        <Button type="button" disabled={!canSubmit} onClick={() => void submit()}>바꾸기</Button>
      </DialogFooter>
    </>
  )
}
