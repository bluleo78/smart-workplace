// apps/workplace-web/src/pages/settings/AssistantSettingsPage.tsx
// 설정 > 개인 > AI 비서 — 개인 Claude OAuth 토큰/모델/생각 깊이(맨 위) + 추천 질문 켜기/끄기(WP-139) + 메모리(WP-55).
import { SettingsPage } from '@/components/layout/SettingsPage'
import { PersonalAssistantSection } from '@/pages/profile/PersonalAssistantSection'
import { AiMemoryCard } from '@/pages/settings/AiMemoryCard'
import { SuggestionPreferenceCard } from '@/pages/settings/SuggestionPreferenceCard'
import { WebSearchPreferenceCard } from '@/pages/settings/WebSearchPreferenceCard'

export default function AssistantSettingsPage() {
  return (
    <SettingsPage title="AI 비서" width="form" help={{ id: 'assistant', name: 'AI 비서' }}>
      <PersonalAssistantSection />
      <SuggestionPreferenceCard />
      <WebSearchPreferenceCard />
      <AiMemoryCard />
    </SettingsPage>
  )
}
