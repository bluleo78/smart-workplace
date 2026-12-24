// 설정 › 에이전트 › 설정 탭의 「AI 비서 웹 검색」 절(WP-3175, 「AI 정책」 화면에서 옮김 WP-3397) — 관리자가 구성원의 웹 검색 사용을 허용할지 정한다(기본 허용).
// 관리자 API 는 관리자만 부를 수 있으므로 관리자가 아니면 그리지도, 부르지도 않는다.
import { BusySwitch } from '@/components/BusySwitch';
import { SettingsSection, SettingsToggleRow } from '@/components/layout/SettingsSection';
import { LoadErrorState } from '@/components/LoadErrorState';
import { useUpdateWorkspaceAiSettings, useWorkspaceAiSettings } from '@/hooks/queries/useWorkspaceAiSettings';
import { useAuth } from '@/hooks/useAuth';

export function WorkspaceAiSettingsSection() {
  const { isAdmin } = useAuth();
  const settings = useWorkspaceAiSettings(isAdmin);
  const update = useUpdateWorkspaceAiSettings();
  if (!isAdmin) return null;
  // 값을 한 번도 못 받은 동안(로딩·최초 실패)에는 스위치를 그리지 않는다 — 실제 값을 모른 채 「켜짐」으로 보이면 관리자가 오판한다.
  // 이미 받은 값(settings.data)이 있으면 재조회가 실패해도 그 값으로 스위치를 계속 보인다. 실패는 다시 시도로, 로딩은 자리표시 문구로 구분한다.
  const renderBody = () => {
    if (settings.data) {
      return (
        <SettingsToggleRow
          label="웹 검색 허용"
          control={
            <BusySwitch
              data-testid="workspace-ai-web-search-toggle"
              checked={settings.data.webSearchAllowed}
              busy={update.isPending}
              onCheckedChange={(v) => update.mutate({ webSearchAllowed: v })}
              aria-label="웹 검색 허용"
            />
          }
        />
      );
    }
    if (settings.isError) {
      return (
        <LoadErrorState variant="inline" title="AI 비서 웹 검색 설정을 불러오지 못했습니다" error={settings.error} queries={[settings]} testId="workspace-ai-settings-error" />
      );
    }
    return (
      <p className="px-4 py-3 text-sm text-muted-foreground" role="status">
        불러오는 중…
      </p>
    );
  };

  return (
    <SettingsSection data-help="agents.settings.web-search" data-testid="workspace-ai-settings" title="AI 비서 웹 검색" description="끄면 구성원이 AI 비서의 웹 검색을 켤 수 없습니다.">
      {renderBody()}
    </SettingsSection>
  );
}
