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
}

export interface SharePointItemResponse {
  driveId: string
  accountId: number
  item: SharePointItem
  path: SharePointPathSegment[]
}
