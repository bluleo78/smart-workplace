// 드라이브 API client — 공간 간 이동·복사 요청 모양(WP-3318).
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { client } from './client'
import { driveApi } from './drive'

vi.mock('./client', () => ({ client: { post: vi.fn(), patch: vi.fn() } }))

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
