// 결재 앱 설정 › 「문서 번호」 묶음(WP-3192) — 결재 문서 번호의 접두를 정한다. 비우면 기본 접두를 쓴다.
// 서버 규칙(1~20자 영문·숫자·한글·하이픈)은 서버가 400 으로 막고, 그 메시지를 그대로 보인다.
import { useState } from 'react'

import { SettingsSection } from '@/components/layout/SettingsSection'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useApprovalSetting, useUpdateApprovalSetting } from '@/hooks/queries/useApprovalAdmin'
import { extractApiError } from '@/lib/api-error'

export function ApprovalDocPrefixSection() {
  const query = useApprovalSetting()
  const save = useUpdateApprovalSetting()
  // 사용자가 고친 값 — null 이면 서버 값을 그대로 보인다(저장 뒤 서버 값으로 되돌아와 편집 중 덮어쓰기도 없다).
  const [edited, setEdited] = useState<string | null>(null)
  const setting = query.data
  const value = edited ?? setting?.docPrefix ?? ''
  const trimmed = value.trim()
  const error = save.isError ? extractApiError(save.error, '문서 번호 접두를 저장하지 못했습니다.') : null
  // 서버 effectivePrefix 는 설정값이 있으면 그 값이라, 설정값이 없을 때(docPrefix == null)만 「기본 접두」로 쓸 수 있다.
  const defaultPrefix = setting && setting.docPrefix == null ? setting.effectivePrefix : undefined
  // 미리 보기 — 입력값이 있으면 그 값, 비웠으면 기본 접두를 아는 때만(설정값이 있을 때 비우면 보이지 않는다).
  const shown = trimmed || defaultPrefix || ''

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    // 빈 값은 null — 기본 접두로 되돌린다.
    save.mutate({ docPrefix: trimmed === '' ? null : trimmed }, { onSuccess: () => setEdited(null) })
  }

  return (
    <SettingsSection
      data-help="approval-app"
      title="문서 번호"
      description="결재 문서 번호 앞에 붙는 말입니다. 영문·숫자·한글·하이픈, 20자까지."
      data-testid="approval-doc-prefix-section"
    >
      {query.isError && !setting && (
        <LoadErrorState variant="inline" title="문서 번호 접두를 불러오지 못했습니다" queries={[query]} testId="approval-doc-prefix-error" />
      )}
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="문서 번호 접두"
          maxLength={20}
          value={value}
          placeholder={defaultPrefix}
          onChange={(e) => {
            setEdited(e.target.value)
            if (save.isError) save.reset()
          }}
          className="w-48"
          disabled={!setting}
        />
        <Button type="submit" disabled={!setting || save.isPending}>저장</Button>
      </form>
      {trimmed === '' && setting && (
        <p className="text-sm text-muted-foreground">
          {defaultPrefix != null
            ? <>비워 두면 기본 접두(<span>{defaultPrefix}</span>)를 씁니다.</>
            : '비우고 저장하면 기본 접두(회사 주소 이름 또는 DOC)로 돌아갑니다.'}
        </p>
      )}
      {shown && (
        <p className="text-sm" data-testid="approval-doc-prefix-preview">
          미리 보기 {shown}-{new Date().getFullYear()}-1
        </p>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </SettingsSection>
  )
}
