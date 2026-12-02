// WP-2269 개인 화면 설정(본문 글자 크기) 쿼리 — 전역 적용기와 설정 화면이 같은 캐시를 본다.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';

import { getDisplayPreferences, updateDisplayPreferences } from '../../api/displayPreferences';
import { handleApiError } from '../../lib/api-error';
import type { DisplayPreferences } from '../../types/displayPreferences';
import { useAuth } from '../useAuth';

/** 키에 사용자 id 를 넣는다 — 로그아웃이 캐시를 비우지 않아 다른 계정이 이전 사용자 값을 보지 않게. */
export const displayPreferenceKeys = {
  me: (userId: number | null | undefined) => ['displayPreferences', 'me', userId ?? null] as const,
};

const UPDATE_DISPLAY_PREFERENCES_KEY = ['displayPreferences', 'update'] as const;

/** 본인 화면 설정 — 로그인 전에는 부르지 않는다(기본 크기로 그린다). */
export function useDisplayPreferences() {
  const { user } = useAuth();
  return useQuery({
    queryKey: displayPreferenceKeys.me(user?.id),
    queryFn: getDisplayPreferences,
    // 이 값은 이 클라이언트만 쓴다 — 저장 때 캐시를 직접 갱신하므로 다시 받기는 새로고침(재로드)이면 충분하다.
    staleTime: Infinity,
    enabled: user != null,
  });
}

/**
 * 저장 — 고르는 즉시 낙관적으로 캐시를 바꿔 글자가 바로 바뀐다(useUpdateMailSettings 와 같은 방식).
 * 빠르게 여러 번 고르면 응답이 엇갈리므로 같은 scope 로 차례로 보낸다.
 * 끝나면(성공이든 실패든) 진행 중인 저장이 이것 하나일 때만 서버 값을 다시 받는다 — 서버 값이 이긴다.
 * 마지막 저장이 실패하면 서버에 저장된 것으로 아는 마지막 값으로 먼저 되돌린다 — 다시 받기까지 실패해도 저장 안 된 값이 남지 않게.
 * 뒤에 고른 저장이 아직 남아 있으면 앞 저장의 실패는 되돌리지도 알리지도 않는다 — 뒤 저장의 낙관 값이 튀지 않게(리뷰 후속).
 * 그 뒤 다시 받기가 성공하면 서버에 저장된 값으로 맞춘다.
 */
export function useUpdateDisplayPreferences() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const key = displayPreferenceKeys.me(user?.id);
  // 서버에 저장된 것으로 아는 마지막 값 — 연속 저장이 모두 실패하면 이 값으로 되돌린다(리뷰 후속).
  // 저장 하나하나의 previous 는 앞 저장의 낙관 값일 수 있어, 그것으로 되돌리면 저장된 적 없는 값이 남는다.
  const confirmed = useRef<DisplayPreferences | undefined>(undefined);
  const isOnlySave = () => qc.isMutating({ mutationKey: UPDATE_DISPLAY_PREFERENCES_KEY }) === 1;
  return useMutation({
    mutationKey: UPDATE_DISPLAY_PREFERENCES_KEY,
    scope: { id: 'display-preferences' },
    mutationFn: (body: DisplayPreferences) => updateDisplayPreferences(body),
    onMutate: async (body) => {
      // 진행 중인 재조회를 취소한다 — 저장 전 값으로 늦게 도착한 GET 이 고른 값을 덮지 않게.
      await qc.cancelQueries({ queryKey: key });
      // 연속 저장의 첫 저장이면 지금 캐시 값이 서버에 저장된 값이다 — 되돌릴 기준으로 적어 둔다.
      if (isOnlySave()) confirmed.current = qc.getQueryData<DisplayPreferences>(key);
      qc.setQueryData<DisplayPreferences>(key, body);
    },
    onSuccess: (_res, body) => {
      // 저장된 값이 새 기준이다 — 뒤 저장이 실패하면 이 값으로 돌아온다.
      confirmed.current = body;
    },
    onError: (e) => {
      // 뒤 저장이 남아 있으면 되돌리지도 알리지도 않는다 — 결과는 마지막 저장이 정한다(앞 실패 토스트가 저장된 뒤 값과 어긋나지 않게).
      if (!isOnlySave()) return;
      // 마지막 저장이 실패하면 서버에 저장된 것으로 아는 값으로 되돌린다(기준이 없었으면 건드리지 않는다).
      if (confirmed.current !== undefined) qc.setQueryData<DisplayPreferences>(key, confirmed.current);
      handleApiError(e, '글자 크기를 저장하지 못했어요');
    },
    onSettled: () => {
      // 마지막 저장이 끝났을 때만 다시 받는다 — 앞 저장의 늦은 끝남이 뒤 낙관적 값을 덮지 않게.
      if (isOnlySave()) void qc.invalidateQueries({ queryKey: key });
    },
  });
}
