// 공유 폴더 목록 자리(ShareFolderListArea) — 긴 이름 title(WP-2739).
import { render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'

import type { ShareFolderListing } from '@/api/drivePublicShare'

import { ShareFolderListArea } from './ShareFolderListArea'

describe('긴 이름 툴팁', () => {
  // WP-2739: 폴더·파일 이름이 말줄임(truncate)으로 잘려도 호버 title 로 전체 이름을 읽게 한다 — WP-2736 과 같은 방식.
  test('폴더·파일 행의 이름에 전체 이름 title 이 붙는다', () => {
    const longFolder = '매우긴이름회의록2026년12월분최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본최종검토의견취합본'
    const longFile = '매우긴파일이름보고서최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본최종본.txt'
    const data: ShareFolderListing = {
      folderId: 1,
      path: [],
      folders: [{ id: 10, name: longFolder, updatedAt: '2026-12-01T00:00:00Z' }],
      files: [{ id: 20, name: longFile, mimeType: 'text/plain', sizeBytes: 100, updatedAt: '2026-12-01T00:00:00Z' }],
      truncated: false,
    }
    render(
      <ShareFolderListArea
        listing={{
          data,
          error: null,
          isPending: false,
          errorUpdateCount: 0,
          isPlaceholderData: false,
          fetchStatus: 'idle',
          isError: false,
          isFetching: false,
          refetch: vi.fn(),
        }}
        folder={null}
        downloadingId={null}
        onOpenFolder={vi.fn()}
        onPreview={vi.fn()}
        onDownload={vi.fn()}
      />,
    )
    expect(screen.getByText(longFolder)).toHaveAttribute('title', longFolder)
    expect(screen.getByText(longFile)).toHaveAttribute('title', longFile)
  })
})
