// @vitest-environment jsdom
// happy-dom(화면 테스트 기본, WP-1002)과 날짜 칸·글자 수 제한·포커스 이동 처리가 달라 이 파일은 jsdom 에서 돈다.
// 드라이브 목록 행 작업(DrivePage) — 화면 컴포넌트 테스트(WP-971, WP-984).
// 행 ⋯ 메뉴 구성·삭제 확인, 보관/보기 전용 공간의 버튼 상태, 파일 이름 변경 실패·빈 이름, 원본 유실 파일, 버전 이력·롤백,
// 여러 개 선택(벌크 이동·ZIP·삭제)은 브라우저 없이 판정되므로 다음 E2E 에서 옮겼다:
// drive.spec.ts · drive-file-rename.spec.ts · drive-missing-blob.spec.ts · drive-versioning.spec.ts · drive-bulk.spec.ts · drive-dnd-move.spec.ts ·
// drive-space-members.spec.ts(보기 전용 롤백 없음).
// 호버로만 보이는 ⋯·포커스 복원·IME·끌어 옮기기·선택 범위는 각 E2E(@input)가 지킨다.
import { onlineManager } from '@tanstack/react-query'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest'

import { keepClosingDialogContent, settle } from '@/test/dialogSubmit'
import { API, driveBaseHandlers, fileSideHandlers, renderDrivePage } from '@/test/kits/drive/testkit-b6'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import type { renderScreen } from '@/test/renderScreen'
import type { DriveFile, DriveFolder, DriveSpace } from '@/types/drive'

import { createFile, createFolder, createSpace, createVersion, personalSpace } from '../../../e2e/factories/drive.factory'

// 행 렌더 횟수 — DrivePressRow 를 얇게 감싸 호출될 때마다 센다(행이 다시 그려지면 이 함수가 다시 불린다, WP-2537). 다른 테스트에는 그대로 통과시킨다.
const rowRenders = vi.hoisted(() => ({ count: 0, recording: false, countTextAtRender: [] as (string | null)[] }))
vi.mock('@/components/drive/DrivePressRow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/drive/DrivePressRow')>()
  return {
    ...actual,
    DrivePressRow: (props: Parameters<typeof actual.DrivePressRow>[0]) => {
      rowRenders.count++
      // 행이 그려지는 순간 화면(DOM)에 떠 있는 「N개 중 M개」 — 행 렌더가 긴급 렌더와 같은 커밋인지 뒤로 미뤄졌는지 가른다(WP-2792).
      // 이 값을 쓰는 테스트 하나만 recording 을 켠다 — 나머지 행 렌더마다 DOM 을 뒤지지 않게.
      if (rowRenders.recording) rowRenders.countTextAtRender.push(document.querySelector('[data-testid="drive-filter-count"]')?.textContent ?? null)
      return actual.DrivePressRow(props)
    },
  }
})

// 거르기 줄이 커밋될 때마다(레이아웃 효과 — 같은 커밋 안, 다음 커밋 전) 건수 칸 글자와 그때의 행 수를 적는다(WP-2880).
// 좁히는 방향은 남는 행이 메모돼 다시 그려지지 않으므로 행 렌더 순간 대신 「건수가 바뀐 커밋에 행이 몇 개 있었나」로 지연 렌더를 가른다.
const filterCommits = vi.hoisted(() => ({ recording: false, log: [] as { countText: string | null; rows: number }[] }))
vi.mock('@/components/filter/FilterLine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/filter/FilterLine')>()
  const { useLayoutEffect } = await import('react')
  return {
    ...actual,
    FilterLine: (props: Parameters<typeof actual.FilterLine>[0]) => {
      useLayoutEffect(() => {
        if (!filterCommits.recording) return
        filterCommits.log.push({
          countText: document.querySelector('[data-testid="drive-filter-count"]')?.textContent ?? null,
          rows: document.querySelectorAll('[data-testid^="drive-row-file-"]').length,
        })
      })
      return actual.FilterLine(props)
    },
  }
})

afterEach(() => {
  filterCommits.recording = false
  filterCommits.log = []
  rowRenders.count = 0
  rowRenders.recording = false
  rowRenders.countTextAtRender = []
})

const SPACE_ID = 1

type Items = { folders: DriveFolder[]; files: DriveFile[] }
type User = ReturnType<typeof renderScreen>['user']

/** 공간 화면을 띄우고 목록이 그려질 때까지 기다린다. team 으로 공간 상세(보관·역할)를 바꾼다. */
async function openDrive(items: Items | (() => Items), { team = createSpace(), handlers = [] as RequestHandler[] } = {}) {
  const spaces: DriveSpace[] = [personalSpace(), team]
  const view = renderDrivePage(SPACE_ID, { handlers: [...handlers, ...driveBaseHandlers({ spaces, items })] })
  await screen.findByTestId('drive-page', {}, { timeout: PAGE_LOAD_TIMEOUT })
  return view
}

/** 행(listitem)을 이름으로 찾는다. */
async function rowOf(name: string) {
  return (await screen.findByText(name)).closest('li') as HTMLElement
}

/** 행 ⋯ 더보기를 연다 — ⋯ 는 hover 때만 보이지만(E2E @input) DOM 에는 있어 바로 누른다. */
async function openRowMenu(user: User, name: string) {
  const row = await rowOf(name)
  await user.click(within(row).getByRole('button', { name: `${name} 더보기` }))
  return screen.findByRole('menu')
}

/** 좁은 목록 흉내(WP-3508) — jsdom 은 컨테이너 쿼리를 계산하지 못해 인라인 단추 묶음의 display 를 직접 바꾼다. 실제 폭 판정은 E2E(@layout)가 본다. */
function setInlineHidden(row: HTMLElement, hidden: boolean) {
  row.querySelector<HTMLElement>('[data-inline-actions]')!.style.display = hidden ? 'none' : ''
}

/** ⋯ 메뉴를 열어 항목 글자를 차례대로 읽고 닫는다. */
async function menuLabels(user: User, name: string) {
  const menu = await openRowMenu(user, name)
  const labels = within(menu).getAllByRole('menuitem').map((m) => m.textContent)
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
  return labels
}

