// Microsoft 365(SharePoint·Teams) 드라이브 API DTO — 서버 /api/v1/drive/m365/* 응답과 1:1 (WP-2992).

/** 계정별 SharePoint 조회 상태 — CONSENT_REQUIRED 는 SharePoint 권한 동의 전. */
export type M365AccountStatus = 'OK' | 'CONSENT_REQUIRED' | 'ERROR'

export interface M365Library {
  driveId: string
  name: string
  webUrl: string
}

export interface M365TeamLibraries {
  id: string
  name: string
  libraries: M365Library[]
}

export interface M365SiteLibraries {
  id: string
  name: string
  webUrl: string
  libraries: M365Library[]
}

export interface M365AccountLibraries {
  accountId: number
  email: string
  status: M365AccountStatus
  /** 내 OneDrive(WP-3354) — 없거나 조회에 실패했으면 null. 팀·사이트만 실패한 ERROR 에는 남는다. */
  oneDrive: M365Library | null
  /** 팀·사이트 — ERROR 면 읽지 못한 쪽만 빈 배열이고 읽은 쪽은 그대로 온다. */
  teams: M365TeamLibraries[]
  sites: M365SiteLibraries[]
}

export interface M365LibrariesResponse {
  /** 서버에 Microsoft 앱(Entra) 설정이 있는지 — false 면 사이드바 묶음을 숨긴다. */
  configured: boolean
  connected: boolean
  accounts: M365AccountLibraries[]
}

export interface SharePointPathSegment {
  id: string
  name: string
}

export interface SharePointItem {
  id: string
  name: string
  folder: boolean
  childCount: number | null
  size: number | null
  mimeType: string | null
  lastModifiedBy: string | null
  lastModifiedAt: string | null
  webUrl: string | null
}

export interface SharePointFolderResponse {
  driveId: string
  accountId: number
  folder: SharePointItem
  path: SharePointPathSegment[]
  items: SharePointItem[]
  truncated: boolean
  /** 연 드라이브가 OneDrive 면 true(남의 것 포함, SharePoint 라이브러리면 false) — 화면 문구를 가른다(WP-3354). 내 것인지는 isMyOneDrive 로 본다. */
  oneDrive: boolean
}

/** 올릴 자리(WP-3310) — 라이브러리·폴더와 그 목록을 읽은 계정. itemId 가 null 이면 라이브러리 루트. */
export interface M365UploadPlace {
  driveId: string
  itemId: string | null
  accountId: number
}

/** 새 폴더 본문(WP-3356) — itemId 가 없으면 라이브러리 루트. */
export interface M365FolderCreateBody {
  accountId: number
  itemId?: string
  name: string
}

/** 이름 변경 본문(WP-3356). */
export interface M365RenameBody {
  accountId: number
  name: string
}

/** 이동 본문(WP-3357) — targetItemId 가 없으면 라이브러리 루트. */
export interface M365MoveBody {
  accountId: number
  targetItemId?: string
}

/** 복사 본문(WP-3357) — targetItemId 가 없으면 대상 라이브러리의 루트. */
export interface M365CopyBody {
  accountId: number
  targetDriveId: string
  targetItemId?: string
}

/** 접수한 복사의 상태(WP-3357) — code·message 는 FAILED 만. */
export interface M365CopyStatus {
  status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED'
  code?: string
  message?: string
}

/** 이동·복사를 시작한 자리(WP-3357) — 올릴 자리에 지금 폴더의 경로(루트면 빈 배열)와 라이브러리 이름을 더한다. */
export interface M365TransferPlace extends M365UploadPlace {
  path: SharePointPathSegment[]
  libraryName: string
}

/** 같은 이름이 있을 때의 처리 방법(WP-3310) — 실패 / 새 이름으로 / 덮어쓰기. */
export type UploadConflict = 'FAIL' | 'RENAME' | 'REPLACE'

/** 이름 확인에서 겹친 것 하나 — name 은 요청에 보낸 문자열 그대로, item 은 이미 있는 항목. */
export interface M365UploadNameConflict {
  name: string
  item: SharePointItem
}

/** 세션 시작·빈 파일 만들기의 본문 — itemId 가 없으면 라이브러리 루트. */
export interface M365EmptyFileBody {
  accountId: number
  itemId?: string
  fileName: string
  conflict: UploadConflict
}

export interface M365UploadStartBody extends M365EmptyFileBody {
  size: number
}

/** 업로드 세션 — token 은 서버가 업로드 주소를 암호화한 값이라 헤더로만 되돌려 보낸다. */
export interface M365UploadSession {
  token: string
  chunkSize: number
  receivedBytes: number
  size: number
}

/** 조각 응답 — item 은 이 조각으로 업로드가 끝났을 때만 온다(그때는 complete 를 부르지 않는다). */
export interface M365UploadChunkResult {
  receivedBytes: number
  item?: SharePointItem
}

export interface SharePointItemResponse {
  driveId: string
  accountId: number
  item: SharePointItem
  path: SharePointPathSegment[]
}
