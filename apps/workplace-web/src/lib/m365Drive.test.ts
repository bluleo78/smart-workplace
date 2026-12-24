// Microsoft 365 드라이브 순수 도우미(WP-2992) — 주소·문구·경로·오류 분류 규칙을 브라우저 없이 지킨다.
import { AxiosError, type AxiosResponse } from 'axios'
import { describe, expect, test } from 'vitest'

import { driveKeys } from '@/hooks/queries/driveKeys'
import { m365DriveKeys } from '@/hooks/queries/m365DriveKeys'
import type { M365LibrariesResponse, M365Library, SharePointItem } from '@/types/m365Drive'

import {
  isMyOneDrive,
  isUploadRetryable,
  m365CopyTargets,
  m365ErrorKind,
  m365FilePath,
  m365FolderPath,
  m365LibraryLabel,
  m365LibraryName,
  m365LibraryPath,
  m365MetaLine,
  m365ParentFolderId,
  m365SelectedAccountId,
  m365SizeLabel,
  MY_ONEDRIVE_NAME,
  officeEditUrl,
  parseAccount,
} from './m365Drive'

function item(overrides: Partial<SharePointItem> = {}): SharePointItem {
  return {
    id: 'I1',
    name: '계약서.docx',
    folder: false,
    childCount: null,
    size: 2048,
    mimeType: null,
    lastModifiedBy: '홍길동',
    lastModifiedAt: '2026-07-15T03:00:00Z',
    webUrl: null,
    ...overrides,
  }
}

function apiError(status: number, code?: string) {
  return new AxiosError('x', undefined, undefined, undefined, {
    status,
    data: code ? { errors: { code } } : {},
  } as AxiosResponse)
}

