// 「조치」 단추와 조치 창 — 단추는 멈춘(조치 필요) 실행에만. 이슈 상세 「AI 작업 단계」 카드(아이콘 단추)와
// 조치 필요 배너(글자 단추)가 함께 쓴다(WP-1989·1991·2362). 창은 실행 상세와 같은 RecoverDialog 다.
// 왜: 노드는 사람이 바로잡기 전에는 저절로 풀리지 않는다. 창을 열 때의 revision 을 고정해 보내므로
// 창이 열린 동안 쿼리가 새로 고쳐져도 낡은 화면 판정이 유지된다.
// 「보낸 창」 판정은 창이 확인을 눌러 직접 알리는 신호(RecoverDialog.onSubmitted → 공용 훅 useRecoverDialogHold)만 쓴다 —
// 이슈 단위 요청 수를 효과에서 짐작하면 다른 창의 요청을 자기 것으로 세거나, 즉시 실패한 요청을 놓친다(WP-2438).
// WP-2439: 유지 상태(useRecoverDialogHold)는 부모(카드·배너)가 불러 prop 으로 넘긴다 — 부모가 retained 를 알아야 닫힌 이슈·멈춤 아님에도
// 보낸 창이 있으면 이 컴포넌트를 남기고 모델 조회도 이어 갈 수 있기 때문이다. 단추·창 노출은 canAct(멈춤 && 고칠 수 있음)로 가린다.
import { MoreHorizontal } from 'lucide-react'
import { useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { isUnassignedCause } from '@/lib/suspendReason'
import type { RecoverDialogHold } from '@/lib/useRecoverDialogHold'
import type { IssueWorkflowView } from '@/lib/workflow'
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
  /** 지금 조치할 수 있는가(멈춤 && 고칠 수 있음) — 단추는 canAct 일 때만, 창은 canAct 이거나 요청을 보낸 창일 때 그린다(WP-2437·2439). */
  canAct: boolean
  /** 부모가 불러 넘기는 조치 창 유지 상태 — 열림 revision·보낸 창 판정(WP-2439). */
  hold: RecoverDialogHold
}

/** 조치 창에 보이는 값 — 붙잡는 동안 굳힌다(WP-2437). */
interface Shown {
  /** 굳힌 때의 실행·버전 — 늦게 온 모델이 같은 실행·버전의 것일 때만 채우려는 비교 기준(WP-2439). */
  runId: number | null | undefined
  versionNo: number | null | undefined
  model: WorkflowModel | undefined
  curKey: string | undefined
  guardNodes: IssueWorkflowView['irreversibleGuardNodes']
  passedNodeKeys: string[]
}

