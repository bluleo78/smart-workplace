// Microsoft 365 드라이브 순수 도우미(WP-2992) — 주소·문구·경로·오류 분류.
import { extractApiErrorCode } from '@/lib/api-error'
import { formatDateOnly, formatFileSize } from '@/lib/formatters'
import type {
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

/** driveId 가 연결한 계정 중 하나의 내 OneDrive 인지(WP-3354). */
export function isMyOneDrive(data: M365LibrariesResponse | undefined, driveId: string): boolean {
  return data?.accounts.some((account) => account.oneDrive?.driveId === driveId) ?? false
}

/**
 * driveId 로 라이브러리 이름을 모든 계정의 팀·사이트에서 찾는다 — 없으면 null.
 * 내 OneDrive 는 팔로우한 사이트에도 올 수 있어 먼저 가려 늘 같은 이름을 준다.
 */
export function m365LibraryName(data: M365LibrariesResponse | undefined, driveId: string): string | null {
  if (isMyOneDrive(data, driveId)) return MY_ONEDRIVE_NAME
  for (const account of data?.accounts ?? []) {
    for (const owner of [...account.teams, ...account.sites]) {
      const found = owner.libraries.find((l) => l.driveId === driveId)
      if (found) return found.name
    }
  }
  return null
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