describe('m365Drive 도우미', () => {
  test('주소 — 사이드바에서만 account 가 붙고 파일 링크에는 없다', () => {
    expect(m365LibraryPath('b!abc', 7)).toBe('/drive/m365/drives/b!abc?account=7')
    expect(m365LibraryPath('b!abc')).toBe('/drive/m365/drives/b!abc')
    expect(m365FolderPath('b!abc', 'F 1', 7)).toBe('/drive/m365/drives/b!abc/items/F%201?account=7')
    expect(m365FilePath('b!abc', 'X1')).toBe('/drive/m365/drives/b!abc/files/X1')
  })

  test('라이브러리 줄 이름 — 하나면 팀 이름, 둘 이상이면 「팀 · 라이브러리」', () => {
    const lib: M365Library = { driveId: 'd1', name: '계약서', webUrl: 'https://x' }
    expect(m365LibraryLabel('영업팀', lib, 1)).toBe('영업팀')
    expect(m365LibraryLabel('영업팀', lib, 2)).toBe('영업팀 · 계약서')
  })

  test('m365LibraryName 은 모든 계정의 팀·사이트에서 driveId 로 찾고 없으면 null', () => {
    const data: M365LibrariesResponse = {
      configured: true,
      connected: true,
      accounts: [
        {
          accountId: 1,
          email: 'a@x.com',
          status: 'OK',
          oneDrive: null,
          teams: [{ id: 't', name: '영업팀', libraries: [{ driveId: 'd1', name: '계약서', webUrl: '' }] }],
          sites: [],
        },
        {
          accountId: 2,
          email: 'b@x.com',
          status: 'OK',
          oneDrive: null,
          teams: [],
          sites: [{ id: 's', name: '인사', webUrl: '', libraries: [{ driveId: 'd2', name: '규정', webUrl: '' }] }],
        },
      ],
    }
    expect(m365LibraryName(data, 'd1')).toBe('계약서')
    expect(m365LibraryName(data, 'd2')).toBe('규정')
    expect(m365LibraryName(data, 'zz')).toBeNull()
    expect(m365LibraryName(undefined, 'd1')).toBeNull()
  })

  test('내 OneDrive — 어느 계정 것이든 driveId 로 알아보고 이름은 「내 OneDrive」', () => {
    const account = (accountId: number, driveId: string) => ({
      accountId,
      email: `${accountId}@x.com`,
      status: 'OK' as const,
      oneDrive: { driveId, name: 'OneDrive', webUrl: '' },
      teams: [],
      // 사이트에 같은 driveId 가 있어도 내 OneDrive 이름이 이긴다.
      sites: [{ id: 's', name: '사이트', webUrl: '', libraries: [{ driveId: 'od2', name: '문서', webUrl: '' }] }],
    })
    const data: M365LibrariesResponse = { configured: true, connected: true, accounts: [account(1, 'od1'), account(2, 'od2')] }
    expect(MY_ONEDRIVE_NAME).toBe('내 OneDrive')
    expect(isMyOneDrive(data, 'od2')).toBe(true)
    expect(m365LibraryName(data, 'od2')).toBe('내 OneDrive')
    expect(isMyOneDrive(data, 'zz')).toBe(false)
    expect(isMyOneDrive(undefined, 'od1')).toBe(false)
  })

  test('크기 칸 — 파일은 formatFileSize, 폴더는 「N개 항목」, 모르면 「—」', () => {
    expect(m365SizeLabel(item({ size: 2048 }))).toBe('2.0 KB')
    expect(m365SizeLabel(item({ size: null }))).toBe('—')
    expect(m365SizeLabel(item({ folder: true, childCount: 3, size: null }))).toBe('3개 항목')
    expect(m365SizeLabel(item({ folder: true, childCount: null }))).toBe('—')
  })

  test('메타 한 줄 — 수정한 사람 · 날 · 크기, 빈 값은 뺀다', () => {
    expect(m365MetaLine(item())).toMatch(/^홍길동 · \d{4}-\d{2}-\d{2} · 2\.0 KB$/)
    expect(m365MetaLine(item({ lastModifiedBy: null }))).toMatch(/^\d{4}-\d{2}-\d{2} · 2\.0 KB$/)
    expect(m365MetaLine(item({ lastModifiedBy: null, lastModifiedAt: null, size: null }))).toBe('')
  })

  test('부모 폴더 — path 는 항목 자신을 포함하므로 끝에서 두 번째, 루트 바로 아래면 null', () => {
    expect(m365ParentFolderId([{ id: 'A', name: 'a' }, { id: 'F', name: 'f.docx' }])).toBe('A')
    expect(m365ParentFolderId([{ id: 'F', name: 'f.docx' }])).toBeNull()
    expect(m365ParentFolderId([])).toBeNull()
  })

  test('오류 분류 — errors.code 로 가르고 코드가 없으면 other', () => {
    expect(m365ErrorKind(apiError(409, 'M365_NOT_CONNECTED'))).toBe('not-connected')
    expect(m365ErrorKind(apiError(409, 'SHAREPOINT_CONSENT_REQUIRED'))).toBe('consent')
    expect(m365ErrorKind(apiError(403, 'SHAREPOINT_FORBIDDEN'))).toBe('forbidden')
    expect(m365ErrorKind(apiError(404, 'SHAREPOINT_NOT_FOUND'))).toBe('not-found')
    expect(m365ErrorKind(apiError(500))).toBe('other')
    expect(m365ErrorKind(new Error('x'))).toBe('other')
  })

  test('쿼리 키 뿌리는 드라이브 키와 다르다', () => {
    expect(m365DriveKeys.all[0]).not.toBe(driveKeys.all[0])
  })
})

describe('parseAccount', () => {
  test('숫자 문자열만 계정 번호로 읽고 나머지는 null', () => {
    expect(parseAccount('7')).toBe(7)
    expect(parseAccount('007')).toBe(7)
    expect(parseAccount(null)).toBeNull()
    expect(parseAccount('')).toBeNull()
    expect(parseAccount('7a')).toBeNull()
    expect(parseAccount('-1')).toBeNull()
  })
})

