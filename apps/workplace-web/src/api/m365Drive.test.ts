// SharePoint 업로드 API(WP-3310) — 서버 계약(주소·헤더·본문)과 이름 확인의 100개 나눔을 지킨다.
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SharePointItem } from '@/types/m365Drive'

import { client } from './client'
import { m365DriveApi, m365ViewerItem } from './m365Drive'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('m365DriveApi 업로드', () => {
  it('이름 확인은 100개씩 나눠 차례로 부르고 충돌을 합친다', async () => {
    const names = Array.from({ length: 201 }, (_, i) => `f${i}.txt`)
    let running = 0
    const post = vi.spyOn(client, 'post').mockImplementation((async (_url: string, body: { names: string[] }) => {
      // 앞 묶음이 끝나기 전에 다음 묶음을 보내지 않는다.
      expect(running++).toBe(0)
      await Promise.resolve()
      running--
      return { data: { conflicts: [{ name: body.names[0], item: {} }] } }
    }) as never)
    const signal = new AbortController().signal
    const conflicts = await m365DriveApi.checkUploadNames('b!d', 'F1', 7, names, signal)
    expect(post.mock.calls.map((c) => (c[1] as { names: string[] }).names.length)).toEqual([100, 100, 1])
    expect(post.mock.calls[0]).toEqual([
      '/drive/m365/drives/b!d/upload-checks',
      { accountId: 7, itemId: 'F1', names: names.slice(0, 100) },
      { signal },
    ])
    expect(conflicts.map((c) => c.name)).toEqual(['f0.txt', 'f100.txt', 'f200.txt'])
  })

  it('라이브러리 루트의 이름 확인은 itemId 를 뺀다', async () => {
    const post = vi.spyOn(client, 'post').mockResolvedValue({ data: { conflicts: [] } })
    await m365DriveApi.checkUploadNames('d', null, 7, ['a'], new AbortController().signal)
    expect(post.mock.calls[0][1]).toEqual({ accountId: 7, names: ['a'] })
  })

  it('세션 호출은 토큰을 X-Upload-Token 헤더로만 싣는다', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValue({ data: {} })
    const put = vi.spyOn(client, 'put').mockResolvedValue({ data: {} })
    const post = vi.spyOn(client, 'post').mockResolvedValue({ data: {} })
    const del = vi.spyOn(client, 'delete').mockResolvedValue({ data: undefined })
    const chunk = new Blob(['x'])
    await m365DriveApi.getUploadSession('tk')
    await m365DriveApi.putUploadChunk('tk', 4, chunk)
    await m365DriveApi.completeUploadSession('tk')
    await m365DriveApi.cancelUploadSession('tk')
    const header = { 'X-Upload-Token': 'tk' }
    expect(get).toHaveBeenCalledWith('/drive/m365/upload-sessions/current', expect.objectContaining({ headers: header }))
    expect(put).toHaveBeenCalledWith(
      '/drive/m365/upload-sessions/current/chunks',
      chunk,
      expect.objectContaining({ params: { offset: 4 }, headers: { ...header, 'Content-Type': 'application/octet-stream' } }),
    )
    expect(post).toHaveBeenCalledWith(
      '/drive/m365/upload-sessions/current/complete',
      undefined,
      expect.objectContaining({ headers: header }),
    )
    expect(del).toHaveBeenCalledWith('/drive/m365/upload-sessions/current', { headers: header })
  })

  it('세션 시작·빈 파일은 라이브러리 주소로 본문을 보낸다', async () => {
    const post = vi.spyOn(client, 'post').mockResolvedValue({ data: {} })
    const body = { accountId: 7, fileName: 'a', conflict: 'FAIL' as const }
    await m365DriveApi.startUploadSession('d', { ...body, size: 3 })
    await m365DriveApi.createEmptyFile('d', body)
    expect(post.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['/drive/m365/drives/d/upload-sessions', { ...body, size: 3 }],
      ['/drive/m365/drives/d/empty-files', body],
    ])
  })
})

describe('m365DriveApi 이동(WP-3357)', () => {
  it('항목의 move 주소로 본문을 보낸다', async () => {
    const signal = new AbortController().signal
    const post = vi.spyOn(client, 'post').mockResolvedValue({ data: {} })
    await m365DriveApi.moveItem('b!d', 'I 1', { accountId: 7, targetItemId: 'F1' }, signal)
    expect(post).toHaveBeenCalledWith('/drive/m365/drives/b!d/items/I%201/move', { accountId: 7, targetItemId: 'F1' }, { signal })
  })
})

describe('m365DriveApi 복사(WP-3357)', () => {
  it('항목의 copy 주소로 본문을 보내고 토큰을 받는다', async () => {
    const post = vi.spyOn(client, 'post').mockResolvedValue({ data: { token: 'tok' } })
    const body = { accountId: 7, targetDriveId: 'b!od', targetItemId: 'F1' }
    await expect(m365DriveApi.copyItem('b!d', 'I 1', body)).resolves.toEqual({ token: 'tok' })
    expect(post).toHaveBeenCalledWith('/drive/m365/drives/b!d/items/I%201/copy', body, { signal: undefined })
  })

  it('상태 확인은 토큰을 헤더로만 보내고 제한 시간을 둔다', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValue({ data: { status: 'IN_PROGRESS' } })
    const { signal } = new AbortController()
    await m365DriveApi.copyStatus('secret-token', signal)
    expect(get.mock.calls).toEqual([
      ['/drive/m365/copies/current', { headers: { 'X-Copy-Token': 'secret-token' }, signal, timeout: 45_000 }],
    ])
  })
})

describe('m365ViewerItem(WP-3355)', () => {
  const file = (over: Partial<SharePointItem> = {}): SharePointItem => ({
    id: 'X1',
    name: 'a.docx',
    folder: false,
    childCount: null,
    size: 1,
    mimeType: null,
    lastModifiedBy: null,
    lastModifiedAt: '2026-03-05T10:00:00Z',
    webUrl: 'https://c/d?action=default',
    ...over,
  })
  const content = '/drive/m365/drives/d/items/X1/content?accountId=7'

  it('수정 시각을 원본·PDF 경로에 v 로 싣고 다운로드에는 싣지 않는다', () => {
    const item = m365ViewerItem('d', 7, file())
    expect(item.contentPath).toBe(`${content}&v=2026-03-05T10%3A00%3A00Z`)
    expect(item.previewPath).toBe(`${content}&format=pdf&v=2026-03-05T10%3A00%3A00Z`)
    expect(item.downloadPath).toBe(`${content}&download=true`)
  })

  it('수정 시각이 없으면 v 가 없고, 시각이 달라도 key 는 같다', () => {
    const none = m365ViewerItem('d', 7, file({ lastModifiedAt: null }))
    expect(none.contentPath).toBe(content)
    expect(none.previewPath).toBe(`${content}&format=pdf`)
    expect(none.key).toBe(m365ViewerItem('d', 7, file()).key)
  })

  it('Office 파일만 편집 주소를 든다', () => {
    expect(m365ViewerItem('d', 7, file()).officeEditUrl).toBe('https://c/d?action=edit')
    expect(m365ViewerItem('d', 7, file({ name: 'a.pdf' }))).not.toHaveProperty('officeEditUrl')
  })
})
