import type { ReactNode } from 'react'

import { Label } from '@/components/ui/label'
import { groupConsecutive } from '@/lib/groupConsecutive'

import { workflowSelectClass } from './WorkflowVersions'

/** group 이 없는 항목의 묶음 이름 — 실제 group 글자와 겹치지 않게 제어 문자로 둔다. */
const NO_GROUP = '\u0000'

/**
 * 노드 서랍 펼침 줄 안의 「라벨 + select」 칸 하나(WP-2179) — 결과 「다음」, 시작 단계 「담당」·「다음」, 출력 「유형」이 쓴다.
 * 지금 값이 목록에 없으면(사람이 YAML 에 쓴 낡은 키·목록 밖 유형 등) 그 값을 한 항목으로 더해 지금 값으로 보이게 한다 —
 * 그러지 않으면 다른 값이 보이고, 다른 칸을 고칠 때 엉뚱한 값이 써질 수 있다. 그 항목은 목록 앞(fallbackLast 면 뒤)에 둔다.
 */
export function LabeledSelect({ id, label, value, options, fallbackLabel, fallbackLast = false, disabled, onChange }: {
  id: string
  label: string
  value: string | undefined
  /**
   * disabled 항목은 고를 수 없게 보인다(값이 없어 고르면 아무 일도 없는 항목 등).
   * group 이 있으면 같은 묶음이 이어진 항목을 `<optgroup label>` 으로 묶는다(WP-2918, 담당자 구역 머리 — 네이티브 select 라 SelectGroup 대신 optgroup).
   * 묶음은 groupKey 로 가르고(없으면 group 글자) group 은 머리 글자로만 쓴다 — 머리 글자가 같은 두 구역(「그룹 없음」이라는 이름의 그룹과 그룹 없는 AI)이 한 묶음으로 합쳐지지 않게.
   */
  options: { value: string; label: string; disabled?: boolean; group?: string; groupKey?: string }[]
  /** 지금 값이 목록에 없을 때 그 값 항목의 글자 */
  fallbackLabel: string | undefined
  fallbackLast?: boolean
  disabled: boolean
  onChange: (value: string) => void
}) {
  const fallback = !options.some((o) => o.value === value) && <option value={value}>{fallbackLabel}</option>
  // 이어진 같은 group 항목을 한 optgroup 으로 묶는다 — group 없는 항목은 그대로 둔다(기존 사용처 불변).
  // group 없는 항목은 NO_GROUP 이름으로 묶어 optgroup 없이 그대로 그린다. 묶음 키는 groupKey(없으면 group 글자), 머리 글자는 묶음 첫 항목의 group.
  const rendered: ReactNode[] = groupConsecutive(options, (o) => (o.group == null ? NO_GROUP : (o.groupKey ?? o.group))).map((run, i) => {
    const opts = run.entries.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)
    const heading = run.entries[0].group
    return heading == null ? opts : <optgroup key={`group-${i}`} label={heading}>{opts}</optgroup>
  })
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <select
        id={id}
        className={workflowSelectClass + ' w-full pointer-coarse:h-10'}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {!fallbackLast && fallback}
        {rendered}
        {fallbackLast && fallback}
      </select>
    </div>
  )
}
