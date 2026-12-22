// 설정 › 앱 설정 › 결재(WP-3192) — 결재 양식 목록·사용 여부와 문서 번호 접두를 관리자가 고치는 화면.
// 양식 만들기·고치기는 /settings/apps/approval/forms/* 편집 화면이 맡고, 여기서는 목록과 접두만 다룬다.
import { SettingsPage } from '@/components/layout/SettingsPage'

import { ApprovalDocPrefixSection } from './ApprovalDocPrefixSection'
import { ApprovalFormsSection } from './ApprovalFormsSection'

export default function ApprovalAppSettingsPage() {
  return (
    <SettingsPage title="결재" width="form" help={{ id: 'approval-app', name: '결재' }} data-testid="approval-app-settings-page">
      <ApprovalFormsSection />
      <ApprovalDocPrefixSection />
    </SettingsPage>
  )
}