describe('m365SelectedAccountId', () => {
  // 계정 7: 팀 b!t1 / 계정 8: OneDrive b!od8, 팀 b!t1, 사이트 b!s8
  const team = { id: 't', name: '영업팀', libraries: [{ driveId: 'b!t1', name: '문서', webUrl: '' }] }
  const data: M365LibrariesResponse = {
    configured: true,
    connected: true,
    accounts: [
      { accountId: 7, email: 'a@x.com', status: 'OK', oneDrive: null, teams: [team], sites: [] },
      {
        accountId: 8,
        email: 'b@x.com',
        status: 'OK',
        oneDrive: { driveId: 'b!od8', name: 'OneDrive', webUrl: '' },
        teams: [team],
        sites: [{ id: 's', name: '인사', webUrl: '', libraries: [{ driveId: 'b!s8', name: '규정', webUrl: '' }] }],
      },
    ],
  }

  test('account 가 있으면 목록과 상관없이 그 계정', () => {
    expect(m365SelectedAccountId(data, 'b!t1', 8)).toBe(8)
    expect(m365SelectedAccountId(data, 'b!t1', 99)).toBe(99)
  })

  test('account 가 없으면 그 라이브러리가 있는 첫 계정', () => {
    expect(m365SelectedAccountId(data, 'b!t1', null)).toBe(7)
    expect(m365SelectedAccountId(data, 'b!od8', null)).toBe(8)
    expect(m365SelectedAccountId(data, 'b!s8', null)).toBe(8)
    expect(m365SelectedAccountId(data, 'b!none', null)).toBeNull()
    expect(m365SelectedAccountId(undefined, 'b!t1', null)).toBeNull()
  })
})

describe('업로드 실패 분류(WP-3310)', () => {
  test('권한 없음·이름 충돌·쓸 수 없는 이름은 다시 시도하지 않는다', () => {
    expect(isUploadRetryable(apiError(403, 'SHAREPOINT_UPLOAD_FORBIDDEN'))).toBe(false)
    expect(isUploadRetryable(apiError(409, 'SHAREPOINT_NAME_CONFLICT'))).toBe(false)
    expect(isUploadRetryable(apiError(400, 'SHAREPOINT_INVALID_NAME'))).toBe(false)
    expect(isUploadRetryable(apiError(413, 'UPLOAD_FILE_TOO_LARGE'))).toBe(false)
  })

  test('그 밖(동의 전·잠김·용량·만료·코드 없음)은 다시 시도할 수 있다', () => {
    for (const code of ['SHAREPOINT_WRITE_CONSENT_REQUIRED', 'SHAREPOINT_FILE_LOCKED', 'SHAREPOINT_QUOTA_EXCEEDED', 'SHAREPOINT_UPLOAD_EXPIRED']) {
      expect(isUploadRetryable(apiError(409, code))).toBe(true)
    }
    expect(isUploadRetryable(apiError(502))).toBe(true)
    expect(isUploadRetryable(new Error('x'))).toBe(true)
  })

  test('childrenOf 는 그 라이브러리의 모든 폴더 목록 키의 접두다', () => {
    const prefix = m365DriveKeys.childrenOf('d1')
    expect(prefix).toEqual(['m365-drive', 'children', 'd1'])
    expect(m365DriveKeys.children('d1', 'F1', null).slice(0, 3)).toEqual(prefix)
  })
})

