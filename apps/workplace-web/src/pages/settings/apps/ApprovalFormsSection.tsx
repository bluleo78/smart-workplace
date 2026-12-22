// 결재 앱 설정 › 「결재 양식」 묶음(WP-3192) — 양식 목록, 사용 여부 스위치, 새 양식·고치기 링크.
// 스위치는 PUT 에 { name, version, enabled } 만 보낸다 — 서버가 빠진 값은 그대로 두므로 칸·결재선을 다시 보낼 필요가 없다.
// 낡은 version 이면 서버가 409 — 안내 토스트 뒤 목록을 다시 읽어 스위치가 서버 값으로 돌아가게 한다.
import { Plus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import { SettingsSection } from '@/components/layout/SettingsSection'
import { LoadErrorState } from '@/components/LoadErrorState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { handleApprovalConflict, useAdminApprovalForms, useUpdateApprovalForm } from '@/hooks/queries/useApprovalAdmin'
import { extractApiError } from '@/lib/api-error'
import type { ApprovalForm } from '@/types/approval'

export function ApprovalFormsSection() {
  const query = useAdminApprovalForms()
  const update = useUpdateApprovalForm()
  const forms = query.data ?? []

  /** 사용 여부 바꾸기 — 409 면 다른 관리자가 먼저 고친 것이라 목록을 다시 읽는다. */
  const toggle = (f: ApprovalForm, enabled: boolean) => {
    update.mutate(
      { id: f.id, req: { name: f.name, version: f.version, enabled } },
      {
        onError: (err) => {
          if (handleApprovalConflict(err, () => query.refetch())) return
          toast.error(extractApiError(err, '사용 여부를 바꾸지 못했습니다.'))
        },
      },
    )
  }

  return (
    <SettingsSection
      data-help="approval-app"
      title="결재 양식"
      description="기안할 때 고르는 양식입니다. 사용을 끄면 새 기안 목록에서 빠지고, 이미 올린 문서는 그대로 남습니다."
      data-testid="approval-forms-section"
    >
      <div className="flex justify-end">
        <Button asChild>
          <Link to="/settings/apps/approval/forms/new">
            <Plus className="h-4 w-4" />
            새 양식
          </Link>
        </Button>
      </div>

      {query.isPending && <p className="text-sm text-muted-foreground">불러오는 중…</p>}
      {query.isError && !query.data && (
        <LoadErrorState variant="inline" title="결재 양식을 불러오지 못했습니다" queries={[query]} testId="approval-forms-error" />
      )}
      {query.data && forms.length === 0 && <p className="text-sm text-muted-foreground">양식이 없습니다.</p>}
      {forms.length > 0 && (
        <ul className="divide-y rounded-md border">
          {forms.map((f) => (
            <li key={f.id} className="flex items-center gap-3 px-3 py-2 text-sm" data-testid={`approval-form-row-${f.id}`}>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Link to={`/settings/apps/approval/forms/${f.id}`} className="font-medium hover:underline">
                    {f.name}
                  </Link>
                  {f.builtInCode && <Badge variant="outline">기본</Badge>}
                </div>
                <p className="text-xs text-muted-foreground">칸 {f.fields.length}개</p>
              </div>
              <Switch
                checked={f.enabled}
                disabled={update.isPending}
                onCheckedChange={(v) => toggle(f, v)}
                aria-label={`${f.name} 사용`}
                data-testid={`approval-form-enabled-${f.id}`}
              />
            </li>
          ))}
        </ul>
      )}
    </SettingsSection>
  )
}
