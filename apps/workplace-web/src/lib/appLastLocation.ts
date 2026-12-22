// WP-3153: 앱 레일 「마지막 위치 복원」 — 주소를 복원용 주소로 정규화하고, 사용자·워크스페이스별 localStorage 에 읽고 쓴다.
// 일시적인 상태(이슈 상세·메일 본문·미리보기 등)는 버리고 사이드바 선택 단위까지만 남겨, 다시 열었을 때 안정적으로 열리게 한다.
import { readStored, writeStored } from './storageWithFallback'
import { type StorageOwner,userScopedKey } from './userScopedKey'

/** 마지막 위치를 기억하는 앱 — 작업 관리·대화·메일·드라이브. */
export type LastLocationApp = 'work' | 'chat' | 'mail' | 'drive'

/** 레일 아이콘의 href → 앱. 복원 대상이 아니면 null. */
export function lastLocationAppForRailHref(href: string): LastLocationApp | null {
  switch (href) {
    case '/projects':
      return 'work'
    case '/chat':
      return 'chat'
    case '/mail':
      return 'mail'
    case '/drive':
      return 'drive'
    default:
      return null
  }
}

/** 양의 정수 id 인가(채널·DM·메일 계정·드라이브 공간·folderId). */
function isPositiveInt(s: string | undefined): s is string {
  return s !== undefined && /^[1-9][0-9]*$/.test(s)
}

/** 검색어 중 허용 키만 원래 순서대로 남긴 문자열('?a=b' 또는 ''). */
function keepParams(search: string, allowed: readonly string[], valid?: (k: string, v: string) => boolean): string {
  const kept = new URLSearchParams()
  new URLSearchParams(search).forEach((value, key) => {
    if (allowed.includes(key) && (!valid || valid(key, value))) kept.append(key, value)
  })
  const s = kept.toString()
  return s ? `?${s}` : ''
}

// 프로젝트 하위에서 그 탭 자체를 복원하는 구간
const PROJECT_TABS = new Set(['issues', 'overview', 'notes', 'timeline', 'cycles', 'workflow', 'versions'])
const MAIL_PARAMS = ['category', 'folder', 'tab', 'box', 'flagged', 'needsReply', 'unread'] as const
const DRIVE_FLAT = new Set(['recent', 'starred', 'shared', 'attachments'])

/**
 * 지금 주소에서 기록할 복원 주소를 구한다. 기록하지 않는 주소(리다이렉트용 첫 화면·새로 만들기·다른 앱)는 null.
 * 끝의 '/' 는 무시한다.
 */
export function restorableLocation(
  pathname: string,
  search: string,
): { app: LastLocationApp; path: string } | null {
  const seg = pathname.split('/').filter((s) => s !== '')
  const [head, a, b, c, d, e] = seg
  const work = (path: string) => ({ app: 'work' as const, path })
  const chat = (path: string) => ({ app: 'chat' as const, path })
  const drive = (path: string) => ({ app: 'drive' as const, path })

  switch (head) {
    case 'projects': {
      if (seg.length === 1) return work('/projects')
      // 프로젝트 키 + (탭 이름이면 그 탭, 아니면 프로젝트 첫 화면)
      if (seg.length >= 3 && PROJECT_TABS.has(b) && (seg.length === 3 || b === 'notes')) {
        return work(`/projects/${a}/${b}`)
      }
      return work(`/projects/${a}`)
    }
    case 'issues':
      return seg.length === 1 ? work('/issues') : null
    case 'me':
      if (a === 'tasks' && b && seg.length === 3) return work(`/me/tasks/${b}`)
      if (a === 'ai-tasks' && seg.length === 2) return work('/me/ai-tasks')
      return null
    case 'chat': {
      if (seg.length === 1) return chat('/chat')
      if ((a === 'channels' || a === 'dms') && isPositiveInt(b)) return chat(`/chat/${a}/${b}`)
      if (a === 'threads' && b === 'inbox' && seg.length === 3) return chat('/chat/threads/inbox')
      return null
    }
    case 'mail':
      if (seg.length === 2 && isPositiveInt(a)) return { app: 'mail', path: `/mail/${a}${keepParams(search, MAIL_PARAMS)}` }
      return null
    case 'drive': {
      if (a === 'spaces' && isPositiveInt(b) && seg.length === 3) {
        const q = keepParams(search, ['folderId'], (_k, v) => isPositiveInt(v))
        return drive(`/drive/spaces/${b}${q}`)
      }
      if (seg.length === 2 && DRIVE_FLAT.has(a)) return drive(`/drive/${a}`)
      // 공유 링크(/drive/shared/:id)는 사이드바 단위(/drive/shared)로 기록한다 — 해지된 링크가 레일을 누를 때마다 오류 화면을 열지 않게.
      if (a === 'shared' && b && seg.length === 3) return drive('/drive/shared')
      if (a === 'm365' && b === 'drives' && c) {
        if (seg.length === 4) return drive(`/drive/m365/drives/${c}`)
        if (seg.length === 6 && d === 'items' && e) return drive(`/drive/m365/drives/${c}/items/${e}`)
      }
      return null
    }
    default:
      return null
  }
}

/** 경로를 pathname 과 search('?...' 또는 '')로 나눈다 — 저장한 복원 주소를 다시 해석할 때 쓴다. */
export function splitPath(path: string): { pathname: string; search: string } {
  const q = path.indexOf('?')
  return q < 0 ? { pathname: path, search: '' } : { pathname: path.slice(0, q), search: path.slice(q) }
}

/** 앱별 저장 키. */
function storageKey(app: LastLocationApp, owner: StorageOwner): string {
  return userScopedKey(`app.lastLocation.${app}`, owner)
}

/**
 * 저장한 마지막 위치. 저장값을 다시 정규화해 같은 앱·같은 모양일 때만 돌려준다 —
 * 손상되었거나 외부에서 바뀐 값(예: javascript: 주소)으로 이동하지 않게 하는 방어.
 */
export function readAppLastLocation(app: LastLocationApp, owner: StorageOwner): string | null {
  const raw = readStored(storageKey(app, owner))
  if (!raw || !raw.startsWith('/')) return null
  const { pathname, search } = splitPath(raw)
  const normalized = restorableLocation(pathname, search)
  if (!normalized || normalized.app !== app || normalized.path !== raw) return null
  return raw
}

/** 마지막 위치를 저장한다. 이미 같은 값이면 쓰지 않는다 — 주소가 바뀔 때마다 불려 같은 값 쓰기가 잦다. */
export function writeAppLastLocation(app: LastLocationApp, owner: StorageOwner, path: string): void {
  const key = storageKey(app, owner)
  if (readStored(key) === path) return
  writeStored(key, path)
}

/** 마지막 위치를 지운다(저장한 곳이 사라졌을 때). */
export function clearAppLastLocation(app: LastLocationApp, owner: StorageOwner): void {
  writeStored(storageKey(app, owner), null)
}
