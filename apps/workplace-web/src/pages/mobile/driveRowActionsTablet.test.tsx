// 드라이브 행 액션 — 터치 태블릿(≥1024px, WP-237) 페이지 테스트(WP-971).
// 폭은 데스크톱이라 길게 누르기 선택 모드가 없고 체크박스로 고른다 — 골라도 ⋯ 가 남고 행 탭은 미리보기를 연다.
// 이 판정은 브라우저 없이 되므로 e2e/pages/mobile/drive-row-actions.spec.ts 에서 옮겼다(파일 하나는 뷰포트 하나라 휴대폰 파일과 나눈다).
// WP-2432: ⋯ 드롭다운(10항목·구분선·다운로드 요청)과 폴더 이름 변경 PATCH·삭제 DELETE 도 옮겼다.
// 이름 변경 다이얼로그가 드롭다운 닫힘·포커스 복귀 뒤에도 열려 초점을 갖는지(@input)와 ⋯ 실제 44px 높이(@layout)는
// E2E(drive-row-actions.spec.ts 터치 태블릿 1건)에 남는다. 다운로드는 요청·파일 이름까지만 여기서 본다.
// 앱 셸을 보지 않으므로 드라이브 모듈 레이아웃과 공간 화면만 renderScreen 으로 띄운다(WP-1002).
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, test } from 'vitest'

import { spyDownloads } from '@/test/downloadSpy'
import { downloadHandler, FILE, FOLDER, LONG_FILE, renderDrive, SPACE_ID } from '@/test/kits/mobile/driveRowKit'
import { mockViewport } from '@/test/viewport'

import { createSpace, personalSpace } from '../../../e2e/factories/drive.factory'

// E2E 태블릿 프로젝트와 같은 1180×820 터치(coarse) 뷰포트.
mockViewport({ width: 1180, height: 820, pointer: 'coarse' })

const savedAs = spyDownloads()



/** 파일 다운로드가 나간 경로와 폴더 PATCH·DELETE 본문 — 요청 기록. */
const downloads: string[] = []
const folderCalls: { method: string; body: unknown }[] = []

const handlers = [
  downloadHandler(downloads),
  http.patch('/api/v1/drive/folders/10', async ({ request }) => {
    folderCalls.push({ method: 'PATCH', body: await request.json() })
    return HttpResponse.json({ ...FOLDER, name: '계약 자료' })
  }),
  http.delete('/api/v1/drive/folders/10', () => {
    folderCalls.push({ method: 'DELETE', body: null })
    return new HttpResponse(null, { status: 204 })
  }),
  http.get('/api/v1/drive/quota', () => HttpResponse.json({ usedBytes: 0, quotaBytes: 1024 * 1024 * 1024 })),
  http.get('/api/v1/drive/spaces', () => HttpResponse.json([personalSpace(), createSpace()])),
  http.get(`/api/v1/drive/spaces/${SPACE_ID}`, () => HttpResponse.json(createSpace())),
  http.get(`/api/v1/drive/spaces/${SPACE_ID}/items`, () => HttpResponse.json({ folders: [FOLDER], files: [FILE] })),
  // 썸네일·미리보기 부가 조회 — 이 테스트는 내용을 보지 않으므로 없음으로 둔다.
  http.get('/api/v1/drive/files/:id/:sub', () => new HttpResponse(null, { status: 404 })),
]

// 체크박스 선택이 ⋯ 를 감추면 태블릿에서 행 작업에 닿을 길이 없고, 행 탭이 선택으로 새면 파일을 못 연다.
test('체크박스로 선택해도 ⋯ 는 남고, 행 탭은 미리보기를 연다(길게 누르기 선택 모드 없음)', async () => {
  const { user, location } = renderDrive(handlers)
  await user.click(await screen.findByTestId('select-folder-10'))
  expect(await screen.findByTestId('bulk-toolbar')).toHaveTextContent('선택 1개')
  expect(screen.getByTestId('drive-row-more-file-70')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: LONG_FILE }))
  await waitFor(() => expect(location()).toBe(`/drive/spaces/${SPACE_ID}?preview=70`))
})

beforeEach(() => {
  downloads.length = 0
  folderCalls.length = 0
})

// 터치 태블릿 파일 행은 hover 묶음 없이 ⋯ 하나 — 드롭다운이 휴대폰 시트와 같은 10개 작업을 갖고, 다운로드가 요청을 보낸다.
test('파일 행은 hover 묶음 없이 ⋯ 만 — 드롭다운 10항목·삭제 앞 구분선, 다운로드가 요청을 보낸다', async () => {
  const { user } = renderDrive(handlers)
  const row = await screen.findByTestId('drive-row-file-70')
  // hover 액션 묶음은 렌더하지 않는다 — 데스크톱 체크박스는 그대로(선택 진입 경로).
  expect(row.querySelector('[data-file-actions]')).toBeNull()
  expect(screen.getByTestId('select-file-70')).toBeInTheDocument()
  // 터치 타깃 44px 는 클래스(size-11 = 2.75rem)로 지킨다 — 실제 높이 측정은 jsdom 이 못 하지만 이 클래스가 빠지면 작아진다.
  expect(screen.getByTestId('drive-row-more-file-70')).toHaveClass('size-11')
  await user.click(screen.getByTestId('drive-row-more-file-70'))
  expect(screen.queryByTestId('drive-row-sheet')).not.toBeInTheDocument()
  const menu = await screen.findByRole('menu')
  // 링크 복사·채팅·이슈로 보내기·별표·다운로드·공유·이름 변경·이동·복사·버전·삭제(WP-1236·WP-1698 — 휴대폰 시트와 같은 목록).
  expect(within(menu).getAllByRole('menuitem')).toHaveLength(10)
  // WP-363: 삭제 앞에만 구분선.
  expect(within(menu).getAllByRole('separator')).toHaveLength(1)
  expect(menu.querySelector('[role="separator"] + [role="menuitem"]')).toHaveAttribute('data-testid', 'drive-row-action-delete')
  await user.click(screen.getByTestId('drive-row-action-download'))
  await waitFor(() => expect(downloads).toEqual(['/api/v1/drive/files/70/download']))
  await waitFor(() => expect(savedAs).toEqual([LONG_FILE]))
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
})

test('폴더 행 ⋯ → 이름 변경 PATCH, 삭제는 확인 후 DELETE', async () => {
  const { user } = renderDrive(handlers)
  const row = await screen.findByTestId('drive-row-folder-10')
  expect(within(row).queryByRole('button', { name: '이름변경' })).not.toBeInTheDocument()

  await user.click(screen.getByTestId('drive-row-more-folder-10'))
  await user.click(await screen.findByTestId('drive-row-action-rename'))
  const input = await screen.findByTestId('folder-name-input')
  await user.clear(input)
  await user.paste('계약 자료')
  await user.click(screen.getByTestId('folder-name-confirm'))
  await waitFor(() => expect(folderCalls).toEqual([{ method: 'PATCH', body: { name: '계약 자료' } }]))
  await waitFor(() => expect(screen.queryByTestId('folder-name-input')).not.toBeInTheDocument())

  await user.click(screen.getByTestId('drive-row-more-folder-10'))
  await user.click(await screen.findByTestId('drive-row-action-delete'))
  await user.click(await screen.findByTestId('drive-confirm-confirm'))
  await waitFor(() => expect(folderCalls.at(-1)).toEqual({ method: 'DELETE', body: null }))
  expect(folderCalls).toHaveLength(2)
})
