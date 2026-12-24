// Microsoft 365 드라이브 순수 도우미(WP-2992) — 주소·문구·경로·오류 분류.
import { extractApiErrorCode } from '@/lib/api-error'
import { formatDateOnly, formatFileSize } from '@/lib/formatters'
import type {
  M365AccountLibraries,
  M365LibrariesResponse,
  M365Library,
  SharePointItem,
  SharePointPathSegment,
} from '@/types/m365Drive'

/** 뷰어 항목 키 접두어 — `m365:{항목 id}`. */
export const M365_VIEWER_KEY_PREFIX = 'm365:'

const BASE = '/drive/m365/drives'

/** 사이드바·화면에서 내 OneDrive 를 부르는 이름(WP-3354) — 서버가 준 드라이브 이름 대신 쓴다. */
export const MY_ONEDRIVE_NAME = '내 OneDrive'

/** 사이드바에서 들어올 때만 ?account 를 붙인다 — 링크 복사·채팅 주소에는 쓰지 않는다. */
function accountQuery(accountId?: number | null): string {
  return accountId == null ? '' : `?account=${accountId}`
}

/** 라이브러리 루트 주소. */
export function m365LibraryPath(driveId: string, accountId?: number | null): string {
  return `${BASE}/${encodeURIComponent(driveId)}${accountQuery(accountId)}`
}

/** 폴더 주소. */
export function m365FolderPath(driveId: string, itemId: string, accountId?: number | null): string {
  return `${BASE}/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}${accountQuery(accountId)}`
}

/** 파일 링크 주소 — 공유용이라 account 를 두지 않는다. */
export function m365FilePath(driveId: string, itemId: string): string {
  return `${BASE}/${encodeURIComponent(driveId)}/files/${encodeURIComponent(itemId)}`
}

/** 사이드바 라이브러리 줄 이름 — 하나면 팀·사이트 이름, 둘 이상이면 「팀 · 라이브러리」. */
export function m365LibraryLabel(ownerName: string, library: M365Library, libraryCount: number): string {
  return libraryCount <= 1 ? ownerName : `${ownerName} · ${library.name}`
}

/** 폴더 목록이 1000개에서 잘렸을 때의 안내 — 화면 목록과 폴더 고르기 창이 함께 쓴다. */
export function m365TruncatedNotice(service: 'OneDrive' | 'SharePoint'): string {
  return `항목이 많아 1000개까지만 보입니다 — 나머지는 ${service} 에서 보세요`
}

/** 라이브러리 묶음 하나(WP-3357) — 사이드바 줄과 복사 창의 선택지가 같이 쓴다. */
export interface M365LibraryGroup {
  label: string
  libraries: { driveId: string; name: string; kind: 'onedrive' | 'team' | 'site' }[]
}

/**
 * 한 계정의 라이브러리 묶음 — 내 OneDrive·팀·사이트 순. 겹치면 앞 것만 둔다: 속한 팀의 사이트를 팔로우하면 같은 라이브러리가 양쪽에
 * 오고, 내 OneDrive 가 사이트 라이브러리로도 올 수 있다. 빠진 라이브러리도 이름 규칙의 개수에는 센다. 빈 묶음은 뺀다.
 */
export function m365LibraryGroups(account: M365AccountLibraries | undefined): M365LibraryGroup[] {
  const seen = new Set<string>()
  const groups: M365LibraryGroup[] = []
  const add = (label: string, libraries: M365LibraryGroup['libraries']) => {
    const fresh = libraries.filter((l) => !seen.has(l.driveId) && seen.add(l.driveId))
    if (fresh.length > 0) groups.push({ label, libraries: fresh })
  }
  const owned = (owners: { name: string; libraries: M365Library[] }[], kind: 'team' | 'site') =>
    owners.flatMap((owner) =>
      owner.libraries.map((l) => ({ driveId: l.driveId, name: m365LibraryLabel(owner.name, l, owner.libraries.length), kind })),
    )
  if (account?.oneDrive) add('내 OneDrive', [{ driveId: account.oneDrive.driveId, name: MY_ONEDRIVE_NAME, kind: 'onedrive' }])
  add('팀', owned(account?.teams ?? [], 'team'))
  add('사이트', owned(account?.sites ?? [], 'site'))
  return groups
}

/**
 * 복사할 곳 후보(WP-3357) — 그 계정의 묶음. 지금 라이브러리가 후보에 없으면(팔로우하지 않은 곳을 링크로 연 경우) 맨 앞에 넣는다 —
 * 종류는 알 수 없어 site 로 둔다.
 */
export function m365CopyTargets(
  data: M365LibrariesResponse | undefined,
  accountId: number,
  current: { driveId: string; name: string },
): M365LibraryGroup[] {
  const groups = m365LibraryGroups(data?.accounts.find((a) => a.accountId === accountId))
  if (!groups.some((g) => g.libraries.some((l) => l.driveId === current.driveId))) {
    groups.unshift({ label: '지금 라이브러리', libraries: [{ ...current, kind: 'site' }] })
  }
  return groups
}

/** driveId 가 연결한 계정 중 하나의 내 OneDrive 인지(WP-3354). */
export function isMyOneDrive(data: M365LibrariesResponse | undefined, driveId: string): boolean {
  return data?.accounts.some((account) => account.oneDrive?.driveId === driveId) ?? false
}

