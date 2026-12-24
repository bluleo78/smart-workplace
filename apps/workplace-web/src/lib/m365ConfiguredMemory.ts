// 서버에 Microsoft 앱 설정이 없었는지를 이 브라우저에 기억한다(WP-3421).
// 드라이브 사이드바는 응답 전에도 「Microsoft 365」 제목을 먼저 그리는데, 설정이 없는 서버에서는 그 제목이 들어올 때마다 떴다 사라진다.
// 앱 설정은 서버 전체 설정이라(M365GraphProperties.isConfigured) 사용자별이 아닌 브라우저 단위 키를 쓴다.
import { readStored, writeStored } from './storageWithFallback'

const KEY = 'drive.m365.unconfigured'

/** 지난 조회에서 미설정이었는지. */
export function readM365Unconfigured(): boolean {
  return readStored(KEY) === '1'
}

/** 조회 결과를 기억한다 — 설정돼 있으면 지운다. */
export function writeM365Unconfigured(unconfigured: boolean): void {
  writeStored(KEY, unconfigured ? '1' : null)
}