describe('officeEditUrl(WP-3355)', () => {
  const url = (webUrl: string | null) => officeEditUrl(item({ webUrl }))

  test('action=default 만 action=edit 로 바꾸고 나머지 글자는 그대로', () => {
    const base = 'https://c.sharepoint.com/_layouts/15/Doc.aspx?sourcedoc=%7BA%7D&file=a%20b.docx'
    expect(url(`${base}&action=default&mobileredirect=true`)).toBe(`${base}&action=edit&mobileredirect=true`)
  })

  test.each([
    ['https://c/d?action=default&x=1', 'https://c/d?action=edit&x=1'],
    ['https://c/d?x=1&action=default', 'https://c/d?x=1&action=edit'],
    ['https://c/d?action=default', 'https://c/d?action=edit'],
    ['https://c/d?action=default#top', 'https://c/d?action=edit#top'],
  ])('자리와 무관하게 바꾼다 — %s', (from, to) => {
    expect(url(from)).toBe(to)
  })

  test.each([
    'https://c/d?reaction=default&x=1',
    'https://c/d?x=1&reaction=default',
    'https://c/d?action=defaultx',
    'https://c/action=default/a.docx',
    'https://c/&action=default/a.docx?x=1',
    'https://c/d?x=1',
    'https://c/d',
  ])('바꿀 action 이 없으면 webUrl 그대로 — %s', (webUrl) => {
    expect(url(webUrl)).toBe(webUrl)
  })

  test.each(['보고서.DOCX', 'a.xlsx', 'a.pptx'])('Office 파일 %s 는 주소가 있다(mimeType 은 보지 않는다)', (name) => {
    expect(officeEditUrl(item({ name, mimeType: null, webUrl: 'https://c/d' }))).toBe('https://c/d')
  })

  test.each(['a.doc', 'a.xls', 'a.ppt', 'a.pdf', 'a.png', 'docx'])('%s 는 null', (name) => {
    expect(officeEditUrl(item({ name, webUrl: 'https://c/d' }))).toBeNull()
  })

  test('폴더·webUrl 없음은 null', () => {
    expect(officeEditUrl(item({ name: '모음.docx', folder: true, webUrl: 'https://c/d' }))).toBeNull()
    expect(url(null)).toBeNull()
    expect(url('')).toBeNull()
  })
})

describe('m365CopyTargets(WP-3357)', () => {
  const lib = (driveId: string, name = '문서') => ({ driveId, name, webUrl: 'https://sp' })
  const data: M365LibrariesResponse = {
    configured: true,
    connected: true,
    accounts: [
      {
        accountId: 7,
        email: 'a@b.c',
        status: 'OK',
        oneDrive: lib('od', 'OneDrive'),
        teams: [{ id: 'T', name: '영업팀', libraries: [lib('t1'), lib('t2', '계약서')] }],
        sites: [
          { id: 'S', name: '영업 사이트', webUrl: 'https://sp', libraries: [lib('t1'), lib('s1', '자료')] },
          { id: 'P', name: '개인 사이트', webUrl: 'https://sp', libraries: [lib('od')] },
        ],
      },
      { accountId: 8, email: 'x@y.z', status: 'OK', oneDrive: lib('other'), teams: [], sites: [] },
    ],
  }

  test('내 OneDrive·팀·사이트 순, 사이드바와 같은 이름이고 겹치는 것은 앞 것만, 다른 계정은 없다', () => {
    expect(m365CopyTargets(data, 7, { driveId: 't1', name: '영업팀 · 문서' })).toEqual([
      { label: '내 OneDrive', libraries: [{ driveId: 'od', name: '내 OneDrive', kind: 'onedrive' }] },
      {
        label: '팀',
        libraries: [
          { driveId: 't1', name: '영업팀 · 문서', kind: 'team' },
          { driveId: 't2', name: '영업팀 · 계약서', kind: 'team' },
        ],
      },
      // 사이트의 라이브러리 개수는 겹친 것을 빼기 전 값이라 사이드바처럼 「이름 · 라이브러리」다.
      { label: '사이트', libraries: [{ driveId: 's1', name: '영업 사이트 · 자료', kind: 'site' }] },
    ])
  })

  test('목록에 없는 지금 라이브러리는 맨 앞에 넣는다(목록을 못 받았어도)', () => {
    const current = { label: '지금 라이브러리', libraries: [{ driveId: 'z', name: '남의 자료', kind: 'site' }] }
    expect(m365CopyTargets(data, 7, { driveId: 'z', name: '남의 자료' })[0]).toEqual(current)
    expect(m365CopyTargets(undefined, 7, { driveId: 'z', name: '남의 자료' })).toEqual([current])
  })
})
