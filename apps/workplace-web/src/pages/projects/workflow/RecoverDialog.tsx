// 멈춘(조치 필요) 워크플로우 실행의 조치 창(WP-1991) — 실행 상세와 이슈 카드가 함께 쓴다.
// 왜: 기계가 저절로 옮기지 않는다. 다시 시도·오류 경로·옮기기·취소 중 무엇을 할지 사람이 고르고, 남길 말과 함께 한 번 확인한다.
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { extractApiErrorCode } from '@/lib/api-error'
import { objectParticle } from '@/lib/utils'
import { hasVisibleText } from '@/lib/visibleText'
import { isQuestionPathNode, type RecoverAction, useRecoverIssueWorkflow, workflowErrorMessage } from '@/lib/workflow'
import type { WorkflowModel, WorkflowModelNode } from '@/lib/workflows'

import { WorkflowSelect } from './WorkflowSelect'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  issueId: number
  projectKey: string
  /** 창을 열 때의 run.revision — 호출자가 고정해 넘긴다(창이 열린 동안 쿼리가 새로 고쳐져도 이 값으로 보낸다). */
  revision: number
  /** 지금 멈춘 노드 — onError 유무와 옮기기 후보 제외에 쓴다. 버전 모델을 못 읽었으면 undefined(오류 경로 숨김). */
  currentNode: WorkflowModelNode | undefined
  /** 실행이 고정한 버전(run.versionNo)의 모델 — 못 읽었으면 undefined. 그때는 다시 시도·실행 취소만 가능하고 옮기기 자리에 안내가 보인다. */
  model: WorkflowModel | undefined
  /** 되돌릴 수 없는 단계를 이미 지난 실행에서 옮길 때 경고가 필요한 대상 노드 키(서버 view 의 irreversibleGuardNodes, WP-2246). 모르면 undefined(경고 없음 — 서버가 409 로 막는다). */
  irreversibleGuardNodes?: string[]
  /**
   * 경고 대상 자료(irreversibleGuardNodes)를 읽는 상태 — 실행 상세는 이슈 워크플로우를 따로 읽어 로딩·실패가 있다(리뷰 후속 #2045).
   * 'ready' 가 아니면 옮기기 확인을 막고 안내한다 — 자료 없이 보내면 체크 상자 없이 409 만 되풀이된다. 생략하면 'ready'(이슈 카드처럼 같은 응답에서 받는 곳).
   */
  guardState?: 'loading' | 'error' | 'ready'
  /** 경고 대상 자료 읽기에 실패했을 때 「다시 불러오기」로 다시 읽는다(409 뒤 다시 읽기는 조치 훅이 한다). */
  onReloadGuard?: () => void
  /** 이 실행이 이미 마친(떠난) 노드 키들(서버 view path 중 leftAt 있는 방문) — 경고 문구가 실제로 지난 되돌릴 수 없는 단계만 가리키게 한다. */
  passedNodeKeys?: string[]
  /** 담당 없음(cause UNASSIGNED)으로 멈춘 실행(WP-3243) — 다시 시도해도 맡을 담당이 없어 곧 다시 멈추므로 「다시 시도」를 막고 담당 바꾸기를 먼저 안내한다. */
  unassigned?: boolean
  /** 프로젝트 관리 권한 — 「다른 노드로 옮기기」는 관리자만. */
  canManage: boolean
  /**
   * 조치 요청이 끝난 뒤(보낸 창) 실행이 다른 곳에서 움직였거나 더는 조치할 수 없을 때 — 창은 남기되 확인을 막고 닫으라고 안내한다(WP-2428 리뷰 후속 1).
   * 낡은 revision 으로 다시 보내는 것을 막기 위함이다(서버는 STALE 로 막지만 화면이 그 사실을 알려 주지 않았다).
   */
  movedAway?: boolean
  /** 닫힘이 끝난 뒤(퇴장 애니메이션·포커스 복원이 끝나) 호출한다 — 「보낸 창」 표시를 그 때 비운다(리뷰 후속 2). */
  onClosed?: () => void
  /**
   * 확인을 눌러 제출이 시작될 때(요청 직전) 한 번 부른다 — 성공·실패와 무관.
   * 왜: 창이 자기 제출을 직접 알려, 호출자가 이슈 단위 요청 수를 효과에서 지켜보며 짐작하지 않게 한다(WP-2438).
   */
  onSubmitted?: () => void
  /** 조치 성공 또는 낡은 화면(STALE) — 호출자가 상세·목록을 새로 읽는다. */
  onDone: () => void
}

