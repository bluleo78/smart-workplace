// 드라이브 API client — 공간 간 이동·복사 요청 모양(WP-3318), 버전 내려받기 파일 이름(WP-3418).
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { downloadBlob } from '@/lib/download'

import { client } from './client'
import { driveApi } from './drive'

vi.mock('./client', () => ({ client: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }))
// 파일 이름 해석(dispositionFileName)은 실제 구현을 쓰고 저장만 막는다.
vi.mock('@/lib/download', async (load) => ({ ...(await load<typeof import('@/lib/download')>()), downloadBlob: vi.fn() }))

const post = vi.mocked(client.post)
const patch = vi.mocked(client.patch)

describe('driveApi — 다른 공간 이동·복사(WP-3318)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('linkCount 는 원본 공간에 고른 항목을 10초 시간 제한으로 보내고 링크 수만 돌려준다', async () => {
    post.mockResolvedValue({ data: { external: 2, internal: 1 } })
    await expect(driveApi.linkCount(7, { fileIds: [1], folderIds: [] })).resolves.toEqual({ external: 2, internal: 1 })
    expect(post).toHaveBeenCalledWith('/drive/spaces/7/items/link-count', { fileIds: [1], folderIds: [] }, { timeout: 10_000 })
  })

  it('bulkMove 는 204(빈 본문)면 undefined, 다른 공간이면 끊긴 링크 수', async () => {
    const body = { fileIds: [1], folderIds: [], targetFolderId: null }
    patch.mockResolvedValueOnce({ status: 204, data: '' })
    await expect(driveApi.bulkMove(7, body)).resolves.toBeUndefined()
    const result = { revokedExternalLinks: 1, revokedInternalLinks: 0 }
    patch.mockResolvedValueOnce({ status: 200, data: result })
    await expect(driveApi.bulkMove(7, { ...body, targetSpaceId: 8 })).resolves.toEqual(result)
    expect(patch).toHaveBeenLastCalledWith('/drive/spaces/7/items/move', { ...body, targetSpaceId: 8 })
  })

  it('copyFile·copyFolder 는 대상 공간을 함께 보낸다', () => {
    driveApi.copyFile(1, 2, 8)
    driveApi.copyFolder(3, null, 8)
    expect(post).toHaveBeenCalledWith('/drive/files/1/copy', { targetFolderId: 2, targetSpaceId: 8 })
    expect(post).toHaveBeenCalledWith('/drive/folders/3/copy', { targetParentId: null, targetSpaceId: 8 })
  })
})

describe('driveApi — 버전 내려받기(WP-3418)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('지난 버전은 올릴 때의 이름(content-disposition)으로, 현재 버전과 이름이 없는 응답은 지금 이름으로 저장한다', async () => {
    const get = vi.mocked(client.get)
    const data = new Blob(['x'])
    const past = { versionNo: 1, current: false }
    const named = { data, headers: { 'content-disposition': "attachment; filename*=UTF-8''%EC%98%9B%20%EC%9D%B4%EB%A6%84.docx" } }
    get.mockResolvedValueOnce(named)
    await driveApi.downloadVersion(5, past, '지금 이름.pdf')
    expect(get).toHaveBeenCalledWith('/drive/files/5/versions/1/download', { responseType: 'blob' })
    expect(downloadBlob).toHaveBeenLastCalledWith('옛 이름.docx', data)
    get.mockResolvedValueOnce({ data, headers: {} })
    await driveApi.downloadVersion(5, past, '지금 이름.pdf')
    expect(downloadBlob).toHaveBeenLastCalledWith('지금 이름.pdf', data)
    // 이름을 바꾼 파일의 현재 버전 — 서버는 올릴 때의 이름을 주지만 파일 행의 다운로드와 같게 지금 이름을 쓴다.
    get.mockResolvedValueOnce(named)
    await driveApi.downloadVersion(5, { versionNo: 2, current: true }, '바꾼 이름.docx')
    expect(downloadBlob).toHaveBeenLastCalledWith('바꾼 이름.docx', data)
  })
})
