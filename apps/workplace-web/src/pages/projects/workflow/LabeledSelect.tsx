import { Label } from '@/components/ui/label'

import { workflowSelectClass } from './WorkflowVersions'

/**
 * 노드 서랍 펼침 줄 안의 「라벨 + select」 칸 하나(WP-2179) — 결과 「다음」, 시작 단계 「담당」·「다음」, 출력 「유형」이 쓴다.
 * 지금 값이 목록에 없으면(사람이 YAML 에 쓴 낡은 키·목록 밖 유형 등) 그 값을 한 항목으로 더해 지금 값으로 보이게 한다 —
 * 그러지 않으면 다른 값이 보이고, 다른 칸을 고칠 때 엉뚱한 값이 써질 수 있다. 그 항목은 목록 앞(fallbackLast 면 뒤)에 둔다.
 */
export function LabeledSelect({ id, label, value, options, fallbackLabel, fallbackLast = false, disabled, onChange }: {
  id: string
  label: string
  value: string | undefined
  /** disabled 항목은 고를 수 없게 보인다(값이 없어 고르면 아무 일도 없는 항목 등) */
  options: { value: string; label: string; disabled?: boolean }[]
  /** 지금 값이 목록에 없을 때 그 값 항목의 글자 */
  fallbackLabel: string | undefined
  fallbackLast?: boolean
  disabled: boolean
  onChange: (value: string) => void
}) {
  const fallback = !options.some((o) => o.value === value) && <option value={value}>{fallbackLabel}</option>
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
        {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
        {fallbackLast && fallback}
      </select>
    </div>
  )
}