/** 조치 창 — 닫히면 안의 입력(고른 조치·남길 말)이 함께 사라지도록 본문을 따로 둔다. */
export function RecoverDialog({ open, onOpenChange, onClosed, ...rest }: Props) {
  // 닫힘이 끝나기 전에 창이 통째로 언마운트되면(호출자의 조기 반환 등) onCloseAutoFocus 가 오지 않아 「보낸 창」 표시가 남는다 —
  // 언마운트 때도 한 번 알려 호출자가 표시를 비우게 한다(WP-2438 리뷰 후속). 최신 콜백을 ref 로 읽어 콜백이 바뀔 때마다 불리지 않게 한다.
  const onClosedRef = useRef(onClosed)
  useEffect(() => { onClosedRef.current = onClosed })
  useEffect(() => () => onClosedRef.current?.(), [])
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* onCloseAutoFocus 는 퇴장이 모두 끝난 뒤에 불린다(라디스가 콘텐츠를 거둔 뒤) — 그 때까지 「보낸 창」 표시를 남겨 둔다. */}
      <DialogContent onCloseAutoFocus={() => onClosed?.()}>
        <DialogHeader>
          <DialogTitle>조치 고르기</DialogTitle>
        </DialogHeader>
        <RecoverBody {...rest} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

function RecoverBody({
  issueId, projectKey, revision, currentNode, model, irreversibleGuardNodes, guardState = 'ready', onReloadGuard, passedNodeKeys, unassigned = false, canManage, movedAway = false, onSubmitted, onDone, onClose,
}: Omit<Props, 'open' | 'onOpenChange' | 'onClosed'> & { onClose: () => void }) {
  const recover = useRecoverIssueWorkflow(issueId, projectKey)
  // 모델·지금 노드를 모르면 오류 경로의 대상 노드를 알 수 없어 그 경로는 내놓지 않는다.
  const onError = model && currentNode ? currentNode.onError : undefined
  const onErrorTarget = onError ? model?.nodes.find((n) => n.key === onError.to) : undefined
  // 옮길 후보 — 지금 노드와 시작 노드는 뺀다(그래서 서버의 「같은 질문 단계 미답 질문」 예외는 고를 수 없다, WP-3084 리뷰 후속 A).
  const moveCandidates = (model?.nodes ?? []).filter((n) => n.key !== currentNode?.key && n.type !== 'start')
  // 기본 선택: 오류 경로가 있으면 그것, 없으면 다시 시도(고르는 것은 늘 사람 — 단추를 눌러야 실행된다).
  // 열 때 한 번 정한다 — 모델이 늦게 와도 골라진 조치가 저절로 바뀌지 않게.
  const [defaultAction] = useState<RecoverAction>(onError ? 'ON_ERROR' : 'RETRY')
  /** 사람이 직접 고른 조치 — 아직 고르지 않았으면 null. */
  const [pickedAction, setAction] = useState<RecoverAction | null>(null)
  // 담당 없음이면 기본 선택을 두지 않는다(null — 「확인」이 막힌다, WP-3243). 실행 취소처럼 되돌릴 수 없는 조치가 미리 골라져 「확인」 한 번에 나가지 않게.
  // 원인이 열린 뒤 늦게 확인돼도(실행 상세의 guardView 지연 로딩) 같다: 기본 선택과 막힌 「다시 시도」는 비우고, 사람이 고른 다른 조치는 그대로 둔다.
  const action: RecoverAction | null = unassigned ? (pickedAction === 'RETRY' ? null : pickedAction) : (pickedAction ?? defaultAction)
  const [toNode, setToNode] = useState('')
  const [comment, setComment] = useState('')
  // 되돌릴 수 없는 단계 경고 — 고른 노드가 경고 대상이면 「알고 옮기기」 체크가 있어야 보낼 수 있다(WP-2246).
  const [confirmed, setConfirmed] = useState(false)
  const needsConfirm = action === 'MOVE_TO' && toNode !== '' && (irreversibleGuardNodes ?? []).includes(toNode)
  // 경고 문구의 단계 이름 — 되돌릴 수 없는 단계로 표시한 노드 중 이 실행이 실제로 지난 것만(없으면 고른 노드 이름).
  // 지금 멈춘 노드가 되돌릴 수 없는 노드(서버 guard 목록에 있음)면 그 노드도 이미 지난 것으로 본다 — 한가운데서 멈춰도 머지했을 수 있다(서버 판정과 같게).
  const passed = new Set(passedNodeKeys ?? [])
  if (currentNode?.irreversible && (irreversibleGuardNodes ?? []).length > 0) passed.add(currentNode.key)
  const irreversibleNames = (model?.nodes ?? []).filter((n) => n.irreversible && passed.has(n.key)).map((n) => n.name ?? n.key)
  const warnNames = (irreversibleNames.length > 0 ? irreversibleNames : [moveCandidates.find((n) => n.key === toNode)?.name ?? toNode]).join(', ')
  // 도착할 노드가 질문 단계(human_task·returnTo·answered 결과)면 질문이 필수다(WP-3084·WP-3098) — 서버도 비면 422 commentRequired 로 막는다.
  // 도착 노드: 옮기기는 고른 노드, 오류 경로로 보내기는 오류 경로의 대상 노드. 다시 시도는 화면이 미답 질문 여부를 몰라 따지지 않는다(서버 422 문구로 알림).
  // 왜: 질문 없이 질문 단계로 가면 이슈 챗에 질문 글이 없어 답할 곳이 비게 된다.
  const pickedNode = action === 'MOVE_TO' ? moveCandidates.find((n) => n.key === toNode) : action === 'ON_ERROR' ? onErrorTarget : undefined
  const needsQuestion = !!pickedNode && isQuestionPathNode(pickedNode.type, pickedNode.returnTo, pickedNode.outcomes.map((o) => o.key))
  const [error, setError] = useState<string | null>(null)
  // 옮기기인데 경고 대상 자료가 아직 없으면(로딩·실패) 확인을 막는다 — 서버만 아는 경고를 화면이 놓치지 않게.
  const guardMissing = action === 'MOVE_TO' && guardState !== 'ready'

  async function submit() {
    // 실행이 이미 다른 곳에서 움직인 뒤에는 낡은 revision 으로 되돌려 보낸다 — 확인을 막았어도 키 경로는 막는다(리뷰 후속 1).
    if (movedAway || action === null) return
    setError(null)
    // 요청 직전에 제출을 알린다 — 실패해도 이미 보낸 것으로 본다.
    onSubmitted?.()
    try {
      await recover.mutateAsync({
        action,
        ...(action === 'MOVE_TO' ? { toNode } : {}),
        ...(needsConfirm ? { confirmIrreversible: true } : {}),
        ...(hasVisibleText(comment) ? { comment: comment.trim() } : {}),
        expectedRevision: revision,
      })
      toast.success('조치했어요.')
      onDone()
      onClose()
    } catch (e) {
      const message = workflowErrorMessage(e, '조치를 하지 못했습니다.')
      if (extractApiErrorCode(e) === 'WORKFLOW_STALE') {
        // 낡은 화면(STALE) — 창을 연 순간의 revision 이 고정돼 있어 열어 둬도 계속 STALE 이다. 이유를 토스트로 알리고
        // 호출자가 새로 읽게 한 뒤 창을 닫는다. 다시 열면 새 revision 으로 고정된다.
        toast.error(message)
        onDone()
        onClose()
        return
      }
      // 그 밖의 실패는 창을 열어 둔 채 안에 이유를 보인다(남길 말을 지키고 다시 누를 수 있게).
      setError(message)
    }
  }

  const item = (value: RecoverAction, label: string, disabled = false) => (
    <label key={value} className={disabled ? 'flex items-center gap-2 text-muted-foreground' : 'flex cursor-pointer items-center gap-2'}>
      <RadioGroupItem value={value} aria-label={label} disabled={disabled} />
      {label}
    </label>
  )

  return (
    <>
      <div className="space-y-3 text-sm">
        <RadioGroup aria-label="조치" value={action ?? ''} onValueChange={(v) => { setAction(v as RecoverAction); setConfirmed(false) }} className="space-y-1">
          {item('RETRY', '다시 시도', unassigned)}
          {onError && item('ON_ERROR', `오류 경로로 보내기 → ${onErrorTarget?.name ?? onError.to}`)}
          {canManage && model && item('MOVE_TO', '다른 노드로 옮기기')}
          {item('CANCEL', '실행 취소')}
        </RadioGroup>
        {unassigned && <p className="text-sm text-muted-foreground" data-testid="recover-unassigned-guide">{canManage ? '담당 바꾸기를 먼저 해 주세요' : '관리자에게 담당 바꾸기를 요청하세요'}</p>}
        {canManage && !model && <p className="text-sm text-muted-foreground">단계 목록을 불러오지 못했습니다</p>}
        {canManage && model && action === 'MOVE_TO' && (
          <WorkflowSelect aria-label="옮길 노드" value={toNode} onChange={(e) => { setToNode(e.target.value); setConfirmed(false) }}>
            <option value="">노드 고르기</option>
            {moveCandidates.map((n) => <option key={n.key} value={n.key}>{n.name ?? n.key}</option>)}
          </WorkflowSelect>
        )}
        {needsConfirm && (
          <div role="alert" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3" data-testid="irreversible-warning">
            <p className="text-destructive">
              {`되돌릴 수 없는 단계 「${warnNames}」${objectParticle(warnNames)} 이미 지났습니다. 이 단계로 옮기면 그 단계에서 한 일(예: 머지)은 되돌려지지 않습니다.`}
            </p>
            <label className="flex cursor-pointer items-center gap-2">
              <Checkbox checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} aria-label="알고 옮기기" />
              알고 옮기기
            </label>
          </div>
        )}
        {canManage && model && guardMissing && (
          <p role="status" className="text-sm text-muted-foreground" data-testid="irreversible-guard-missing">
            {guardState === 'loading' ? '되돌릴 수 없는 단계 정보를 불러오는 중입니다.' : '되돌릴 수 없는 단계 정보를 불러오지 못했습니다.'}
            {guardState === 'error' && onReloadGuard && (
              <Button type="button" variant="link" size="sm" onClick={onReloadGuard}>다시 불러오기</Button>
            )}
          </p>
        )}
        <Textarea aria-label={needsQuestion ? '질문(필수)' : '남길 말(선택)'} placeholder={needsQuestion ? '질문(필수)' : '남길 말(선택)'} rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
        {needsQuestion && <p className="text-sm text-muted-foreground">이슈 챗에 질문 글로 남습니다</p>}
        {movedAway && !recover.isPending && (
          <p role="status" className="text-sm text-muted-foreground" data-testid="recover-moved-away">
            실행이 다른 곳에서 진행됐습니다 — 창을 닫아 주세요
          </p>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>취소</Button>
        <Button type="button" disabled={action === null || recover.isPending || movedAway || (action === 'MOVE_TO' && toNode === '') || guardMissing || (needsQuestion && !hasVisibleText(comment)) || (needsConfirm && !confirmed)} onClick={() => void submit()}>
          확인
        </Button>
      </DialogFooter>
    </>
  )
}
