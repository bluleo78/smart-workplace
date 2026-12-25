// 「HTML 문서」 편집 잠금(WP-1308) 상수·판정 — 진입 번들이 노트 편집기 스택을 끌지 않도록(WP-2809) 의존 없이 따로 둔다.
// wikiHtmlDocument.ts 는 다운로드·가져오기 등 무거운 모듈을 import 하므로, 잠금을 쓰는 곳(useWikiStream 등)은 여기서 가져온다.
// 타입 외에는 아무것도 import 하지 않는다 — src/entryBundle.test.ts 가 진입 번들 쪽을 지킨다.
import type { WikiHtmlLockStatus, WikiRole } from '@/types/wiki'

/** 잠금 없음 — 풀림 이벤트·내가 푼 뒤 잠금 캐시에 넣는다. */
export const UNLOCKED_HTML_LOCK: WikiHtmlLockStatus = {
  locked: false,
  mine: false,
  holderId: null,
  holderName: null,
  acquiredAt: null,
  expiresAt: null,
  canForceRelease: false,
}

/**
 * 잠금 상태의 mine·canForceRelease 를 내 id·스페이스 역할로 다시 가린다 — SSE(wiki.page.lock)는 쥔 사람만 싣고(받는 사람마다 다르다),
 * 서버 응답과 같은 규칙(mine = 내가 쥠, 강제 풀기 = 남의 잠금을 보는 스페이스 소유자)이라 어느 쪽에서 온 캐시든 같게 보인다.
 */
export function deriveHtmlLock(s: WikiHtmlLockStatus, userId: number | undefined, role: WikiRole | undefined): WikiHtmlLockStatus {
  if (!s.locked) return s
  const mine = userId != null && s.holderId === userId
  return { ...s, mine, canForceRelease: !mine && role === 'OWNER' }
}

/** 잠금을 쥔 사람 이름 — 모르면 「다른 사람」. 띠·확인 창·토스트가 같이 쓴다. */
export function holderLabel(lock: Pick<WikiHtmlLockStatus, 'holderName'> | null | undefined): string {
  return lock?.holderName ?? '다른 사람'
}

/** 이 창의 편집이 잠금을 잃은 까닭 — 풀렸는지, 누가(다른 사람·내 다른 창) 가져갔는지. 편집 끝 안내와 잠금 상실 띠가 같이 쓴다. */
export function lockLossCause(lock: WikiHtmlLockStatus | null | undefined): string {
  if (!lock?.locked) return '편집 잠금이 풀려'
  return lock.mine ? '다른 창에서 편집을 시작해' : `${holderLabel(lock)} 님이 편집을 시작해`
}

/** 위 띠 문구 — 「○○ 님이 편집 중입니다 — 저장될 때까지 보기만 할 수 있습니다」. */
export function htmlLockBannerText(lock: Pick<WikiHtmlLockStatus, 'holderName'> | null | undefined): string {
  return `${holderLabel(lock)} 님이 편집 중입니다 — 저장될 때까지 보기만 할 수 있습니다`
}

/** 저장·취소 없이 편집이 끝났을 때 안내 끝 — 고치던 내용은 임시 저장본으로 남았다(남지 않은 입력이 있으면 끝내지 않는다, WP-3476). */
export const HTML_DRAFT_KEPT_TAIL = '고치던 내용은 다음에 「편집」을 누르면 이어서 고칠 수 있어요'

/** 두 시각 문자열이 같은 순간인지 — 서버 직렬화 모양(소수 자리·오프셋)이 달라도 같은 시각이면 같다. 둘 다 없으면 다르다. */
export function sameInstant(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null || b == null) return false
  return Date.parse(a) === Date.parse(b)
}

/** 잠금 상태가 그 편집 세션의 잠금인지 — 쥔 사람과 시작 시각이 같다(같은 사람이 다시 시작하면 시각이 바뀐다). */
export function isSameHtmlLock(lock: WikiHtmlLockStatus | undefined, s: Pick<WikiHtmlLockStatus, 'holderId' | 'acquiredAt'>): boolean {
  return lock?.locked === true && lock.holderId === s.holderId && sameInstant(lock.acquiredAt, s.acquiredAt)
}
