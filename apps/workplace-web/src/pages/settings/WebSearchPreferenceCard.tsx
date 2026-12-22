// 설정 › AI 비서 「웹 검색」 카드(WP-3175) — 구성원이 AI 비서의 웹 검색을 켜고 끈다(기본 꺼짐).
// 관리자가 허용하지 않으면 저장된 값이 켜져 있어도 꺼진 채 잠기고 사유를 보인다 — 다시 허용되면 켜 둔 값이 그대로 돌아온다.
// 저장은 webSearchEnabled 만 보낸다(부분 저장) — 추천 질문·메모리 스위치와 서로의 값을 덮지 않는다.
import { useId } from 'react';

import { BusySwitch } from '@/components/BusySwitch';
import { SettingsSection, SettingsToggleRow } from '@/components/layout/SettingsSection';
import { useAiPreferences, useUpdateAiPreferences } from '@/hooks/queries/useAiPreferences';

export function WebSearchPreferenceCard() {
  const prefs = useAiPreferences();
  const update = useUpdateAiPreferences();
  const lockedId = useId();
  // 응답 전에는 허용으로 보아 사유 문구가 깜빡이지 않게 한다(스위치는 disabled).
  const allowed = prefs.data?.webSearchAllowed ?? true;
  const checked = allowed && (prefs.data?.webSearchEnabled ?? false);
  return (
    <SettingsSection
      data-help="assistant.web-search"
      data-testid="ai-web-search-card"
      title="웹 검색"
      description="켜면 AI 비서가 업무 자료로 답할 수 없는 바깥 정보를 웹에서 찾습니다. 검색어는 바깥 검색 서비스로 보내집니다."
    >
      <SettingsToggleRow
        label="웹 검색 사용"
        description={
          allowed ? undefined : (
            <span id={lockedId} data-testid="ai-web-search-locked">
              관리자가 허용하지 않음
            </span>
          )
        }
        control={
          <BusySwitch
            data-testid="ai-web-search-toggle"
            checked={checked}
            disabled={!prefs.isSuccess}
            // 막힌 사유를 읽히게 초점은 남기고 바꾸기만 무시한다.
            locked={!allowed}
            busy={update.isPending}
            aria-describedby={allowed ? undefined : lockedId}
            onCheckedChange={(v) => update.mutate({ webSearchEnabled: v })}
            aria-label="웹 검색 사용"
          />
        }
      />
    </SettingsSection>
  );
}
