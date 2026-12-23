// SharePoint 업로드 API(WP-3310) — 서버 계약(주소·헤더·본문)과 이름 확인의 100개 나눔을 지킨다.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { client } from './client'
import { m365DriveApi } from './m365Drive'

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
