// WP-3175 관리자 워크스페이스 AI 설정 쿼리 — AI 정책 화면의 「AI 비서 웹 검색」 절이 쓴다(WP-3368 에서 에이전트 화면에서 옮김).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { getWorkspaceAiSettings, updateWorkspaceAiSettings } from '../../api/workspaceAiSettings';
import { handleApiError } from '../../lib/api-error';
import type { WorkspaceAiSettings } from '../../types/aiSuggestions';
import { aiPreferenceKeys } from './useAiPreferences';

export const workspaceAiSettingsKey = ['workspaceAiSettings'] as const;

/** 허용 값 조회 — 관리자 전용 API 라 enabled 로 관리자일 때만 부른다. */
export function useWorkspaceAiSettings(enabled: boolean) {
  return useQuery({ queryKey: workspaceAiSettingsKey, queryFn: getWorkspaceAiSettings, enabled });
}

/** 저장 — 응답(저장된 값)으로 캐시를 바로 바꾼다. */
export function useUpdateWorkspaceAiSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: WorkspaceAiSettings) => updateWorkspaceAiSettings(body),
    onSuccess: (data) => {
      qc.setQueryData<WorkspaceAiSettings>(workspaceAiSettingsKey, data);
      // WP-3175: 관리자 자신의 개인 설정 응답(webSearchAllowed)도 바뀌므로 다시 받게 한다.
      void qc.invalidateQueries({ queryKey: aiPreferenceKeys.all });
    },
    onError: (e) => handleApiError(e, 'AI 비서 웹 검색 설정 저장에 실패했습니다'),
  });
}