/** 계정 하나의 팀·사이트에서 driveId 라이브러리를 찾는다 — 이름과 선택 표시가 같은 범위를 보게 함께 쓴다. */
function findOwnedLibrary(account: M365AccountLibraries, driveId: string): M365Library | undefined {
  return [...account.teams, ...account.sites].flatMap((owner) => owner.libraries).find((l) => l.driveId === driveId)
}

/**
 * driveId 로 라이브러리 이름을 모든 계정의 팀·사이트에서 찾는다 — 없으면 null.
 * 내 OneDrive 는 팔로우한 사이트에도 올 수 있어 먼저 가려 늘 같은 이름을 준다.
 */
export function m365LibraryName(data: M365LibrariesResponse | undefined, driveId: string): string | null {
  if (isMyOneDrive(data, driveId)) return MY_ONEDRIVE_NAME
  for (const account of data?.accounts ?? []) {
    const found = findOwnedLibrary(account, driveId)
    if (found) return found.name
  }
  return null
}

/**
 * 사이드바에서 선택 표시할 계정(WP-3343) — 같은 라이브러리가 여러 계정의 목록에 올 수 있어 줄 하나만 고른다.
 * 주소에 account 가 있으면 그 계정(목록에 없으면 어느 줄도 맞지 않는다), 없으면 목록에서 그 라이브러리가 있는 첫 계정.
 * 서버는 목록을 보지 않고 계정을 차례로 시도해 처음 읽힌 계정을 쓴다 — 보통 같지만 다를 수 있다.
 */
export function m365SelectedAccountId(
  data: M365LibrariesResponse | undefined,
  driveId: string,
  account: number | null,
): number | null {
  if (account != null) return account
  const found = data?.accounts.find(
    (a) => a.oneDrive?.driveId === driveId || findOwnedLibrary(a, driveId) != null,
  )
  return found?.accountId ?? null
}

/** 크기 칸 — 파일은 크기, 폴더는 「N개 항목」, 모르면 「—」. */
export function m365SizeLabel(item: SharePointItem): string {
  if (item.folder) return item.childCount != null ? `${item.childCount}개 항목` : '—'
  return item.size != null ? formatFileSize(item.size) : '—'
}

/** 모바일 메타 한 줄 — 수정한 사람 · 수정한 날 · 크기, 빈 값은 뺀다. */
export function m365MetaLine(item: SharePointItem): string {
  const size = m365SizeLabel(item)
  return [
    item.lastModifiedBy,
    item.lastModifiedAt ? formatDateOnly(item.lastModifiedAt) : null,
    size === '—' ? null : size,
  ]
    .filter((v): v is string => !!v)
    .join(' · ')
}

/** 항목의 부모 폴더 id — path 는 항목 자신을 포함하므로 끝에서 두 번째, 루트 바로 아래면 null. */
export function m365ParentFolderId(path: SharePointPathSegment[]): string | null {
  return path.at(-2)?.id ?? null
}

/** 사이드바에서 들어올 때 붙는 ?account 값 — 숫자가 아니면 null(서버가 첫 계정을 고른다). */
export function parseAccount(raw: string | null): number | null {
  return raw != null && /^\d+$/.test(raw) ? Number(raw) : null
}

/** 다시 올려도 결과가 같은 업로드 실패 코드(WP-3310) — 폴더 권한이나 이름, 파일 크기를 바꿔야 풀린다. */
const UNRETRYABLE_UPLOAD_CODES = new Set([
  'SHAREPOINT_UPLOAD_FORBIDDEN',
  'SHAREPOINT_NAME_CONFLICT',
  'SHAREPOINT_INVALID_NAME',
  'UPLOAD_FILE_TOO_LARGE',
])

/** 업로드 실패 행에 「다시 시도」를 둘지 — 위 코드만 아니면(코드 없는 실패 포함) 둔다. */
export function isUploadRetryable(err: unknown): boolean {
  return !UNRETRYABLE_UPLOAD_CODES.has(extractApiErrorCode(err) ?? '')
}

export type M365ErrorKind = 'not-connected' | 'consent' | 'forbidden' | 'not-found' | 'other'

/** 서버 오류 코드로 화면 안내 종류를 가른다 — 코드가 없으면 other. */
export function m365ErrorKind(error: unknown): M365ErrorKind {
  switch (extractApiErrorCode(error)) {
    case 'M365_NOT_CONNECTED':
      return 'not-connected'
    case 'SHAREPOINT_CONSENT_REQUIRED':
      return 'consent'
    case 'SHAREPOINT_FORBIDDEN':
      return 'forbidden'
    case 'SHAREPOINT_NOT_FOUND':
      return 'not-found'
    default:
      return 'other'
  }
}

/** Office 앱 편집 화면으로 여는 확장자(WP-3355) — 옛 형식(doc·xls·ppt)은 웹 편집이 안 돼 뺀다. */
const OFFICE_EDIT_NAME = /\.(docx|xlsx|pptx)$/i

/**
 * Office 편집 주소(WP-3355) — 대상이 아니면 null. webUrl 의 쿼리에 있는 action=default 만 edit 로 바꾼다.
 * URLSearchParams 로 다시 쓰면 다른 값의 인코딩이 바뀌어 문자열로 치환한다.
 */
export function officeEditUrl(item: SharePointItem): string | null {
  const { webUrl } = item
  if (item.folder || !webUrl || !OFFICE_EDIT_NAME.test(item.name)) return null
  const at = webUrl.indexOf('?')
  if (at < 0) return webUrl
  return webUrl.slice(0, at) + webUrl.slice(at).replace(/([?&])action=default(?=&|#|$)/i, '$1action=edit')
}
