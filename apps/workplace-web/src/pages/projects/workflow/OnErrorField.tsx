import { useId, useState } from 'react'

import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'

import { moveTargets } from './drawerModel'
import { commonErrorTarget } from './graphLayout'
import type { NodeDetail, NodePatch, WorkflowGraph } from './graphYaml'
import { workflowSelectClass } from './WorkflowVersions'

/** 조치 필요 시 라디오 값 — 공통 규칙·직접 지정·없음. */
type OnErrorMode = 'common' | 'custom' | 'none'

/**
 * 조치 필요 시(onError, 옛 「막혔을 때」) 고르기(WP-2091) — 흐름 탭이 쓴다(WP-2179). 「직접 지정」 줄 안에서 도착 노드를 고른다. 쓰기는 onError.to 만 바꾸고 assignTo 등 다른 키는 남긴다(updateNode 의 onError 경로).
 * 「직접 지정」은 도착 노드를 고르기 전에는 YAML 에 쓸 값이 없어, 고른 라디오를 지역 상태(customPending)로 들고 있다 —
 * 그렇지 않으면 라디오를 눌러도 YAML 이 그대로라 선택이 원래 자리로 튀어 돌아간다.
 */
export function OnErrorField({ graph, nodeKey, onError, readOnly, patch }: {
  graph: WorkflowGraph
  nodeKey: string
  onError: NodeDetail['onError']
  readOnly: boolean
  patch: (p: NodePatch) => void
}) {
  const id = useId()
  const [customPending, setCustomPending] = useState(false)
  // 저장된 도착 노드가 바뀌면(YAML 보기 등 바깥 편집, 또는 아래 선택 상자) 눌러 둔 「직접 지정」을 비운다 —
  // 그 뒤의 선택은 저장값을 따른다. 요소를 다시 만들지 않으려고 key 대신 렌더 중 상태 조정을 쓴다(선택 상자의 포커스 유지).
  const [seenTo, setSeenTo] = useState(onError?.to)
  if (seenTo !== onError?.to) {
    setSeenTo(onError?.to)
    setCustomPending(false)
  }
  // 여러 노드의 onError 가 모이는 공통 목적지 — 없으면 첫 라디오를 그리지 않는다
  const common = commonErrorTarget(graph)
  // 선택 노드 자신이 공통 목적지면 이 라디오는 자기 자신으로 보내게 되므로 그리지 않는다
  const commonNode = common === null || common === nodeKey ? undefined : graph.nodes.find((n) => n.key === common)
  // 공통 라디오가 숨는 때(commonNode 없음)는 저장값이 공통 목적지여도 'custom' — 골라진 라디오가 없어지지 않게 같은 규칙을 쓴다
  const saved: OnErrorMode = !onError ? 'none' : commonNode && onError.to === common ? 'common' : 'custom'
  const mode: OnErrorMode = customPending ? 'custom' : saved
  // 도착 노드 후보 — 자기 자신·가상·시작 노드는 뺀다(drawerModel.moveTargets)
  const targets = moveTargets(graph, nodeKey)
  const to = onError?.to ?? ''
  // 라디오 줄 — 손가락으로 누르기 쉽게 터치 화면에서 40px
  const line = 'flex min-w-0 items-center gap-2 pointer-coarse:min-h-10'
  return (
    <RadioGroup
      aria-label="조치 필요 시"
      value={mode}
      disabled={readOnly}
      onValueChange={(value) => {
        const next = value as OnErrorMode
        setCustomPending(next === 'custom')
        if (next === 'common' && common !== null) patch({ onError: common })
        if (next === 'none') patch({ onError: null })
      }}
    >
      {commonNode && (
        <div className={line}>
          <RadioGroupItem id={id + '-common'} value="common" />
          <Label htmlFor={id + '-common'} className="text-sm font-normal">{`공통 규칙(${commonNode.name ?? commonNode.key})`}</Label>
        </div>
      )}
      <div className={line}>
        <RadioGroupItem id={id + '-custom'} value="custom" />
        <Label htmlFor={id + '-custom'} className="shrink-0 text-sm font-normal">직접 지정</Label>
        {/* 도착 노드는 「직접 지정」 줄 안에서 고른다 — 그 라디오를 골랐을 때만 */}
        {mode === 'custom' && (
          <select
            aria-label="조치 필요 시 도착 노드"
            className={workflowSelectClass + ' min-w-0 flex-1 pointer-coarse:h-10'}
            value={to}
            disabled={readOnly}
            onChange={(event) => patch({ onError: event.target.value })}
          >
            {/* 아직 고르지 않았거나 목록에 없는 키(사람이 YAML 에 쓴 낡은 값)도 지금 값으로 보인다 */}
            {!targets.some((t) => t.key === to) && <option value={to} disabled={to === ''}>{to || '선택'}</option>}
            {targets.map((t) => <option key={t.key} value={t.key}>{t.name ?? t.key}</option>)}
          </select>
        )}
      </div>
      <div className={line}>
        <RadioGroupItem id={id + '-none'} value="none" />
        <Label htmlFor={id + '-none'} className="text-sm font-normal">없음</Label>
      </div>
    </RadioGroup>
  )
}
