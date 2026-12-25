/**
 * 접두사가 같은 localStorage 키를 모두 지운다 — 로그아웃 때 사용자별 초안 정리(WP-699)에 쓴다.
 * 저장소 접근이 throw 하는 환경(프라이빗 모드·사이트 데이터 차단)에서는 조용히 넘어간다.
 */
export function removeLocalStorageByPrefix(prefix: string): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k?.startsWith(prefix)) keys.push(k);
    }
    keys.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // 무시.
  }
}
