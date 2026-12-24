// Microsoft 365 드라이브 E2E 팩토리 — 서버 /api/v1/drive/m365/* 응답 모양의 기본값을 만든다 (WP-2992).
import type {
  M365AccountLibraries,
  M365LibrariesResponse,
  SharePointFolderResponse,
  SharePointItem,
} from '../../src/types/m365Drive'

/** 계정 하나(OK)에 팀 라이브러리 하나가 있는 연결 응답 — overrides 로 통째로 바꾼다. */
export function m365Libraries(overrides: Partial<M365LibrariesResponse> = {}): M365LibrariesResponse {
  const account: M365AccountLibraries = {
    accountId: 7,
    email: 'kim@contoso.com',
    status: 'OK',
    oneDrive: null,
    teams: [{ id: 'team-1', name: '마케팅팀', libraries: [{ driveId: 'b!t1', name: 'Documents', webUrl: 'https://contoso.sharepoint.com/sites/mkt/Shared Documents' }] }],
    sites: [],
  }
  return { configured: true, connected: true, accounts: [account], ...overrides }
}

/** SharePoint 파일 한 건 — 폴더는 sharePointFolder 가 아니라 { folder: true } 로 덮어쓴다. */
export function sharePointItem(overrides: Partial<SharePointItem> = {}): SharePointItem {
  return {
    id: 'X1',
    name: '분기 보고서.docx',
    folder: false,
    childCount: null,
    size: 20480,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    lastModifiedBy: '김민준',
    lastModifiedAt: '2026-11-12T03:00:00Z',
    webUrl: 'https://contoso.sharepoint.com/sites/mkt/Shared Documents/report.docx',
    ...overrides,
  }
}

/** 폴더 목록 응답 — 기본은 라이브러리 루트(path 비어 있음)이고 items 만 받는다. */
export function sharePointFolder(overrides: Partial<SharePointFolderResponse> = {}): SharePointFolderResponse {
  return {
    driveId: 'b!t1',
    accountId: 7,
    folder: sharePointItem({ id: 'ROOT', name: 'Documents', folder: true, childCount: 2, size: null, mimeType: null }),
    path: [],
    items: [],
    truncated: false,
    oneDrive: false,
    ...overrides,
  }
}
