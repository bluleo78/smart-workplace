// 설정 > 개인 > 화면(WP-2269) — 화면 표시 개인 설정. 지금은 본문 글자 크기 하나.
import { SettingsPage } from '@/components/layout/SettingsPage'

import { BodyFontSizeCard } from './BodyFontSizeCard'

export default function DisplaySettingsPage() {
  return (
    <SettingsPage title="화면" width="form" data-testid="display-settings-page">
      <BodyFontSizeCard />
    </SettingsPage>
  )
}