describe('행 ⋯ 메뉴', () => {
  // WP-3508: 목록이 좁으면 인라인 단추가 숨어, 그 작업을 ⋯ 메뉴가 대신 담는다. 넓으면 지금처럼 메뉴에서 빠진다.
  test('목록이 좁아 인라인 단추가 숨으면 ⋯ 메뉴에 그 작업이 들어가고, 넓어지면 다시 빠진다', async () => {
    const { user } = await openDrive({ folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: '보고서.pdf' })] })
    const fileRow = await rowOf('보고서.pdf')
    const folderRow = await rowOf('문서')
    const wideFile = ['링크 복사', '채팅·이슈로 보내기', '별표', '이름 변경', '이동', '복사', '버전 이력', '삭제']
    const wideFolder = ['링크 복사', '채팅·이슈로 보내기', '별표', '공유 링크', '이름 변경', '복사', '삭제']
    expect(await menuLabels(user, '보고서.pdf')).toEqual(wideFile)
    expect(await menuLabels(user, '문서')).toEqual(wideFolder)

    setInlineHidden(fileRow, true)
    setInlineHidden(folderRow, true)
    expect(await menuLabels(user, '보고서.pdf')).toEqual(['다운로드', '링크 복사', '채팅·이슈로 보내기', '별표', '공유 링크', '이름 변경', '이동', '복사', '버전 이력', '삭제'])
    expect(await menuLabels(user, '문서')).toEqual(['링크 복사', '채팅·이슈로 보내기', '별표', '공유 링크', '이름 변경', '이동', '복사', '삭제'])

    setInlineHidden(fileRow, false)
    setInlineHidden(folderRow, false)
    expect(await menuLabels(user, '보고서.pdf')).toEqual(wideFile)
    expect(await menuLabels(user, '문서')).toEqual(wideFolder)
  })

  // WP-3508: 메뉴로 옮긴 작업도 같은 목록에서 나오므로 비활성 조건이 그대로다.
  test('유실 파일은 좁은 ⋯ 메뉴에서도 다운로드·공유 링크가 비활성이다', async () => {
    const { user } = await openDrive({ folders: [], files: [createFile({ id: 22, name: 'lost.txt', available: false })] })
    setInlineHidden(await rowOf('lost.txt'), true)
    const menu = await openRowMenu(user, 'lost.txt')
    for (const name of ['다운로드', '공유 링크']) expect(within(menu).getByRole('menuitem', { name })).toHaveAttribute('data-disabled')
  })

  // WP-363: 파일·폴더 ⋯ 메뉴 순서는 모바일 시트와 같고, 삭제는 구분선 아래 맨 끝(destructive). 폴더 삭제는 확인 뒤 DELETE.
  test('파일·폴더 ⋯ 메뉴 순서와 맨 끝 삭제, 폴더 삭제는 확인 뒤 DELETE 하고 목록에서 빠진다', async () => {
    const state: Items = { folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] }
    let deletes = 0
    const { user } = await openDrive(() => state, {
      handlers: [
        http.delete(`${API}/folders/10`, () => {
          deletes++
          state.folders = []
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    let menu = await openRowMenu(user, 'memo.txt')
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['링크 복사', '채팅·이슈로 보내기', '별표', '이름 변경', '이동', '복사', '버전 이력', '삭제'])
    expect(within(menu).getAllByRole('separator')).toHaveLength(1)
    expect(within(menu).getByRole('separator').nextElementSibling).toHaveTextContent('삭제')
    expect(within(menu).getByRole('menuitem', { name: '삭제' })).toHaveAttribute('data-variant', 'destructive')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())

    menu = await openRowMenu(user, '문서')
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['링크 복사', '채팅·이슈로 보내기', '별표', '공유 링크', '이름 변경', '복사', '삭제'])
    expect(within(menu).getByRole('separator').nextElementSibling).toHaveTextContent('삭제')
    await user.click(within(menu).getByRole('menuitem', { name: '삭제' }))
    expect(await screen.findByTestId('drive-confirm-dialog')).toHaveTextContent('폴더를 휴지통으로 보낼까요?')
    await user.click(screen.getByTestId('drive-confirm-confirm'))
    await waitFor(() => expect(screen.queryByRole('button', { name: '문서' })).not.toBeInTheDocument())
    expect(deletes).toBe(1)
  })

  // #135: 파일 삭제는 확인 대화상자를 거치고, 취소하면 DELETE 없이 파일이 남는다.
  test('파일 삭제 확인에서 취소하면 DELETE 하지 않는다', async () => {
    let calls = 0
    const { user } = await openDrive({ folders: [], files: [createFile({ id: 20, name: 'memo.txt' })] }, {
      handlers: [
        http.delete(`${API}/files/20`, () => {
          calls++
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    const menu = await openRowMenu(user, 'memo.txt')
    await user.click(within(menu).getByRole('menuitem', { name: '삭제' }))
    await screen.findByTestId('drive-confirm-dialog')
    await user.click(screen.getByTestId('drive-confirm-cancel'))
    await waitFor(() => expect(screen.queryByTestId('drive-confirm-dialog')).not.toBeInTheDocument())
    expect(calls).toBe(0)
    expect(screen.getByText('memo.txt')).toBeInTheDocument()
  })

  // WP-3466: 닫히는 애니메이션 동안 대상이 남아 문구가 그대로여야 하고, 닫히는 창의 확인은 아무것도 하지 않아야 한다.
  test.each([
    ['취소', 0, 'drive-confirm-cancel'],
    ['확인', 1, 'drive-confirm-confirm'],
  ])('파일 삭제 확인 창을 %s(으)로 닫는 동안 문구가 그대로고, 다시 눌러도 DELETE 는 %s번이다(WP-3466)', async (_how, count, closeId) => {
    keepClosingDialogContent()
    let calls = 0
    const { user } = await openDrive({ folders: [], files: [createFile({ id: 20, name: 'memo.txt' })] }, {
      handlers: [
        http.delete(`${API}/files/20`, () => {
          calls++
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    const menu = await openRowMenu(user, 'memo.txt')
    await user.click(within(menu).getByRole('menuitem', { name: '삭제' }))
    const dialog = await screen.findByTestId('drive-confirm-dialog')
    expect(dialog).toHaveTextContent('파일 삭제')
    expect(dialog).toHaveTextContent('파일을 휴지통으로 보낼까요? 30일 후 자동 삭제됩니다.')
    expect(within(dialog).getByTestId('drive-confirm-confirm')).toHaveTextContent('삭제')
    const before = dialog.textContent
    fireEvent.click(screen.getByTestId(closeId))
    expect(dialog).toHaveAttribute('data-state', 'closed')
    expect(dialog.textContent).toBe(before)
    fireEvent.click(within(dialog).getByTestId('drive-confirm-confirm'))
    await settle()
    expect(calls).toBe(count)
  })
})

describe('공간 권한', () => {
  // WP-363·WP-364: 보관된 공간 — 폴더 행 인라인 이동과 ⋯ 의 이름 변경·복사·삭제가 비활성, 읽기 전용 배너, 끌어 옮기기도 켜지 않는다.
  test('보관된 공간은 폴더 쓰기 작업이 비활성이고 끌어 옮기기를 켜지 않는다', async () => {
    const { user } = await openDrive(
      { folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] },
      { team: createSpace({ archived: true }) },
    )
    expect(await screen.findByTestId('drive-readonly-banner')).toBeInTheDocument()
    const row = await rowOf('문서')
    await waitFor(() => expect(within(row).getByRole('button', { name: '문서 이동' })).toBeDisabled())
    const menu = await openRowMenu(user, '문서')
    for (const name of ['이름 변경', '복사', '삭제']) expect(within(menu).getByRole('menuitem', { name })).toHaveAttribute('data-disabled')
    expect(screen.getByTestId('drive-row-file-20')).not.toHaveAttribute('aria-roledescription')
  })

  // WP-602: 팀 공간 VIEWER — 새 폴더·업로드·공유·이동이 없고, 파일은 다운로드와 ⋯ 의 링크·버전 이력만 남는다.
  // 구성원용 앱 링크(링크 복사·채팅·이슈로 보내기, WP-1236)는 볼 수 있으면 쓸 수 있어 폴더에도 ⋯ 가 생긴다.
  test('VIEWER 팀 공간은 쓰기 버튼 없이 다운로드·링크·버전 이력만 보인다', async () => {
    const { user } = await openDrive(
      { folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: '보고서.pdf' })] },
      { team: createSpace({ role: 'VIEWER' }) },
    )
    expect(await screen.findByTestId('drive-viewer-banner')).toBeInTheDocument()
    expect(screen.queryByTestId('drive-new-folder')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drive-upload')).not.toBeInTheDocument()
    const folderRow = await rowOf('문서')
    expect(within(folderRow).queryAllByRole('button', { name: /이동/ })).toHaveLength(0)
    const folderMenu = await openRowMenu(user, '문서')
    expect(within(folderMenu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['링크 복사', '채팅·이슈로 보내기', '별표'])
    await user.keyboard('{Escape}')
    const fileRow = await rowOf('보고서.pdf')
    expect(within(fileRow).getByRole('button', { name: /다운로드/ })).toBeInTheDocument()
    expect(within(fileRow).queryByTestId('share-link-btn')).not.toBeInTheDocument()
    const menu = await openRowMenu(user, '보고서.pdf')
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['링크 복사', '채팅·이슈로 보내기', '별표', '버전 이력'])
  })
})

describe('파일 이름 변경', () => {
  /** PATCH /files/70 — 이름이 conflict 면 409, 아니면 state 를 바꿔 200. 받은 본문은 bodies 에 쌓는다. */
  function renameApi(state: Items, { conflict = '', fail400 = false } = {}) {
    const bodies: { name: string }[] = []
    const handler = http.patch(`${API}/files/70`, async ({ request }) => {
      const body = (await request.json()) as { name: string }
      bodies.push(body)
      if (fail400) {
        return HttpResponse.json({ status: 400, error: 'Bad Request', message: '파일 이름에 / \\ 나 제어 문자는 쓸 수 없고, . 이나 .. 만으로 지을 수 없습니다.' }, { status: 400 })
      }
      if (body.name === conflict) {
        return HttpResponse.json({ status: 409, error: 'Conflict', message: `같은 폴더에 이미 '${body.name}' 이름이 있습니다.` }, { status: 409 })
      }
      state.files = state.files.map((f) => (f.id === 70 ? { ...f, name: body.name } : f))
      return HttpResponse.json(state.files.find((f) => f.id === 70))
    })
    return { bodies, handler }
  }

  async function openRename(user: User, name: string) {
    const menu = await openRowMenu(user, name)
    await user.click(within(menu).getByRole('menuitem', { name: '이름 변경' }))
    return screen.findByTestId('rename-dialog-input')
  }

  async function setName(user: User, input: HTMLElement, value: string) {
    await user.clear(input)
    await user.click(input)
    if (value) await user.paste(value)
  }

  // 409(같은 이름) — 대화상자를 유지한 채 서버 문구를 인라인으로(aria-invalid), 입력하면 지워지고 다른 이름으로 저장되면 목록 반영.
  test('같은 이름(409)은 인라인으로 알리고, 고쳐서 저장하면 목록에 반영된다', async () => {
    const state: Items = { folders: [], files: [createFile({ id: 70, name: 'memo.txt' }), createFile({ id: 71, name: 'notes.txt' })] }
    const api = renameApi(state, { conflict: 'notes.txt' })
    const { user } = await openDrive(() => state, { handlers: [api.handler] })
    const input = await openRename(user, 'memo.txt')
    await setName(user, input, 'notes.txt')
    await user.click(screen.getByTestId('rename-dialog-confirm'))
    expect(await screen.findByTestId('rename-dialog-error')).toHaveTextContent("같은 폴더에 이미 'notes.txt' 이름이 있습니다.")
    expect(input).toHaveAttribute('aria-invalid', 'true')

    await setName(user, input, 'notes-2.txt')
    expect(screen.queryByTestId('rename-dialog-error')).not.toBeInTheDocument()
    await user.click(screen.getByTestId('rename-dialog-confirm'))
    await waitFor(() => expect(screen.queryByTestId('rename-dialog-input')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('drive-row-file-70')).toHaveTextContent('notes-2.txt'))
    expect(api.bodies).toEqual([{ name: 'notes.txt' }, { name: 'notes-2.txt' }])
  })

  // 중복이 아닌 실패(400)도 서버 문구를 그대로 인라인으로 보이고 대화상자를 유지한다.
  test('다른 실패(400)도 서버 문구를 인라인으로 보인다', async () => {
    const state: Items = { folders: [], files: [createFile({ id: 70, name: 'memo.txt' })] }
    const api = renameApi(state, { fail400: true })
    const { user } = await openDrive(() => state, { handlers: [api.handler] })
    const input = await openRename(user, 'memo.txt')
    await setName(user, input, '..')
    await user.click(screen.getByTestId('rename-dialog-confirm'))
    expect(await screen.findByTestId('rename-dialog-error')).toHaveTextContent('제어 문자는 쓸 수 없고')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  // 빈 이름이면 「이름 변경」 버튼 비활성, 이름 그대로면 요청 없이 닫힌다.
  test('빈 이름은 버튼 비활성, 그대로인 이름은 요청 없이 닫힌다', async () => {
    const state: Items = { folders: [], files: [createFile({ id: 70, name: 'memo.txt' })] }
    const api = renameApi(state)
    const { user } = await openDrive(() => state, { handlers: [api.handler] })
    const input = await openRename(user, 'memo.txt')
    expect(screen.getByTestId('rename-dialog-confirm')).toHaveTextContent('이름 변경')
    await setName(user, input, '   ')
    expect(screen.getByTestId('rename-dialog-confirm')).toBeDisabled()
    await setName(user, input, 'memo.txt')
    await user.click(screen.getByTestId('rename-dialog-confirm'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.bodies).toHaveLength(0)
  })
})

describe('원본 유실 파일', () => {
  // #739: 정상 파일은 배지 없이 눌러 미리보기, 유실 파일은 「원본 유실」 배지 + 누르면 미리보기 대신 안내.
  test('정상 파일은 미리보기가 열리고, 유실 파일은 배지와 안내만 보인다', async () => {
    const { user } = await openDrive(
      { folders: [], files: [createFile({ id: 20, name: 'ok.txt', available: true }), createFile({ id: 21, name: 'lost.txt', available: false })] },
      {
        handlers: [
          http.get(`${API}/files/20/content`, () => new HttpResponse('hello', { headers: { 'Content-Type': 'text/plain' } })),
          ...fileSideHandlers(20),
        ],
      },
    )
    const okRow = await rowOf('ok.txt')
    expect(within(okRow).queryByTestId('missing-blob-badge')).not.toBeInTheDocument()
    expect(within(await rowOf('lost.txt')).getByTestId('missing-blob-badge')).toHaveTextContent('원본 유실')

    await user.click(screen.getByRole('button', { name: 'lost.txt' }))
    expect(await screen.findByText('이 파일의 원본이 유실되어 열거나 내려받을 수 없습니다.')).toBeInTheDocument()
    expect(screen.queryByTestId('preview-body')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'ok.txt' }))
    expect(await screen.findByTestId('preview-body')).toBeInTheDocument()
  })

  // #739: 유실 파일의 인라인 다운로드·공유 링크와 ⋯ 복사는 비활성, 이동(메타데이터만)은 허용.
  test('유실 파일은 다운로드·공유·복사가 비활성이고 이동은 된다', async () => {
    const { user } = await openDrive({ folders: [], files: [createFile({ id: 22, name: 'lost2.txt', available: false })] })
    const row = await rowOf('lost2.txt')
    expect(within(row).getByRole('button', { name: 'lost2.txt 다운로드' })).toBeDisabled()
    expect(within(row).getByRole('button', { name: 'lost2.txt 공유 링크' })).toBeDisabled()
    const menu = await openRowMenu(user, 'lost2.txt')
    expect(within(menu).getByRole('menuitem', { name: '복사' })).toHaveAttribute('data-disabled')
    expect(within(menu).getByRole('menuitem', { name: '이동' })).not.toHaveAttribute('data-disabled')
  })
})

describe('버전 이력', () => {
  const versions = [
    createVersion({ versionNo: 2, fileId: 11, sizeBytes: 2048, createdAt: '2026-06-21T01:00:00Z', current: true }),
    // 1024바이트 미만 — 「0KB」로 잘못 보이던 회귀(#792).
    createVersion({ versionNo: 1, fileId: 10, sizeBytes: 100, current: false }),
  ]

  /** extra 핸들러는 기본 응답보다 앞에 둔다 — 실패·지연 응답을 끼울 때 쓴다(WP-3418). */
  async function openVersions(onRollback: () => void, extra: RequestHandler[] = [], beforeOpen: () => void = () => {}) {
    const file = createFile({ id: 5, name: 'doc.txt', versionCount: 2 })
    const view = await openDrive({ folders: [], files: [file] }, {
      handlers: [
        ...extra,
        http.get(`${API}/files/5/versions`, () => HttpResponse.json(versions)),
        http.post(`${API}/files/5/versions/1/rollback`, () => {
          onRollback()
          return HttpResponse.json({ ...file, versionCount: 3 })
        }),
      ],
    })
    expect(await screen.findByTestId('version-badge')).toHaveTextContent('v2')
    beforeOpen()
    return { ...view, modal: await openModal(view.user) }
  }

  /** 행 ⋯ 메뉴 「버전 이력」으로 창을 연다. */
  async function openModal(user: User) {
    const menu = await openRowMenu(user, 'doc.txt')
    await user.click(within(menu).getByRole('menuitem', { name: '버전 이력' }))
    return screen.findByTestId('version-history-modal')
  }

  // #79·#792·#829·#815: 버전 행(현재 표시·크기 포맷), 닫기 버튼 하나·하단 「취소」, 롤백은 확인을 거쳐서만 요청한다.
  test('버전 행·크기를 보이고, 롤백은 확인 뒤에만 요청하며 모달은 유지된다', async () => {
    let rollbacks = 0
    const { user, modal } = await openVersions(() => rollbacks++)
    expect(within(modal).getAllByRole('button', { name: '닫기' })).toHaveLength(1)
    expect(within(modal).getAllByRole('button', { name: '취소' })).toHaveLength(1)
    const v2 = await screen.findByTestId('version-row-2')
    expect(v2).toHaveTextContent('현재')
    expect(v2).toHaveTextContent('2.0 KB')
    expect(screen.getByTestId('version-row-1')).toHaveTextContent('100 B')
    expect(screen.getByTestId('version-row-1')).not.toHaveTextContent('0KB')

    await user.click(screen.getByTestId('rollback-1'))
    const confirm = await screen.findByTestId('rollback-confirm-dialog')
    // WP-1109: 실제 동작(고른 버전을 복사해 새 버전을 하나 쌓고 기존 버전은 남김)대로 안내하고, 「v1으로」 같은 틀린 조사를 쓰지 않는다.
    expect(confirm).toHaveTextContent('v1 내용으로 롤백')
    expect(confirm).toHaveTextContent('v1 내용을 복사해 새 버전 하나를 만들고 현재 버전으로 둡니다')
    expect(confirm).toHaveTextContent('기존 버전은 이력에 그대로 남습니다')
    expect(confirm).not.toHaveTextContent('새 버전으로 보존')
    expect(confirm).not.toHaveTextContent(/v\d+으로/)
    expect(rollbacks).toBe(0)
    await user.click(screen.getByTestId('rollback-confirm-action'))
    await waitFor(() => expect(rollbacks).toBe(1))
    await waitFor(() => expect(screen.queryByTestId('rollback-confirm-dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('version-history-modal')).toBeInTheDocument()
  })

  // #815: 롤백 확인에서 취소하면 요청하지 않고 v2 가 계속 현재다.
  test('롤백 확인에서 취소하면 요청하지 않는다', async () => {
    let rollbacks = 0
    const { user } = await openVersions(() => rollbacks++)
    await user.click(await screen.findByTestId('rollback-1'))
    const dialog = await screen.findByTestId('rollback-confirm-dialog')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('rollback-confirm-dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('version-history-modal')).toBeInTheDocument()
    expect(rollbacks).toBe(0)
    expect(screen.getByTestId('version-row-2')).toHaveTextContent('현재')
  })

  /** v1 롤백 — 행 단추를 누르고 확인창까지 누른다. */
  async function rollbackV1(user: User) {
    await user.click(await screen.findByTestId('rollback-1'))
    await screen.findByTestId('rollback-confirm-dialog')
    await user.click(screen.getByTestId('rollback-confirm-action'))
  }

  /** 목록 GET — failOn 번째 호출만 500, 나머지는 정상 목록. */
  function versionsFailingOn(failOn: number) {
    let calls = 0
    return http.get(`${API}/files/5/versions`, () =>
      ++calls === failOn ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(versions),
    )
  }

  // WP-3418: 실패를 삼키면 아무 반응이 없거나 빈 창이 떠 사용자가 알 수 없다.
  test('롤백에 실패하면 알리고 목록은 그대로이며 다시 롤백할 수 있다', async () => {
    const { user } = await openVersions(() => {}, [
      http.post(`${API}/files/5/versions/1/rollback`, () => new HttpResponse(null, { status: 500 })),
    ])
    await rollbackV1(user)
    expect(await screen.findByText('이 버전으로 롤백하지 못했습니다')).toBeInTheDocument()
    expect(screen.getByTestId('version-row-2')).toHaveTextContent('현재')
    expect(screen.getByTestId('version-row-1')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('rollback-1')).toBeEnabled())
  })

  test('롤백 뒤 목록만 새로 받지 못하면 롤백 실패라 하지 않고 목록 위에 다시 시도를 보인다', async () => {
    let rollbacks = 0
    const { user } = await openVersions(() => rollbacks++, [versionsFailingOn(2)])
    await rollbackV1(user)
    const error = await screen.findByTestId('version-history-error')
    expect(error).toHaveTextContent('버전 이력을 새로 고치지 못했습니다')
    expect(screen.getByTestId('version-row-2')).toBeInTheDocument()
    expect(rollbacks).toBe(1)
    expect(screen.queryByText('이 버전으로 롤백하지 못했습니다')).not.toBeInTheDocument()
    // 옛 목록인 동안에는 롤백이 다시 눌리지 않고, 새로 받으면 풀린다.
    await waitFor(() => expect(screen.getByTestId('rollback-1')).toBeDisabled())
    await user.click(within(error).getByRole('button', { name: /다시 시도/ }))
    await waitFor(() => expect(screen.queryByTestId('version-history-error')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('rollback-1')).toBeEnabled())
  })

  test('다운로드에 실패하면 알린다', async () => {
    const { user } = await openVersions(() => {}, [
      http.get(`${API}/files/5/versions/1/download`, () => new HttpResponse(null, { status: 500 })),
    ])
    const row = await screen.findByTestId('version-row-1')
    await user.click(within(row).getByRole('button', { name: '다운로드' }))
    expect(await screen.findByText('파일을 내려받지 못했습니다')).toBeInTheDocument()
  })

  test('목록을 불러오지 못하면 창 안에 실패를 보이고, 다시 시도하면 목록이 나온다', async () => {
    const { user } = await openVersions(() => {}, [versionsFailingOn(1)])
    const error = await screen.findByTestId('version-history-error')
    expect(error).toHaveTextContent('버전 이력을 불러오지 못했습니다')
    expect(screen.queryByTestId('version-row-2')).not.toBeInTheDocument()
    await user.click(within(error).getByRole('button', { name: /다시 시도/ }))
    expect(await screen.findByTestId('version-row-2')).toBeInTheDocument()
    expect(screen.queryByTestId('version-history-error')).not.toBeInTheDocument()
  })

  test('목록을 받는 동안 「불러오는 중…」을 보인다', async () => {
    const hold = gate()
    const { modal } = await openVersions(() => {}, [
      http.get(`${API}/files/5/versions`, async () => {
        await hold.promise
        return HttpResponse.json(versions)
      }),
    ])
    expect(within(modal).getByText('불러오는 중…')).toBeInTheDocument()
    hold.release()
    expect(await screen.findByTestId('version-row-2')).toBeInTheDocument()
    expect(within(modal).queryByText('불러오는 중…')).not.toBeInTheDocument()
  })

  /** 롤백이 반영된 목록 — v1 을 복사한 v3 이 현재다. */
  const rolledBack = [createVersion({ versionNo: 3, fileId: 12, sizeBytes: 100, current: true }), ...versions.map((v) => ({ ...v, current: false }))]

  // 서버는 롤백했는데 응답만 끊기면, 옛 목록을 그대로 둘 때 사용자가 또 눌러 버전이 하나 더 쌓인다.
  test('롤백 응답이 끊겨도 목록을 다시 받아 실제로 된 결과를 보인다', async () => {
    let calls = 0
    const { user } = await openVersions(() => {}, [
      http.post(`${API}/files/5/versions/1/rollback`, () => HttpResponse.error()),
      http.get(`${API}/files/5/versions`, () => HttpResponse.json(++calls === 1 ? versions : rolledBack)),
    ])
    await rollbackV1(user)
    // 롤백됐는지 모르므로 실패라 하거나 다시 시도하라고 하지 않는다.
    expect(await screen.findByText('롤백 결과를 확인하지 못했습니다. 네트워크 연결을 확인하고, 새로 받은 목록에서 현재 버전을 확인하세요')).toBeInTheDocument()
    expect(screen.queryByText(/이 버전으로 롤백하지 못했습니다/)).not.toBeInTheDocument()
    expect(await screen.findByTestId('version-row-3')).toHaveTextContent('현재')
    expect(screen.getByTestId('version-row-2')).not.toHaveTextContent('현재')
  })

  // 중간 서버가 기다리다 끊으면(504) 서버의 롤백은 끝났을 수 있다.
  test('롤백이 504 로 끝나면 실패라 하지 않고 결과를 모른다고 알린다', async () => {
    const { user } = await openVersions(() => {}, [
      http.post(`${API}/files/5/versions/1/rollback`, () => new HttpResponse(null, { status: 504 })),
    ])
    await rollbackV1(user)
    expect(await screen.findByText(/^롤백 결과를 확인하지 못했습니다/)).toBeInTheDocument()
    expect(screen.queryByText(/이 버전으로 롤백하지 못했습니다/)).not.toBeInTheDocument()
  })

  test('롤백 뒤 목록을 받는 중에 닫았다 다시 열어도 옛 목록을 보이지 않는다', async () => {
    let calls = 0
    const hold = gate()
    const { user, modal } = await openVersions(() => {}, [
      http.get(`${API}/files/5/versions`, async () => {
        if (++calls === 1) return HttpResponse.json(versions)
        await hold.promise
        return HttpResponse.json(rolledBack)
      }),
    ])
    await rollbackV1(user)
    await waitFor(() => expect(calls).toBe(2))
    await user.click(within(modal).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('version-history-modal')).not.toBeInTheDocument())

    const reopened = await openModal(user)
    expect(within(reopened).getByText('불러오는 중…')).toBeInTheDocument()
    expect(screen.queryByTestId('version-row-2')).not.toBeInTheDocument()
    hold.release()
    expect(await screen.findByTestId('version-row-3')).toHaveTextContent('현재')
  })

  test('목록 실패 안내에 서버가 준 사유를 함께 보인다', async () => {
    await openVersions(() => {}, [
      http.get(`${API}/files/5/versions`, () => HttpResponse.json({ status: 404, message: '파일을 찾을 수 없습니다.' }, { status: 404 })),
    ])
    expect(await screen.findByTestId('version-history-error')).toHaveTextContent('파일을 찾을 수 없습니다.')
  })

  // 연결이 끊긴 채 열면 조회가 멈춰(paused) 「불러오는 중…」에 머물면 안 된다.
  test('오프라인으로 창을 열면 실패 안내와 다시 시도를 보인다', async () => {
    onTestFinished(() => act(() => onlineManager.setOnline(true)))
    await openVersions(
      () => {},
      [http.get(`${API}/files/5/versions`, () => HttpResponse.error())],
      // 드라이브 목록은 받은 뒤에 끊는다.
      () => act(() => onlineManager.setOnline(false)),
    )
    const error = await screen.findByTestId('version-history-error')
    expect(error).toHaveTextContent('버전 이력을 불러오지 못했습니다')
    expect(within(error).getByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
  })

  test('다시 시도하는 동안 실패 안내가 남는다', async () => {
    let calls = 0
    const hold = gate()
    const { user } = await openVersions(() => {}, [
      http.get(`${API}/files/5/versions`, async () => {
        if (++calls === 1) return new HttpResponse(null, { status: 500 })
        await hold.promise
        return HttpResponse.json(versions)
      }),
    ])
    await clickRetryAndExpectErrorKept(user, 'version-history-error', () => calls)
    hold.release()
    expect(await screen.findByTestId('version-row-2')).toBeInTheDocument()
  })

  // 다시 열 때 옛 목록을 잠깐이라도 보이면 지난 버전을 현재로 알고 누를 수 있다.
  test('창을 닫았다 다시 열면 옛 목록 대신 「불러오는 중…」 뒤 새 목록을 보인다', async () => {
    let calls = 0
    const hold = gate()
    const { user, modal } = await openVersions(() => {}, [
      http.get(`${API}/files/5/versions`, async () => {
        if (++calls === 1) return HttpResponse.json(versions)
        await hold.promise
        return HttpResponse.json([createVersion({ versionNo: 3, fileId: 12, current: true }), { ...versions[0], current: false }])
      }),
    ])
    expect(await screen.findByTestId('version-row-1')).toBeInTheDocument()
    await user.click(within(modal).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByTestId('version-history-modal')).not.toBeInTheDocument())

    const reopened = await openModal(user)
    await waitFor(() => expect(calls).toBe(2))
    expect(within(reopened).getByText('불러오는 중…')).toBeInTheDocument()
    expect(screen.queryByTestId('version-row-1')).not.toBeInTheDocument()
    hold.release()
    expect(await screen.findByTestId('version-row-3')).toBeInTheDocument()
  })

  // 다운로드 오류 본문은 Blob 이라 비동기로 읽어야 서버 사유가 보인다.
  test('다운로드 실패에 서버의 한국어 사유가 있으면 그 문구를 알린다', async () => {
    const message = '원본 파일이 없어 내려받을 수 없습니다.'
    const { user } = await openVersions(() => {}, [
      http.get(`${API}/files/5/versions/1/download`, () => HttpResponse.json({ status: 404, error: 'Not Found', message }, { status: 404 })),
    ])
    const row = await screen.findByTestId('version-row-1')
    await user.click(within(row).getByRole('button', { name: '다운로드' }))
    expect(await screen.findByText(message)).toBeInTheDocument()
  })
})

describe('보기 전용 버전 이력', () => {
  // WP-582: 보기 전용 멤버도 버전 이력은 보지만 롤백 버튼은 없다.
  test('VIEWER 는 버전 이력을 보되 롤백이 없다', async () => {
    const { user } = await openDrive({ folders: [], files: [createFile({ id: 20, name: '주간 회의록.docx' })] }, {
      team: createSpace({ role: 'VIEWER' }),
      handlers: [
        http.get(`${API}/files/20/versions`, () =>
          HttpResponse.json([createVersion({ versionNo: 2, fileId: 102, current: true }), createVersion({ versionNo: 1, fileId: 101, current: false })]),
        ),
      ],
    })
    const menu = await openRowMenu(user, '주간 회의록.docx')
    await user.click(within(menu).getByRole('menuitem', { name: '버전 이력' }))
    expect(await screen.findByTestId('version-row-1')).toBeInTheDocument()
    expect(screen.queryByTestId('rollback-1')).not.toBeInTheDocument()
  })
})

describe('여러 개 선택', () => {
  const FOLDER = createFolder({ id: 10, name: '문서' })
  const FILE = createFile({ id: 20, name: 'memo.txt' })

  // 선택 개수 툴바, 해제하면 사라짐, 전체 선택/해제, 체크박스 접근 이름(#800).
  test('체크하면 툴바에 개수가 보이고, 전체 선택·해제와 체크박스 이름이 맞다', async () => {
    const { user } = await openDrive({ folders: [FOLDER], files: [FILE] })
    expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument()
    expect(await screen.findByRole('checkbox', { name: '문서 선택' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '전체 선택' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'memo.txt 선택' })).toBeInTheDocument()

    await user.click(screen.getByTestId('select-folder-10'))
    expect(screen.getByTestId('bulk-toolbar')).toHaveTextContent('선택 1개')
    // 일부만 고르면 전체선택이 「일부 선택」(WP-1071)
    expect(screen.getByTestId('select-all')).toBePartiallyChecked()
    await user.click(screen.getByTestId('select-file-20'))
    expect(screen.getByTestId('select-all')).not.toBePartiallyChecked()
    // 일부 선택에서 누르면 전체를 고른다
    await user.click(screen.getByTestId('select-file-20'))
    expect(screen.getByTestId('select-all')).toBePartiallyChecked()
    await user.click(screen.getByTestId('select-all'))
    expect(screen.getByTestId('bulk-toolbar')).toHaveTextContent('선택 2개')
    expect(screen.getByTestId('select-all')).not.toBePartiallyChecked()
    await user.click(screen.getByTestId('bulk-clear'))
    expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument()

    await user.click(screen.getByTestId('select-all'))
    expect(screen.getByTestId('bulk-toolbar')).toHaveTextContent('선택 2개')
    expect(screen.getByTestId('select-folder-10')).toBeChecked()
    expect(screen.getByTestId('select-file-20')).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '전체 선택 해제' })).toBeInTheDocument()
    await user.click(screen.getByTestId('select-all'))
    expect(screen.queryByTestId('bulk-toolbar')).not.toBeInTheDocument()
  })

  // 벌크 삭제(확인 뒤 DELETE body)·이동(폴더 창 → PATCH items/move)·ZIP(POST download-zip) 이 선택한 id 를 보낸다.
  test('벌크 삭제·이동·ZIP 이 선택한 fileIds/folderIds 를 보낸다', async () => {
    const bodies: Record<string, unknown[]> = { delete: [], move: [], zip: [] }
    const { user } = await openDrive({ folders: [FOLDER], files: [FILE] }, {
      handlers: [
        http.delete(`${API}/spaces/${SPACE_ID}/items`, async ({ request }) => {
          bodies.delete.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        }),
        http.patch(`${API}/spaces/${SPACE_ID}/items/move`, async ({ request }) => {
          bodies.move.push(await request.json())
          return new HttpResponse(null, { status: 204 })
        }),
        http.post(`${API}/spaces/${SPACE_ID}/download-zip`, async ({ request }) => {
          bodies.zip.push(await request.json())
          return new HttpResponse(new Blob(['zip']), { headers: { 'Content-Type': 'application/zip' } })
        }),
      ],
    })
    await user.click(await screen.findByTestId('select-folder-10'))
    await user.click(screen.getByTestId('select-file-20'))
    await user.click(screen.getByTestId('bulk-zip'))
    await waitFor(() => expect(bodies.zip).toEqual([{ fileIds: [20], folderIds: [10] }]))

    await user.click(screen.getByTestId('bulk-delete'))
    await screen.findByTestId('drive-confirm-dialog')
    await user.click(screen.getByTestId('drive-confirm-confirm'))
    await waitFor(() => expect(bodies.delete).toEqual([{ fileIds: [20], folderIds: [10] }]))

    // 삭제 뒤 선택이 풀렸으면 파일만 다시 골라 폴더로 옮긴다(지금 위치인 루트로는 이동이 꺼져 있다, WP-3315).
    if (screen.queryByTestId('bulk-toolbar')) await user.click(screen.getByTestId('bulk-clear'))
    await user.click(await screen.findByTestId('select-file-20'))
    await user.click(screen.getByTestId('bulk-move'))
    const picker = await screen.findByTestId('folder-picker')
    await user.click(within(picker).getByRole('button', { name: FOLDER.name }))
    await user.click(within(picker).getByTestId('folder-picker-confirm'))
    await waitFor(() => expect(bodies.move).toMatchObject([{ fileIds: [20], folderIds: [], targetFolderId: FOLDER.id }]))
  })
})

describe('끌어 옮기기 켜짐·짧은 클릭 (WP-364)', () => {
  // 실제 끌기(포인터 이동·놓기)는 E2E(@input)가 본다 — 여기서는 행이 끌 수 있는 항목으로 보이고, 끌지 않은 짧은 클릭은 폴더를 열 뿐 옮기지 않음을 본다.
  // jsdom 의 클릭은 포인터가 움직이지 않아 PointerSensor(distance:5)가 끌기를 시작하지 않는다.
  test('활성 공간 행은 끌 수 있는 항목이고, 짧은 클릭은 요청 없이 그대로 폴더를 연다', async () => {
    let moves = 0
    const { user, location } = await openDrive(
      { folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] },
      {
        handlers: [
          // 폴더를 열면 경로(빵부스러기) 조회가 나간다.
          http.get(`${API}/folders/10/path`, () => HttpResponse.json([{ id: 10, name: '문서' }])),
          http.patch(`${API}/spaces/${SPACE_ID}/items/move`, () => {
            moves++
            return new HttpResponse(null, { status: 204 })
          }),
        ],
      },
    )
    // 양성 대조 — 보관된 공간·휴대폰 폭에는 없는 끌기 표식이 데스크톱 활성 공간에는 있다(키보드 끌기 안내 포함).
    await waitFor(() => expect(screen.getByTestId('drive-row-file-20')).toHaveAttribute('aria-roledescription', '드래그 가능한 항목'))
    await user.click(within(screen.getByTestId('drive-row-folder-10')).getByRole('button', { name: '문서' }))
    await waitFor(() => expect(location()).toContain('folderId=10'))
    expect(moves).toBe(0)
  })
})

describe('줄 링크 (WP-1236)', () => {
  test('체크한 줄이 하나면 ⇧⌘, 대상이 그 파일·폴더이고, 둘이면 지금 폴더로 돌아간다', async () => {
    const { shareTargetStore } = await import('@/lib/shareTarget')
    const { user } = await openDrive({ folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] })
    await rowOf('memo.txt')
    const folderTarget = shareTargetStore.get()
    expect(folderTarget).toMatchObject({ kind: 'folder' })
    await user.click(screen.getByTestId('select-file-20'))
    await waitFor(() => expect(shareTargetStore.get()).toMatchObject({ kind: 'file', title: 'memo.txt', url: expect.stringContaining('preview=20') }))
    await user.click(screen.getByTestId('select-folder-10'))
    await waitFor(() => expect(shareTargetStore.get()).toMatchObject({ kind: 'folder', url: folderTarget?.url }))
  })

  test('파일 ⋯ 「채팅·이슈로 보내기」는 그 파일 미리보기 링크로 대화상자를 연다', async () => {
    const { closeSendToChat, sendToChatTarget } = await import('@/lib/sendToChat')
    const { user } = await openDrive({ folders: [], files: [createFile({ id: 20, name: 'memo.txt' })] })
    const menu = await openRowMenu(user, 'memo.txt')
    await user.click(within(menu).getByRole('menuitem', { name: '채팅·이슈로 보내기' }))
    await waitFor(() => expect(sendToChatTarget()).toMatchObject({ kind: 'file', title: 'memo.txt', url: expect.stringContaining('preview=20') }))
    act(() => closeSendToChat())
  })
})

describe('목록 행 화면 밖 건너뛰기 (WP-2537)', () => {
  // content-visibility 는 화면 밖 행의 스타일·레이아웃·페인트를 브라우저가 건너뛰게 하는 클래스라 className 으로 검사한다.
  test('목록 행은 화면 밖에서 그리기를 건너뛰게 content-visibility 를 둔다', async () => {
    await openDrive({ folders: [createFolder({ id: 10, name: '문서' })], files: [createFile({ id: 20, name: 'memo.txt' })] })
    for (const testId of ['drive-row-folder-10', 'drive-row-file-20']) {
      const className = (await screen.findByTestId(testId)).className
      expect(className).toContain('[content-visibility:auto]')
      expect(className).toContain('[contain-intrinsic-size:auto_32px]')
      expect(className).toContain('max-lg:[contain-intrinsic-size:auto_40px]')
      expect(className).toContain('[overflow-clip-margin:4px]')
    }
  })
})

describe('폴더 이름 다이얼로그 — 목록 재렌더 없음 (WP-2537)', () => {
  // 조회(공간 상세·목록 등)가 모두 끝나 행 렌더 수가 더는 늘지 않을 때까지 기다린다 — 늦게 끝난 조회의 렌더가 기준에 섞이지 않게.
  async function settledRowRenders() {
    let last = -1
    await vi.waitFor(async () => {
      const now = rowRenders.count
      const stable = now === last
      last = now
      await new Promise((r) => setTimeout(r, 100))
      expect(stable).toBe(true)
    })
    return rowRenders.count
  }

  test('새 폴더를 열고 글자를 넣어도 행이 다시 그려지지 않고, 만들기는 POST 뒤 목록을 다시 불러온다', async () => {
    const state: Items = { folders: [createFolder({ id: 50, name: '기획' })], files: Array.from({ length: 30 }, (_, i) => createFile({ id: 100 + i, name: `파일 ${i + 1}.md` })) }
    const posts: unknown[] = []
    let itemsCalls = 0
    const { user } = await openDrive(() => state, {
      handlers: [
        http.get(`${API}/spaces/:id/items`, () => {
          itemsCalls++
          return HttpResponse.json(state)
        }),
        http.post(`${API}/spaces/${SPACE_ID}/folders`, async ({ request }) => {
          posts.push(await request.json())
          return HttpResponse.json(createFolder({ id: 51, name: '문서' }), { status: 201 })
        }),
      ],
    })
    await screen.findByText('파일 30.md')
    const base = await settledRowRenders()
    await user.click(screen.getByRole('button', { name: '새 폴더' }))
    expect(await screen.findByTestId('folder-name-input')).toBeInTheDocument()
    expect(rowRenders.count - base).toBe(0)

    await user.click(screen.getByTestId('folder-name-input'))
    await user.paste('문서')
    expect(screen.getByTestId('folder-name-input')).toHaveValue('문서')
    expect(rowRenders.count - base).toBe(0)

    const before = itemsCalls
    await user.click(screen.getByTestId('folder-name-confirm'))
    await waitFor(() => expect(posts).toEqual([{ parentId: null, name: '문서' }]))
    await waitFor(() => expect(itemsCalls).toBeGreaterThan(before))
    await waitFor(() => expect(screen.queryByTestId('folder-name-input')).not.toBeInTheDocument())
  })

  test('이름 변경 — 입력칸 초기값이 현재 폴더 이름이고 PATCH 로 새 이름이 간다', async () => {
    const bodies: unknown[] = []
    const { user } = await openDrive({ folders: [createFolder({ id: 50, name: '기획' })], files: [] }, {
      handlers: [
        http.patch(`${API}/folders/50`, async ({ request }) => {
          bodies.push(await request.json())
          return HttpResponse.json(createFolder({ id: 50, name: '기획2' }))
        }),
      ],
    })
    const menu = await openRowMenu(user, '기획')
    await user.click(within(menu).getByRole('menuitem', { name: '이름 변경' }))
    const input = await screen.findByTestId('folder-name-input')
    expect(input).toHaveValue('기획')
    await user.clear(input)
    await user.paste('기획2')
    await user.click(screen.getByTestId('folder-name-confirm'))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(JSON.stringify(bodies[0])).toContain('기획2')
  })
})

describe('긴 이름 툴팁', () => {
  // WP-2736: 이름이 말줄임(truncate)으로 잘려도 호버 title 로 전체 이름을 읽게 한다 — 홈·이슈·프로젝트 목록(WP-2727·2728·2731)과 같은 방식.
  test('폴더·파일 행의 말줄임 이름에 전체 이름 title 이 붙는다', async () => {
    const longFolder = '매우긴이름회의록2026년12월분' + '최종검토의견취합본'.repeat(8)
    const longFile = '매우긴파일이름보고서' + '최종본'.repeat(30) + '.txt'
    await openDrive({ folders: [createFolder({ id: 10, name: longFolder })], files: [createFile({ id: 20, name: longFile })] })
    expect(await screen.findByText(longFolder)).toHaveAttribute('title', longFolder)
    expect(await screen.findByText(longFile)).toHaveAttribute('title', longFile)
  })
})

describe('행이 많은 목록의 행 렌더', () => {
  // WP-2792: 폴더 6 + 파일 151 행을 한 번에 그리면 첫 진입에 메인 스레드가 ~100ms @4× 막혔다. 행 렌더를 긴급 렌더(건수·입력)에서 떼어
  // 비긴급으로 돌려 React 가 시간을 나누게 한다 — 입력·건수는 행을 기다리지 않는다.
  // WP-3278: 100행을 넘으면 화면 근처 행만 그린다 — 목록 전체의 크기는 행의 aria-setsize 로 본다(자세한 판정은 driveRowWindow.test).
  const bigFiles = Array.from({ length: 160 }, (_, i) => createFile({ id: 1000 + i, name: `문서-${String(i + 1).padStart(3, '0')}.txt` }))
  const rowCount = () => document.querySelectorAll('[data-testid^="drive-row-file-"]').length
  const setSize = () => document.querySelector('[data-testid^="drive-row-file-"]')?.getAttribute('aria-setsize')
  // 160행 목록의 일부가 그려졌는가.
  const expectWindowed = () => {
    expect(setSize()).toBe('160')
    expect(rowCount()).toBeLessThan(160)
  }
  // 파일 160개 드라이브를 열고 첫 행들이 그려질 때까지 기다린다.
  async function openBigDrive() {
    const opened = await openDrive({ folders: [], files: bigFiles })
    await waitFor(expectWindowed, { timeout: PAGE_LOAD_TIMEOUT })
    return opened
  }

  test('행이 160개면 일부만 그리고, 거르기를 넣었다 비워도 다시 그려진다', async () => {
    const { user } = await openBigDrive()
    await user.click(screen.getByTestId('drive-filter-input'))
    await user.paste('-15')
    // 문서-150~159 → 10개
    await waitFor(() => expect(rowCount()).toBe(10))
    expect(screen.getByTestId('drive-filter-count')).toHaveTextContent('160개 중 10개')
    await user.clear(screen.getByTestId('drive-filter-input'))
    await waitFor(expectWindowed)
  })

  test('거르기를 넣으면 건수가 먼저 바뀌고 행은 그 뒤 따로 그려진다 — 행 렌더가 긴급 렌더에 묶이지 않는다', async () => {
    const { user } = await openBigDrive()
    // 늦은 공간 응답이 행 묶음 의존성(space)을 바꿔 행을 다시 그리는 일이 끝난 뒤(문서 제목에 공간 이름이 오른 뒤)부터 센다.
    await waitFor(() => expect(document.title).toContain('팀 공간'), { timeout: PAGE_LOAD_TIMEOUT })
    await user.click(screen.getByTestId('drive-filter-input'))
    await user.paste('-15')
    await waitFor(() => expect(rowCount()).toBe(10))
    // WP-2880: 행이 React.memo 라 거르기로 남은 행은 다시 그려지지 않는다(그리는 순간이 없다). 그래서 거름을 풀어 새로 붙는 행이 그려지는 순간을 센다.
    await waitFor(() => expect(screen.getByTestId('drive-filter-count')).toHaveTextContent('160개 중 10개'))
    rowRenders.countTextAtRender = []
    rowRenders.recording = true
    await user.clear(screen.getByTestId('drive-filter-input'))
    await waitFor(expectWindowed)
    // 새 행들이 그려진 모든 순간에 건수 칸은 이미 거름이 풀린 값이다(옛 「160개 중 10개」가 아니다). 행 렌더가 긴급 렌더와 같은 커밋이면 옛 값이 남는다.
    expect(rowRenders.countTextAtRender.length).toBeGreaterThan(0)
    expect(rowRenders.countTextAtRender.every((t) => t !== '160개 중 10개')).toBe(true)
  })

  test('거르기로 좁히면 건수가 먼저 바뀌고 행은 그 뒤에 줄어든다 — 좁히는 쪽도 행 렌더가 긴급 렌더에 묶이지 않는다', async () => {
    const { user } = await openBigDrive()
    await waitFor(() => expect(document.title).toContain('팀 공간'), { timeout: PAGE_LOAD_TIMEOUT })
    // WP-2880: 좁힐 때는 남는 행이 메모돼 다시 그려지지 않으니 행 렌더 순간을 셀 수 없다. 대신 건수 칸이 「160개 중 10개」가 된
    // 첫 커밋에 행이 몇 개였는지 본다 — 행이 지연 렌더면 그 커밋에는 아직 거르기 전 행 수, 긴급 렌더와 같은 커밋이면 이미 10행이다.
    const drawnBefore = rowCount()
    expect(drawnBefore).toBeGreaterThan(10)
    filterCommits.recording = true
    await user.click(screen.getByTestId('drive-filter-input'))
    await user.paste('-15')
    await waitFor(() => expect(rowCount()).toBe(10))
    const firstNarrowed = filterCommits.log.find((c) => c.countText === '160개 중 10개')
    expect(firstNarrowed?.rows).toBe(drawnBefore)
  })
})
