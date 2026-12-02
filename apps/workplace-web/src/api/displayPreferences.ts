// WP-2269 화면 설정(본문 글자 크기) 엔드포인트. 실패 토스트는 호출 훅이 정한다.
import type { DisplayPreferences } from '../types/displayPreferences';
import { client } from './client';

/** 본인 화면 설정 조회. */
export async function getDisplayPreferences(): Promise<DisplayPreferences> {
  const { data } = await client.get<DisplayPreferences>('/users/me/display-preferences');
  return data;
}

/** 본인 화면 설정 저장 — 저장 뒤 현재 값을 돌려받는다. */
export async function updateDisplayPreferences(body: DisplayPreferences): Promise<DisplayPreferences> {
  const { data } = await client.put<DisplayPreferences>('/users/me/display-preferences', body);
  return data;
}
