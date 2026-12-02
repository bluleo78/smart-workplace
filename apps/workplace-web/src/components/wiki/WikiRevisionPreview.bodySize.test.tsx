// WP-2269 — 노트 판 미리 보기 본문도 노트 본문과 같은 글자 크기 규칙(본문 글자 크기 설정 배율)을 따른다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import { WikiRevisionPreview } from './WikiRevisionPreview'

describe('WikiRevisionPreview 본문 글자 크기', () => {
  it('본문 요소가 노트 본문과 같은 크기 클래스(기준 16px × 설정 배율)를 가진다', async () => {
    // 멘션 칩 라벨 조회 — 빈 목록.
    server.use(http.get('/api/v1/wiki/pages/:id/mentions', () => HttpResponse.json([])))
    renderWithProviders(<WikiRevisionPreview pageId={1} title="판" body="안녕" compareTo={null} showDiff={false} />)
    const body = (await screen.findByTestId('wiki-revision-preview')).querySelector('.wiki-editor')
    expect(body).not.toBeNull()
    expect(body!.classList.contains('wiki-note-body')).toBe(true)
    expect(body!.classList.contains('body-text-scaled')).toBe(true)
    expect(body!.classList.contains('[--body-base:16px]')).toBe(true)
  })
})
