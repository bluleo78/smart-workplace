// ADMIN — 「AI 정책」 화면(WP-3368). 워크스페이스 전체에 거는 AI 허용 설정을 모은다(지금은 AI 비서 웹 검색 하나).
// 에이전트 화면 위에 있던 절을 옮겼다 — 에이전트 한 명의 설정이 아니라 구성원 모두에게 거는 정책이라서다.

import { SettingsPage } from '@/components/layout/SettingsPage';

import { WorkspaceAiSettingsSection } from './components/WorkspaceAiSettingsSection';

export default function AiPolicyPage() {
  return (
    <SettingsPage title="AI 정책" width="form" help={{ id: 'ai-policy', name: 'AI 정책' }}>
      <WorkspaceAiSettingsSection />
    </SettingsPage>
  );
}