export function RecoverActions({ issueId, projectKey, run, isManager, model, variant, canAct, hold }: RecoverActionsProps) {
  // 창을 열 때의 revision(openRevision, null 이면 닫힘)과 보낸 창 판정(held) — 부모가 넘긴 공용 훅 값. 창이 확인을 눌러 markSent 로 직접 알린 뒤에는
  // 요청 중 재조회로 멈춤이 풀려도(다른 사람의 조치) 창을 남겨 실패 오류를 창 안에서 보이게 한다. 닫으면 지운다(WP-2437·2438).
  const { openRevision, held, retained, open, close, release, markSent } = hold
  // 보낸 창이 그려져 있는 동안(닫힘이 끝날 때까지) 창 내용을 굳힌다 — 요청 중 재조회로 실행이 움직여도(다른 사람의 조치)
  // 지금 노드·오류 경로·옮기기 후보·되돌릴 수 없는 단계 경고가 사용자가 고른 그때 그대로 남게(WP-2437 리뷰).
  // 보내지 않은 창은 늘 지금 값을 쓰므로, 새 실행·새 버전의 모델을 옛 값으로 가리지 않는다. 닫는 동안에도 굳혀 두어 퇴장 애니메이션에 모델 없는 본문이 비치지 않게 한다.
  // 지나온 노드 키 — 경로가 바뀔 때만 다시 센다(창이 닫힌 카드도 렌더마다 세지 않게).
  const passedNodeKeys = useMemo(() => run.path.filter((p) => p.leftAt != null).map((p) => p.key), [run.path])
  const live: Shown = {
    runId: run.runId,
    versionNo: run.versionNo,
    model,
    curKey: run.currentNode?.key,
    guardNodes: run.irreversibleGuardNodes,
    passedNodeKeys,
  }
  const [frozen, setFrozen] = useState<Shown | null>(null)
  // 렌더 중 상태 보정(React 공식 패턴) — 보낸 창이 되면 한 번 굳히고, 닫힘이 끝나 놓이면 지운다.
  if (retained && frozen === null) setFrozen(live)
  if (!retained && frozen !== null) setFrozen(null)
  // WP-2439: 굳힌 때 모델이 아직 없었으면(버전 응답이 늦음) 영영 「단계 목록을 불러오지 못했습니다」로 남지 않게, 같은 실행·같은 버전의 모델이
  // 오는 순간 한 번 채운다. 다른 실행·버전의 모델로는 채우지 않는다.
  if (retained && frozen && frozen.model === undefined && model !== undefined && frozen.runId === run.runId && frozen.versionNo === run.versionNo) {
    setFrozen({ ...frozen, model })
  }
  const shown = retained && frozen ? frozen : live
  // 조치할 수 없게 됐을 때 보내지 않은 창을 닫는 일은 부모(카드·배너)가 한다 — 부모가 이 컴포넌트를 내려도 닫히게(WP-2439).
  // WP-2439: 보낸 창인데 실행이 다른 곳에서 움직였거나(revision 변경) 더는 조치할 수 없으면 확인을 막고 안내한다 — 낡은 revision 으로 다시 보내지 않게.
  // 실행 상세(WorkflowRunDetail.recoverMovedAway)와 같은 식이다.
  // WP-2439 리뷰 후속: 굳힌 때와 다른 실행이면(실행이 없어졌다 새로 생겨 revision 이 우연히 같아도) 막는다 — 옛 실행의 선택지로 새 실행에 보내지 않게.
  const movedAway = held && (openRevision !== run.revision || !canAct || (frozen !== null && frozen.runId !== run.runId))
  // 지금 노드 — 모델에 없으면(못 읽음·옛 버전) undefined 로 두어 오류 경로를 내놓지 않는다.
  const current = shown.model?.nodes.find((n) => n.key === shown.curKey)
  return (
    <>
      {canAct && (variant === 'icon' ? (
        <Button type="button" size="icon" variant="ghost" className="h-6 w-6" aria-label="조치" onClick={() => open(run.revision)}>
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </Button>
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={() => open(run.revision)}>
          조치
        </Button>
      ))}
      {/* 조치할 수 있거나 보낸 창(닫힘이 끝날 때까지)일 때만 그린다 — 멈춤이 풀린 보내지 않은 창은 같은 렌더에서 바로 내려간다(닫힘 애니메이션 없이). 배너는 멈춤이 아니면 모델을 읽지 않으므로 닫히는 한 프레임이라도 모델 없이(「단계 목록을 불러오지 못했습니다」) 그려지지 않게 하려는 선택이다(WP-2438). */}
      {(canAct || retained) && (
      <RecoverDialog
        open={openRevision !== null} onOpenChange={(o) => { if (!o) close() }} onSubmitted={markSent} onClosed={release} movedAway={movedAway}
        issueId={issueId} projectKey={projectKey} revision={openRevision ?? run.revision}
        unassigned={isUnassignedCause(run.currentNode?.suspendReason?.cause)}
        currentNode={current} model={shown.model} irreversibleGuardNodes={shown.guardNodes} passedNodeKeys={shown.passedNodeKeys} canManage={isManager} onDone={() => {}}
      />
      )}
    </>
  )
}
