// 「조치」 단추와 조치 창 — 멈춘(조치 필요) 실행에만. 이슈 상세 「AI 작업 단계」 카드(아이콘 단추)와
// 조치 필요 배너(글자 단추)가 함께 쓴다(WP-1989·1991·2362). 창은 실행 상세와 같은 RecoverDialog 다.
// 왜: 노드는 사람이 바로잡기 전에는 저절로 풀리지 않는다. 창을 열 때의 revision 을 고정해 보내므로
// 창이 열린 동안 쿼리가 새로 고쳐져도 낡은 화면 판정이 유지된다.
import { MoreHorizontal } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { type IssueWorkflowView, useRecoverRequestPending } from '@/lib/workflow'
import type { WorkflowModel } from '@/lib/workflows'

import { RecoverDialog } from '../workflow/RecoverDialog'

export interface RecoverActionsProps {
  issueId: number
  projectKey: string
  run: IssueWorkflowView
  isManager: boolean
  /** 실행이 고정한 버전(run.versionNo)의 모델 — 못 읽었으면 undefined(그래도 다시 시도·실행 취소는 보낼 수 있다). */
  model: WorkflowModel | undefined
  /** icon: 카드 머리 줄의 점 세 개 아이콘 단추, button: 배너의 「조치」 글자 단추. 둘 다 접근 가능한 이름은 「조치」. */
  variant: 'icon' | 'button'
  /** 실행이 지금 멈춤(SUSPENDED)인가 — 단추는 멈춤일 때만, 창은 멈춤이거나 요청을 보낸 창일 때 그린다(WP-2437). */
  suspended: boolean
}

/** 조치 창에 보이는 값 — 붙잡는 동안 굳힌다(WP-2437). */
interface Shown {
  model: WorkflowModel | undefined
  curKey: string | undefined
  guardNodes: IssueWorkflowView['irreversibleGuardNodes']
  passedNodeKeys: string[]
}

export function RecoverActions({ issueId, projectKey, run, isManager, model, variant, suspended }: RecoverActionsProps) {
  // 창을 열 때의 revision — null 이면 닫힘.
  const [openRevision, setOpenRevision] = useState<number | null>(null)
  // 요청을 보낸 창 — 열린 동안 조치 요청이 돈 적이 있으면 true. 요청 중 재조회로 멈춤이 풀려도(다른 사람의 조치) 창을 남겨
  // 실패 오류를 창 안에서 보이게 한다. 사용자가 닫으면 지운다(WP-2437, 실행 상세 WP-2428 과 같은 규칙).
  const [sent, setSent] = useState(false)
  const recoverPending = useRecoverRequestPending(issueId, 'recover')
  // 창을 붙잡는 동안(요청을 보냈거나 도는 중) 창 내용을 굳힌다 — 요청 중 재조회로 실행이 움직여도(다른 사람의 조치)
  // 지금 노드·오류 경로·옮기기 후보·되돌릴 수 없는 단계 경고가 사용자가 고른 그때 그대로 남게(WP-2437 리뷰).
  // 붙잡지 않은 동안에는 늘 지금 값을 쓰므로, 새 실행·새 버전의 모델을 옛 값으로 가리지 않는다.
  const held = openRevision !== null && (sent || recoverPending)
  // 지나온 노드 키 — 경로가 바뀔 때만 다시 센다(창이 닫힌 카드도 렌더마다 세지 않게).
  const passedNodeKeys = useMemo(() => run.path.filter((p) => p.leftAt != null).map((p) => p.key), [run.path])
  const live: Shown = {
    model,
    curKey: run.currentNode?.key,
    guardNodes: run.irreversibleGuardNodes,
    passedNodeKeys,
  }
  const [frozen, setFrozen] = useState<Shown | null>(null)
  // 렌더 중 상태 보정(React 공식 패턴) — 붙잡기 시작할 때 한 번 굳히고, 놓으면 지운다.
  if (held && frozen === null) setFrozen(live)
  if (!held && frozen !== null) setFrozen(null)
  const shown = held && frozen ? frozen : live
  useEffect(() => {
    if (openRevision === null) return
    if (recoverPending) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 바깥(서버 재조회)에서 받은 요청 상태를 동기화하는 창 유지다(WP-2437)
      setSent(true)
      return
    }
    // 멈춤이 풀렸고 보내지 않은 창은 조용히 닫는다(예전의 「내려감」과 같은 결과).
    if (!suspended && !sent) setOpenRevision(null)
  }, [openRevision, recoverPending, suspended, sent])
  // 지금 노드 — 모델에 없으면(못 읽음·옛 버전) undefined 로 두어 오류 경로를 내놓지 않는다.
  const current = shown.model?.nodes.find((n) => n.key === shown.curKey)
  return (
    <>
      {suspended && (variant === 'icon' ? (
        <Button type="button" size="icon" variant="ghost" className="h-6 w-6" aria-label="조치" onClick={() => setOpenRevision(run.revision)}>
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </Button>
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={() => setOpenRevision(run.revision)}>
          조치
        </Button>
      ))}
      {/* 멈춤이면 늘(닫힘 애니메이션 포함), 아니면 열린 동안만 — 보내지 않은 창은 위 효과가 닫는다(WP-2437). */}
      {(suspended || openRevision !== null) && (
      <RecoverDialog
        open={openRevision !== null} onOpenChange={(o) => { if (!o) { setOpenRevision(null); setSent(false) } }}
        issueId={issueId} projectKey={projectKey} revision={openRevision ?? run.revision}
        currentNode={current} model={shown.model} irreversibleGuardNodes={shown.guardNodes} passedNodeKeys={shown.passedNodeKeys} canManage={isManager} onDone={() => {}}
      />
      )}
    </>
  )
}
