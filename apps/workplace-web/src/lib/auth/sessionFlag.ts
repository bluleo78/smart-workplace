import { safeLocalStorage } from '../safeLocalStorage';

/**
 * 로그인 흔적(세션 표시) localStorage 키 — 로그인·로그아웃·refresh 거절 때 쓰고 지우며,
 * 첫 청크 미리 받기가 로그인 화면으로 갈 사람을 걸러내려고 읽는다(WP-2021). 읽고 쓰는 모든 곳이 이 상수를 쓴다.
 */
export const AUTH_FLAG_KEY = 'hasSession';

/** 로그인 흔적이 있는지 — 토큰은 갱신이 잠깐 실패해도 비지만 흔적은 로그아웃·갱신 거절 때만 지워진다. 저장소를 읽지 못하면 없음으로 본다. */
export function hasSessionFlag(): boolean {
  try {
    return !!safeLocalStorage()?.getItem(AUTH_FLAG_KEY);
  } catch {
    return false;
  }
}
