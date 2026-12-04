// 「조치」 단추와 조치 창 — 멈춘(조치 필요) 실행에만. 이슈 상세 「AI 작업 단계」 카드(아이콘 단추)와
// 조치 필요 배너(글자 단추)가 함께 쓴다(WP-1989·1991·2362). 창은 실행 상세와 같은 RecoverDialog 다.
// 왜: 노드는 사람이 바로잡기 전에는 저절로 풀리지 않는다. 창을 열 때의 revision 을 고정해 보내므로
// 창이 열린 동안 쿼리가 새로 고쳐져도 낡은 화면 판정이 유지된다.
import { MoreHorizontal } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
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
}

export function RecoverActions({ issueId, projectKey, run, isManager, model, variant }: RecoverActionsProps) {
  // 창을 열 때의 revision — null 이면 닫힘.
  const [openRevision, setOpenRevision] = useState<number | null>(null)
  const curKey = run.currentNode?.key
  // 지금 노드 — 모델에 없으면(못 읽음·옛 버전) undefined 로 두어 오류 경로를 내놓지 않는다.
  const current = model?.nodes.find((n) => n.key === curKey)
  return (
    <>
      {variant === 'icon' ? (
        <Button type="button" size="icon" variant="ghost" className="h-6 w-6" aria-label="조치" onClick={() => setOpenRevision(run.revision)}>
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </Button>
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={() => setOpenRevision(run.revision)}>
          조치
        </Button>
      )}
      <RecoverDialog
        open={openRevision !== null} onOpenChange={(o) => { if (!o) setOpenRevision(null) }}
        issueId={issueId} projectKey={projectKey} revision={openRevision ?? run.revision}
        currentNode={current} model={model} irreversibleGuardNodes={run.irreversibleGuardNodes} passedNodeKeys={run.path.filter((p) => p.leftAt != null).map((p) => p.key)} canManage={isManager} onDone={() => {}}
      />
    </>
  )
}
