// 결재 양식 편집 › 「입력 칸」 편집기(WP-3192) — 칸 8종을 더하고 위·아래로 옮기고 지운다.
// 칸 key 는 화면에 보이지 않는다(새 칸은 nextFieldKey, 기존 칸은 그대로) — 사용자는 이름·종류·필수·도움말·선택지만 만진다.
import { Plus } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { changeFieldType, FIELD_TYPE_LABELS, moveItem, newField, replaceAt } from '@/lib/approvalFormDraft'
import type { ApprovalFieldType, ApprovalFormField } from '@/types/approval'

import { nativeSelectClass, RowActions } from './approvalEditorParts'

/** 서버 상한 — 칸은 50개까지. */
const MAX_FIELDS = 50

/** 종류 선택에 보이는 순서. */
const TYPES = Object.keys(FIELD_TYPE_LABELS) as ApprovalFieldType[]

interface Props {
  fields: ApprovalFormField[]
  onChange: (fields: ApprovalFormField[]) => void
}

export function ApprovalFieldsEditor({ fields, onChange }: Props) {
  /** index 칸만 바꾼 새 배열을 올린다. */
  const patch = (index: number, next: ApprovalFormField) => onChange(replaceAt(fields, index, next))

  return (
    <div className="space-y-3" data-testid="approval-fields-editor">
      {fields.length === 0 && <p className="text-sm text-muted-foreground">입력 칸이 없습니다. 본문만 쓰는 양식이면 그대로 두세요.</p>}
      {fields.map((f, i) => {
        const n = i + 1
        return (
          <div key={f.key} className="space-y-2 rounded-md border p-3" data-testid={`approval-field-${i}`}>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label={`${n}번째 칸 이름`}
                placeholder="칸 이름"
                maxLength={50}
                value={f.label}
                onChange={(e) => patch(i, { ...f, label: e.target.value })}
                className="min-w-40 flex-1"
              />
              <select
                aria-label={`${n}번째 칸 종류`}
                className={nativeSelectClass}
                value={f.type}
                onChange={(e) => patch(i, changeFieldType(f, e.target.value as ApprovalFieldType))}
              >
                {TYPES.map((t) => (
                  <option key={t} value={t}>{FIELD_TYPE_LABELS[t]}</option>
                ))}
              </select>
              <label className="flex items-center gap-1.5 text-sm">
                <Checkbox
                  aria-label={`${n}번째 칸 필수`}
                  checked={f.required}
                  onCheckedChange={(v) => patch(i, { ...f, required: v === true })}
                />
                필수
              </label>
              <RowActions
                label={`${n}번째 칸`}
                isFirst={i === 0}
                isLast={i === fields.length - 1}
                onMove={(d) => onChange(moveItem(fields, i, d))}
                onRemove={() => onChange(fields.filter((_, j) => j !== i))}
              />
            </div>
            <Input
              aria-label={`${n}번째 칸 도움말`}
              placeholder="도움말(선택)"
              maxLength={200}
              value={f.help}
              onChange={(e) => patch(i, { ...f, help: e.target.value })}
            />
            {f.type === 'SELECT' && (
              <Textarea
                aria-label={`${n}번째 칸 선택지`}
                placeholder="선택지를 한 줄에 하나씩"
                rows={3}
                value={f.options.join('\n')}
                // 줄바꿈으로 나눈다 — 빈 줄은 저장할 때 걸러진다(입력 중 Enter 가 사라지지 않게 여기서는 두 배열로 그대로 둔다).
                onChange={(e) => patch(i, { ...f, options: e.target.value.split('\n') })}
              />
            )}
          </div>
        )
      })}
      <Button type="button" variant="outline" disabled={fields.length >= MAX_FIELDS} onClick={() => onChange([...fields, newField(fields)])}>
        <Plus className="h-4 w-4" />
        칸 추가
      </Button>
    </div>
  )
}
