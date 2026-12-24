// 이슈 「관계」 그룹(WP-887·WP-852) — 화면 테스트(WP-980, WP-1002 에서 이슈 상세 화면만 띄우게 바꿈).
// 관계 추가 창(찾기 쿼리·POST payload·말 방향·차단 거름·409 오류·검색 칸 Enter 는 저장하지 않음), 줄 제거 DELETE, 읽기 전용, 외부 링크(키 자동·POST/PUT/DELETE·검증),
// 반대쪽 이슈 상세의 말(「결과임」 등)은 상태 있는 모킹 서버 응답 → 화면 반영이라 브라우저 없이 판정되므로
// e2e/pages/projects/issue-relations.spec.ts 에서 옮겼다(그 spec 은 모두 옮겨 지웠다). 저장소는 E2E 와 같은 IssueRelationServer 다.
// 차단 저장 경로는 dependencies.spec 이 맡고, 여기서는 중복 저장 막기만 본다(WP-3414).
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { keepClosingDialogContent, pressEnter, pressEnterTwiceSameTick, settle } from '@/test/dialogSubmit'
import { goBack } from '@/test/history'
import { fireAtTimeStamp, fireEnterAfterImeWindow, fireImeTrailingEnter } from '@/test/imeEvents'
import { setRichText } from '@/test/kits/projects/issueDetailRef'
import { renderIssueDetailScreen } from '@/test/kits/projects/issueDetailScreen'
import { recordRequests } from '@/test/kits/projects/issueDetailStubs'
import { IssueRelationServer, relationHandlers } from '@/test/kits/projects/relations'
import { gate } from '@/test/loadErrorRetry'
import { server as mswServer } from '@/test/msw/server'
import { settleAbsence } from '@/test/nextFrames'
import type { ScreenUser } from '@/test/renderScreen'
import type { IssueLookupItem } from '@/types/issue'

import { makeTaskType } from '../../../e2e/factories/issueType.factory'

const KEY = 'WP'
const REL = `/api/v1/projects/${KEY}/issues/1/relations`
const EXT = `/api/v1/projects/${KEY}/issues/1/external-links`
const EXT2 = `/api/v1/projects/${KEY}/issues/2/external-links`
const JIRA = 'https://iacloud.atlassian.net/browse/CL-1867'

const lookupItem = (projectKey: string, number: number, title: string): IssueLookupItem => ({ projectKey, number, title, status: 'TODO', type: makeTaskType() })

/** 서버를 깔고 이슈 WP-1·WP-2·WPV-28 을 만든다. */
function setup() {
  const server = new IssueRelationServer()
  server.addIssue('WP-1', '결제 모듈')
  server.addIssue('WP-2', '환불 처리')
  server.addIssue('WPV-28', '다른 프로젝트 이슈')
  return { server, requests: recordRequests() }
}

type User = ScreenUser

/** 이슈 상세를 열고 「관계」 그룹을 펼친다(기본 접힘, 펼침 상태는 저장소에 남을 수 있다). */
async function openIssue(server: IssueRelationServer, number = 1, key = KEY) {
  const view = renderIssueDetailScreen(`/projects/${key}/issues/${number}`, { handlers: relationHandlers(server) })
  await expandRelations(view.user)
  return view
}

/** 「관계」 그룹이 접혀 있으면 펼친다. */
async function expandRelations(user: User) {
  const group = await screen.findByTestId('property-group-relations')
  const trigger = within(group).getByRole('button', { name: /^관계(\s*\d+)?$/ })
  if (trigger.getAttribute('aria-expanded') !== 'true') await user.click(trigger)
  await screen.findByTestId('issue-relations-section')
}

/** 서버에 미리 붙어 있는 외부 링크를 하나 둔다(기본 WP-1 소유) — 추가 화면을 거치지 않는다. */
function seedLink(server: IssueRelationServer, id: number, key: string, title: string, number = 1) {
  server.externals.push({
    owner: { projectKey: KEY, number }, id, typeId: 2, typeCode: 'RELATES', label: '관련', side: 'source',
    url: `https://iacloud.atlassian.net/browse/${key}`, key, title,
  })
}

/** 반대쪽 이슈 상세로 다시 연다(앞 화면은 내린다). */
async function reopen(server: IssueRelationServer, number: number) {
  cleanup()
  return openIssue(server, number)
}

/** 관계 추가 창을 열고 「이 이슈는…」 선택지(typeId:side)를 고른다. */
async function openDialog(user: User, option: string) {
  await user.click(screen.getByTestId('issue-relation-add'))
  expect(await screen.findByTestId('issue-relation-dialog')).toBeInTheDocument()
  await chooseType(user, option)
}
async function chooseType(user: User, option: string) {
  await user.click(screen.getByTestId('issue-relation-type-select'))
  await user.click(await screen.findByTestId(`issue-relation-option-${option}`))
}

/** 이슈 찾기 입력 — 디바운스(250ms) 뒤 찾기 요청이 그 값으로 나갈 때까지 기다린다. */
async function search(requests: ReturnType<typeof recordRequests>, q: string) {
  fireEvent.change(screen.getByTestId('issue-relation-search'), { target: { value: q } })
  await waitFor(() => expect(requests.last('GET', '/api/v1/issues/lookup')?.search.get('q')).toBe(q))
}

describe('이슈 관계', () => {
  test('같은 프로젝트 「관련」 추가 → 찾기 쿼리(q·from)·자기 제외 → POST payload → 양쪽 상세에 「관련」', async () => {
    const { server, requests } = setup()
    server.lookupItems = [lookupItem(KEY, 1, '결제 모듈'), lookupItem(KEY, 2, '환불 처리')]
    const { user } = await openIssue(server)
    expect(screen.getByTestId('issue-relations-section')).toHaveTextContent(/^없음$/)
    await openDialog(user, '2:source')
    // 번호만 쳐도 그대로 묻고 현재 프로젝트를 from 으로 싣는다. 자기 자신(#1)은 목록에서 빠진다.
    await search(requests, '2')
    expect(requests.last('GET', '/api/v1/issues/lookup')!.search.get('from')).toBe(KEY)
    await user.click(await screen.findByTestId('issue-relation-result-WP-2'))
    expect(screen.queryByTestId('issue-relation-result-WP-1')).not.toBeInTheDocument()
    expect(screen.getByTestId('issue-relation-selected')).toHaveTextContent('#2 환불 처리')
    await user.click(screen.getByTestId('issue-relation-submit'))

    await waitFor(() => expect(requests.bodies('POST', REL)).toEqual([{ typeId: 2, side: 'source', target: { projectKey: KEY, number: 2 } }]))
    expect(await screen.findByText('관계를 추가했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('issue-relation-dialog')).not.toBeInTheDocument())
    const group = await screen.findByTestId('issue-relation-group-2-source')
    await waitFor(() => expect(group).toHaveTextContent('환불 처리'))
    expect(within(group).getByTestId('issue-relation-row-100')).toHaveTextContent('#2')

    await reopen(server, 2)
    expect(await screen.findByTestId('issue-relation-group-2-source')).toHaveTextContent('결제 모듈')
    expect(screen.getByTestId('issue-relation-group-heading-2-source')).toHaveTextContent(/^관련$/)
  })

  test('「원인임」 추가 → 「#2」 도 그대로 묻고, 활동 타임라인에 「관계 추가」, 상대 상세엔 「결과임」', async () => {
    const { server, requests } = setup()
    server.lookupItems = [lookupItem(KEY, 2, '환불 처리')]
    const { user } = await openIssue(server)
    await openDialog(user, '5:source')
    await search(requests, '#2')
    await user.click(await screen.findByTestId('issue-relation-result-WP-2'))
    await user.click(screen.getByTestId('issue-relation-submit'))
    await waitFor(() => expect(requests.bodies('POST', REL)).toEqual([{ typeId: 5, side: 'source', target: { projectKey: KEY, number: 2 } }]))
    expect(await screen.findByTestId('issue-relation-group-heading-5-source')).toHaveTextContent(/^원인임$/)
    await waitFor(() => expect(screen.getByTestId('issue-relation-group-5-source')).toHaveTextContent('환불 처리'))
    await user.click(screen.getByRole('tab', { name: /이력/ }))
    const timeline = await screen.findByTestId('issue-activity-timeline')
    await waitFor(() => expect(timeline).toHaveTextContent('관계 추가'))
    expect(timeline).toHaveTextContent('원인임 「환불 처리」(#2)')

    await reopen(server, 2)
    expect(await screen.findByTestId('issue-relation-group-heading-5-target')).toHaveTextContent(/^결과임$/)
    expect(screen.getByTestId('issue-relation-group-5-target')).toHaveTextContent('결제 모듈')
  })

  test('B 쪽 말(「결과임」)로 추가하면 side=target 으로 저장되고 상대에겐 「원인임」', async () => {
    const { server, requests } = setup()
    server.lookupItems = [lookupItem(KEY, 2, '환불 처리')]
    const { user } = await openIssue(server)
    await openDialog(user, '5:target')
    await search(requests, '2')
    await user.click(await screen.findByTestId('issue-relation-result-WP-2'))
    await user.click(screen.getByTestId('issue-relation-submit'))
    await waitFor(() => expect(requests.bodies('POST', REL)).toEqual([{ typeId: 5, side: 'target', target: { projectKey: KEY, number: 2 } }]))
    await waitFor(() => expect(screen.getByTestId('issue-relation-group-5-target')).toHaveTextContent('환불 처리'))
    await reopen(server, 2)
    expect(await screen.findByTestId('issue-relation-group-5-source')).toHaveTextContent('결제 모듈')
  })

  test('다른 프로젝트 이슈를 키로 찾아 추가 → 「WPV-28」 표시, 링크로 그 이슈 상세로 간다', async () => {
    const { server, requests } = setup()
    server.lookupItems = [lookupItem('WPV', 28, '다른 프로젝트 이슈')]
    const { user, location } = await openIssue(server)
    await openDialog(user, '2:source')
    await search(requests, 'WPV-28')
    await user.click(await screen.findByTestId('issue-relation-result-WPV-28'))
    expect(screen.getByTestId('issue-relation-selected')).toHaveTextContent('WPV-28')
    await user.click(screen.getByTestId('issue-relation-submit'))
    await waitFor(() => expect(requests.bodies('POST', REL)).toEqual([{ typeId: 2, side: 'source', target: { projectKey: 'WPV', number: 28 } }]))
    const row = await within(await screen.findByTestId('issue-relation-group-2-source')).findByTestId('issue-relation-row-100')
    expect(row).toHaveTextContent('WPV-28')
    const link = within(row).getByRole('link', { name: /다른 프로젝트 이슈/ })
    expect(link).toHaveAttribute('href', '/projects/WPV/issues/28')
    await user.click(link)
    await waitFor(() => expect(location()).toBe('/projects/WPV/issues/28'))
    await waitFor(() => expect(screen.getByTestId('issue-title-heading')).toHaveTextContent('다른 프로젝트 이슈'))
  })

  test('이미 있는 관계(409) → 오류 토스트, 창과 고른 이슈는 그대로, 저장되지 않는다', async () => {
    const { server, requests } = setup()
    server.lookupItems = [lookupItem(KEY, 2, '환불 처리')]
    server.failNextRelationPost = { status: 409, code: 'ISSUE_RELATION_EXISTS', message: '이미 같은 관계가 있습니다' }
    const { user } = await openIssue(server)
    await openDialog(user, '2:source')
    await search(requests, '2')
    await user.click(await screen.findByTestId('issue-relation-result-WP-2'))
    await user.click(screen.getByTestId('issue-relation-submit'))
    expect(await screen.findByText('이미 같은 관계가 있습니다')).toBeInTheDocument()
    expect(requests.count('POST', REL)).toBe(1)
    expect(screen.getByTestId('issue-relation-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('issue-relation-selected')).toHaveTextContent('#2 환불 처리')
    expect(screen.getByTestId('issue-relation-submit')).toBeEnabled()
    expect(server.relations).toHaveLength(0)
  })

  test('줄 제거 → DELETE 경로 + 토스트 + 양쪽 상세에서 사라짐', async () => {
    const { server, requests } = setup()
    // 서버에 미리 걸려 있는 관계 — 화면을 거치지 않고 시드한다.
    server.relations.push({ id: 7, typeId: 2, source: { projectKey: KEY, number: 1 }, target: { projectKey: KEY, number: 2 } })
    const { user } = await openIssue(server)
    expect(await screen.findByTestId('issue-relation-row-7')).toHaveTextContent('환불 처리')
    await user.click(screen.getByTestId('issue-relation-remove-7'))
    await waitFor(() => expect(requests.count('DELETE', `${REL}/7`)).toBe(1))
    expect(await screen.findByText('관계를 제거했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('issue-relation-row-7')).not.toBeInTheDocument())
    expect(screen.getByTestId('issue-relations-section')).toHaveTextContent(/^없음$/)
    await reopen(server, 2)
    expect(screen.getByTestId('issue-relations-section')).toHaveTextContent(/^없음$/)
  })

  test('편집 권한이 없으면 「＋ 관계 추가」·제거 버튼이 없고 관계는 읽기만 된다', async () => {
    const { server } = setup()
    server.viewerCanEditWorkflow = false
    server.relations.push({ id: 7, typeId: 2, source: { projectKey: KEY, number: 1 }, target: { projectKey: KEY, number: 2 } })
    await openIssue(server)
    expect(await screen.findByTestId('issue-relation-row-7')).toHaveTextContent('환불 처리')
    expect(screen.queryByTestId('issue-relation-add')).not.toBeInTheDocument()
    expect(screen.queryByTestId('issue-relation-remove-7')).not.toBeInTheDocument()
  })
})

/** 관계 추가 창의 「외부 링크」 탭을 열고 주소·제목을 채운다. */
async function openExternalTab(user: User, url: string, title: string) {
  await user.click(screen.getByTestId('issue-relation-add'))
  await user.click(await screen.findByTestId('issue-relation-tab-external'))
  fireEvent.change(screen.getByTestId('issue-relation-url'), { target: { value: url } })
  fireEvent.change(screen.getByTestId('issue-relation-title'), { target: { value: title } })
}

/**
 * 앞서 넣은 Enter 로는 저장되지 않아 창과 제목이 남고, 무시 창을 지난 다음 Enter 로 한 번만 저장되는지 본다(WP-3367).
 * jsdom 은 직접 보낸 keydown 으로 암묵 제출을 하지 않아 「요청 0」만으로는 헛통과한다 — 요청 1 까지 봐 이벤트가 실제로 닿았음을 가린다.
 */
async function expectSavedOnlyByNextEnter(requests: ReturnType<typeof recordRequests>, field: Element) {
  await settleAbsence()
  expect(requests.count('POST', EXT)).toBe(0)
  expect(screen.getByTestId('issue-relation-dialog')).toBeInTheDocument()
  expect(screen.getByTestId('issue-relation-title')).toHaveValue('에픽')
  fireEnterAfterImeWindow(field)
  await waitFor(() => expect(screen.queryByTestId('issue-relation-dialog')).not.toBeInTheDocument())
  expect(requests.count('POST', EXT)).toBe(1)
}

describe('외부 링크', () => {
  test('Jira 주소를 붙이면 키가 채워지고 「에픽에 속함」으로 추가 → 새 탭 링크, 수정(주소 잠김) PUT, 제거 DELETE', async () => {
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    // 에픽에 속함은 외부 전용이라 이슈 탭엔 없다 — 외부 링크 탭으로 바꾼 뒤 고른다.
    await user.click(screen.getByTestId('issue-relation-add'))
    await user.click(await screen.findByTestId('issue-relation-tab-external'))
    await chooseType(user, '6:source')
    fireEvent.change(screen.getByTestId('issue-relation-url'), { target: { value: JIRA } })
    await waitFor(() => expect(screen.getByTestId('issue-relation-key')).toHaveValue('CL-1867'))
    fireEvent.change(screen.getByTestId('issue-relation-title'), { target: { value: 'v1.7.0 버그 픽스 및 이슈 대응' } })
    await user.click(screen.getByTestId('issue-relation-submit'))
    await waitFor(() =>
      expect(requests.bodies('POST', EXT)).toEqual([{ typeId: 6, side: 'source', url: JIRA, key: 'CL-1867', title: 'v1.7.0 버그 픽스 및 이슈 대응' }]),
    )
    expect(await screen.findByText('외부 링크를 추가했습니다')).toBeInTheDocument()
    const id = server.externals[0].id
    const row = await screen.findByTestId(`issue-external-link-row-${id}`)
    expect(row).toHaveTextContent('에픽에 속함')
    expect(row).toHaveTextContent('CL-1867')
    const open = screen.getByTestId(`issue-external-link-open-${id}`)
    expect(open).toHaveAttribute('href', JIRA)
    expect(open).toHaveAttribute('target', '_blank')
    expect(open.getAttribute('rel')).toMatch(/noopener/)

    // 수정 — 주소는 잠기고 제목만 바꾼다. 처음 선택지가 서버가 준 쪽이라 그 쪽을 그대로 보낸다.
    await user.click(screen.getByTestId(`issue-external-link-edit-${id}`))
    expect(await screen.findByTestId('issue-relation-url')).toBeDisabled()
    fireEvent.change(screen.getByTestId('issue-relation-title'), { target: { value: 'v1.7.1 대응' } })
    await user.click(screen.getByTestId('issue-relation-submit'))
    await waitFor(() => expect(requests.bodies('PUT', `${EXT}/${id}`)).toEqual([{ typeId: 6, side: 'source', key: 'CL-1867', title: 'v1.7.1 대응' }]))
    await waitFor(() => expect(screen.getByTestId(`issue-external-link-row-${id}`)).toHaveTextContent('v1.7.1 대응'))

    await user.click(screen.getByTestId(`issue-external-link-remove-${id}`))
    await waitFor(() => expect(requests.count('DELETE', `${EXT}/${id}`)).toBe(1))
    await waitFor(() => expect(screen.queryByTestId(`issue-external-link-row-${id}`)).not.toBeInTheDocument())
  })

  test('외부 링크 탭의 입력 칸 Enter 는 그대로 저장한다 (WP-3335)', async () => {
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await user.click(screen.getByTestId('issue-relation-add'))
    await user.click(await screen.findByTestId('issue-relation-tab-external'))
    fireEvent.change(screen.getByTestId('issue-relation-url'), { target: { value: JIRA } })
    // 두 번 눌러도(저장 중의 두 번째 Enter) 요청은 한 번이다.
    await user.type(screen.getByTestId('issue-relation-title'), '에픽{Enter}{Enter}')
    await waitFor(() => expect(requests.count('POST', EXT)).toBe(1))
    await waitFor(() => expect(screen.queryByTestId('issue-relation-dialog')).not.toBeInTheDocument())
    expect(requests.count('POST', EXT)).toBe(1)
  })

  test.each(['issue-relation-url', 'issue-relation-key', 'issue-relation-title'])(
    '추가: %s 칸에서 한글을 확정하는 Enter·꼬리 Enter 는 저장하지 않고, 그 뒤 Enter 는 한 번 저장한다 (WP-3367)',
    async (testId) => {
      const { server, requests } = setup()
      const { user } = await openIssue(server)
      await openExternalTab(user, JIRA, '에픽')
      const field = screen.getByTestId(testId)
      fireImeTrailingEnter(field, '픽')
      await expectSavedOnlyByNextEnter(requests, field)
    },
  )

  test('수정: 제목·키 칸도 같다 (WP-3367)', async () => {
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await openExternalTab(user, JIRA, '에픽')
    await user.click(screen.getByTestId('issue-relation-submit'))
    await waitFor(() => expect(screen.queryByTestId('issue-relation-dialog')).not.toBeInTheDocument())
    const id = server.externals[0].id
    await user.click(await screen.findByTestId(`issue-external-link-edit-${id}`))
    const title = await screen.findByTestId('issue-relation-title')
    for (const field of [screen.getByTestId('issue-relation-key'), title]) {
      fireImeTrailingEnter(field, '픽')
      await settleAbsence()
      expect(requests.count('PUT', `${EXT}/${id}`)).toBe(0)
      expect(screen.getByTestId('issue-relation-dialog')).toBeInTheDocument()
    }
    fireEnterAfterImeWindow(title)
    await waitFor(() => expect(screen.queryByTestId('issue-relation-dialog')).not.toBeInTheDocument())
    expect(requests.count('PUT', `${EXT}/${id}`)).toBe(1)
  })

  test('Safari 순서의 확정 Enter 는 저장하지 않는다 (WP-3367)', async () => {
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await openExternalTab(user, JIRA, '에픽')
    const field = screen.getByTestId('issue-relation-title')
    // Safari 는 compositionend 가 먼저 오고, 뒤따르는 Enter 의 keyCode 가 229 다.
    fireAtTimeStamp(field, new CompositionEvent('compositionend', { data: '픽', bubbles: true }), 1000)
    fireAtTimeStamp(field, new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }), 1010)
    await expectSavedOnlyByNextEnter(requests, field)
  })

  test('확정 Enter 를 길게 눌러 이어지는 자동 반복 Enter 는 저장하지 않는다 (WP-3367)', async () => {
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await openExternalTab(user, JIRA, '에픽')
    const field = screen.getByTestId('issue-relation-title')
    fireImeTrailingEnter(field, '픽')
    // 자동 반복은 꼬리 Enter 무시 창(100ms)을 한참 지나 온다.
    fireAtTimeStamp(field, new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, repeat: true, bubbles: true, cancelable: true }), 1500)
    await expectSavedOnlyByNextEnter(requests, field)
  })

  test('제목이 빈 채 Enter 를 누르면 오류를 보이고 보내지 않는다 (WP-3367)', async () => {
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await openExternalTab(user, JIRA, '')
    await user.type(screen.getByTestId('issue-relation-url'), '{Enter}')
    expect(await screen.findByText('제목을 입력해 주세요')).toBeInTheDocument()
    await settleAbsence()
    expect(requests.count('POST', EXT)).toBe(0)
    expect(screen.getByTestId('issue-relation-dialog')).toBeInTheDocument()
  })

  test('주소·제목이 비거나 주소가 http(s) 가 아니면 보내지 않고 오류 문구를 보인다', async () => {
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await user.click(screen.getByTestId('issue-relation-add'))
    await user.click(await screen.findByTestId('issue-relation-tab-external'))
    await user.click(screen.getByTestId('issue-relation-submit'))
    expect(await screen.findByText('주소를 입력해 주세요')).toBeInTheDocument()
    expect(screen.getByText('제목을 입력해 주세요')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('issue-relation-url'), { target: { value: 'ftp://example.com/x' } })
    expect(await screen.findByText('http:// 또는 https:// 로 시작하는 주소를 입력해 주세요')).toBeInTheDocument()
    expect(requests.count('POST', EXT)).toBe(0)
    expect(screen.getByTestId('issue-relation-dialog')).toBeInTheDocument()
  })
  test('제목이 보이지 않는 글자(제로폭 공백·한글 채움)뿐이면 공백처럼 막는다 (WP-1107)', async () => {
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await user.click(screen.getByTestId('issue-relation-add'))
    await user.click(await screen.findByTestId('issue-relation-tab-external'))
    fireEvent.change(screen.getByTestId('issue-relation-url'), { target: { value: 'https://docs.example.com/spec' } })
    fireEvent.change(screen.getByTestId('issue-relation-title'), { target: { value: '\u200B\u3164\u2800' } })
    await user.click(screen.getByTestId('issue-relation-submit'))
    expect(await screen.findByText('제목을 입력해 주세요')).toBeInTheDocument()
    expect(requests.count('POST', EXT)).toBe(0)
  })

  // WP-1171 — 화면도 서버(SingleLineTitles)와 같은 기준으로 다듬어 재고 보낸다.
  test('키가 보이지 않는 글자뿐이면 키 없이, 제목은 탭을 공백으로 다듬어 보내고, 앞쪽 제로폭은 300자에 세지 않는다', async () => {
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await user.click(screen.getByTestId('issue-relation-add'))
    await user.click(await screen.findByTestId('issue-relation-tab-external'))
    fireEvent.change(screen.getByTestId('issue-relation-url'), { target: { value: 'https://docs.example.com/spec' } })
    fireEvent.change(screen.getByTestId('issue-relation-key'), { target: { value: '\u200B\u3164' } })
    // 한 줄 입력 칸은 줄바꿈을 받지 않으니 탭으로 — 탭도 서버처럼 공백 하나가 된다.
    const title = '가'.repeat(299) + '\t끝'
    fireEvent.change(screen.getByTestId('issue-relation-title'), { target: { value: `\u200B${title}` } })
    await user.click(screen.getByTestId('issue-relation-submit'))
    expect(await screen.findByText('제목은 300자 이하로 입력해 주세요')).toBeInTheDocument()
    // 탭이 공백 하나가 되어 301자 — 한 글자 줄이면 앞쪽 제로폭과 상관없이 통과한다.
    fireEvent.change(screen.getByTestId('issue-relation-title'), { target: { value: `\u200B${'가'.repeat(298)}\t끝` } })
    await user.click(screen.getByTestId('issue-relation-submit'))
    await waitFor(() =>
      expect(requests.bodies('POST', EXT)).toEqual([
        { typeId: expect.any(Number), side: 'source', url: 'https://docs.example.com/spec', key: null, title: `${'가'.repeat(298)} 끝` },
      ]),
    )
  })
})

describe('관계 추가 창 — 차단·Enter', () => {
  test('「차단 중」에서도 다른 프로젝트 결과가 보이고, 같은 프로젝트만이라는 안내는 없다 (WP-2509)', async () => {
    const { server, requests } = setup()
    server.lookupItems = [lookupItem(KEY, 3, '같은 프로젝트'), lookupItem('WPV', 9, '다른 프로젝트')]
    const { user } = await openIssue(server)
    await openDialog(user, '1:source')
    expect(screen.getByTestId('issue-relation-results')).not.toHaveTextContent('차단은 이 프로젝트 이슈와만')
    await search(requests, 'WP')
    expect(await screen.findByTestId('issue-relation-result-WP-3')).toBeInTheDocument()
    expect(screen.getByTestId('issue-relation-result-WPV-9')).toBeInTheDocument()
  })

  test('다른 프로젝트 이슈를 고른 뒤 「차단 중」으로 바꿔도 고른 이슈가 유지된다 (WP-2509)', async () => {
    const { server, requests } = setup()
    server.lookupItems = [lookupItem(KEY, 3, '같은 프로젝트'), lookupItem('WPV', 9, '다른 프로젝트')]
    const { user } = await openIssue(server)
    await openDialog(user, '2:source')
    await search(requests, 'WP')
    await user.click(await screen.findByTestId('issue-relation-result-WPV-9'))
    expect(screen.getByTestId('issue-relation-selected')).toHaveTextContent('WPV-9')
    await chooseType(user, '1:source')
    expect(screen.getByTestId('issue-relation-selected')).toHaveTextContent('WPV-9')
    expect(screen.getByTestId('issue-relation-submit')).toBeEnabled()
  })

  test('찾기 입력의 Enter 는 이슈를 고른 뒤에도 저장하지 않고, 추가 단추는 한 번만 저장한다 (WP-3335)', async () => {
    const { server, requests } = setup()
    server.lookupItems = [lookupItem(KEY, 2, '환불 처리')]
    const { user } = await openIssue(server)
    await openDialog(user, '2:source')
    await search(requests, '2')
    const input = screen.getByTestId('issue-relation-search')
    expect(await screen.findByTestId('issue-relation-result-WP-2')).toBeInTheDocument()
    // 고르기 전 Enter — 요청 없음, 창 유지.
    await user.type(input, '{Enter}')
    await settleAbsence()
    expect(screen.getByTestId('issue-relation-dialog')).toBeInTheDocument()
    expect(requests.count('POST', REL)).toBe(0)
    await user.click(screen.getByTestId('issue-relation-result-WP-2'))
    await user.type(input, '1{Enter}')
    await settleAbsence()
    expect(requests.count('POST', REL)).toBe(0)
    expect(screen.getByTestId('issue-relation-dialog')).toBeInTheDocument()
    expect(input).toHaveValue('21')
    expect(screen.getByTestId('issue-relation-selected')).toHaveTextContent('#2 환불 처리')
    // 한글 조합 중의 Enter 도 기본 동작(암묵 제출)을 막는다.
    expect(fireEvent.keyDown(input, { key: 'Enter', isComposing: true, keyCode: 229 })).toBe(false)
    await user.click(screen.getByTestId('issue-relation-submit'))
    await waitFor(() => expect(requests.bodies('POST', REL)).toEqual([{ typeId: 2, side: 'source', target: { projectKey: KEY, number: 2 } }]))
    await waitFor(() => expect(screen.queryByTestId('issue-relation-dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('issue-relation-group-2-source')).toHaveTextContent('환불 처리'))
    // 새 줄이 그려진 뒤에도 요청은 한 번뿐이다.
    expect(requests.count('POST', REL)).toBe(1)
  })
})

// 닫히는 애니메이션 중이거나 다시 그려지기 전의 Enter·클릭이 같은 요청을 한 번 더 보내지 않는다.
describe('저장은 한 번만 (WP-3414)', () => {
  const dialog = () => screen.getByTestId('issue-relation-dialog')
  const submitButton = () => screen.getByTestId('issue-relation-submit')
  const titleField = () => screen.getByTestId('issue-relation-title')
  const waitClosing = () => waitFor(() => expect(dialog()).toHaveAttribute('data-state', 'closed'))

  /** 닫히는 창에서 Enter 와 단추를 눌러 본다 — 창이 DOM 에 남아 있는 동안이다. */
  async function pressWhileClosing() {
    await waitClosing()
    pressEnter(titleField())
    fireEvent.click(submitButton())
    await settle()
  }

  test('외부 링크를 추가한 뒤 닫히는 중에 Enter·단추를 눌러도 한 번만 저장한다', async () => {
    keepClosingDialogContent()
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await openExternalTab(user, JIRA, '에픽')
    fireEvent.click(submitButton())
    await pressWhileClosing()
    expect(requests.count('POST', EXT)).toBe(1)
  })

  test('외부 링크를 고친 뒤 닫히는 중에 Enter·단추를 눌러도 한 번만 저장한다', async () => {
    keepClosingDialogContent()
    const { server, requests } = setup()
    seedLink(server, 900, 'CL-1867', '에픽')
    const { user } = await openIssue(server)
    await user.click(await screen.findByTestId('issue-external-link-edit-900'))
    await screen.findByTestId('issue-relation-title')
    fireEvent.click(submitButton())
    await pressWhileClosing()
    expect(requests.count('PUT', `${EXT}/900`)).toBe(1)
    expect(requests.count('POST', EXT)).toBe(0)
  })

  test('Esc 로 닫히는 중에 누른 Enter 는 저장하지 않는다', async () => {
    keepClosingDialogContent()
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await openExternalTab(user, JIRA, '에픽')
    const field = titleField()
    fireEvent.keyDown(field, { key: 'Escape' })
    await waitClosing()
    pressEnter(field)
    await settle()
    expect(requests.count('POST', EXT)).toBe(0)
  })

  test('같은 틱에 Enter 를 두 번 눌러도 한 번만 저장한다', async () => {
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await openExternalTab(user, JIRA, '에픽')
    pressEnterTwiceSameTick(titleField())
    await settle()
    expect(requests.count('POST', EXT)).toBe(1)
  })

  test.each([
    ['관계', '2:source', REL],
    ['차단', '1:source', `/api/v1/projects/${KEY}/issues/1/dependencies`],
  ])('이슈 탭에서 같은 틱에 추가 단추를 두 번 눌러도 한 번만 저장한다 — %s', async (_name, option, path) => {
    const { server, requests } = setup()
    server.lookupItems = [lookupItem(KEY, 2, '환불 처리')]
    const { user } = await openIssue(server)
    // 차단은 의존성 API 로 간다 — 관계 서버 모킹에는 없어 여기서 받는다.
    mswServer.use(http.post('/api/v1/projects/:key/issues/:n/dependencies', () => new HttpResponse(null, { status: 204 })))
    await openDialog(user, option)
    await search(requests, '2')
    await user.click(await screen.findByTestId('issue-relation-result-WP-2'))
    const button = submitButton()
    act(() => {
      button.click()
      button.click()
    })
    await settle()
    expect(requests.count('POST', path)).toBe(1)
  })

  test('입력 오류를 고치면 저장된다', async () => {
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await openExternalTab(user, JIRA, '')
    pressEnter(titleField())
    expect(await screen.findByText('제목을 입력해 주세요')).toBeInTheDocument()
    await settle()
    expect(requests.count('POST', EXT)).toBe(0)
    fireEvent.change(titleField(), { target: { value: '에픽' } })
    pressEnter(titleField())
    await waitFor(() => expect(requests.count('POST', EXT)).toBe(1))
  })

  test('저장이 실패하면 다시 누를 수 있다', async () => {
    const { server, requests } = setup()
    server.lookupItems = [lookupItem(KEY, 2, '환불 처리')]
    server.failNextRelationPost = { status: 409, code: 'ISSUE_RELATION_EXISTS', message: '이미 같은 관계가 있습니다' }
    const { user } = await openIssue(server)
    await openDialog(user, '2:source')
    await search(requests, '2')
    await user.click(await screen.findByTestId('issue-relation-result-WP-2'))
    await user.click(submitButton())
    expect(await screen.findByText('이미 같은 관계가 있습니다')).toBeInTheDocument()
    await waitFor(() => expect(submitButton()).toBeEnabled())
    await user.click(submitButton())
    await waitFor(() => expect(requests.count('POST', REL)).toBe(2))
    await waitFor(() => expect(screen.queryByTestId('issue-relation-dialog')).not.toBeInTheDocument())
  })

  test('닫히는 중에 다시 열면 저장할 수 있다', async () => {
    keepClosingDialogContent()
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    await openExternalTab(user, JIRA, '에픽')
    fireEvent.click(submitButton())
    await waitClosing()
    fireEvent.click(screen.getByTestId('issue-relation-add'))
    await waitFor(() => expect(dialog()).toHaveAttribute('data-state', 'open'))
    // 남은 입력에 기대지 않게 탭·주소·제목을 새로 채운다 — 새로 연 창이 막힌 채 남지 않는지만 본다.
    fireEvent.mouseDown(await screen.findByTestId('issue-relation-tab-external'))
    fireEvent.change(await screen.findByTestId('issue-relation-url'), { target: { value: `${JIRA}-2` } })
    fireEvent.change(titleField(), { target: { value: '다른 링크' } })
    await waitFor(() => expect(submitButton()).toBeEnabled())
    fireEvent.click(submitButton())
    await waitFor(() =>
      expect(requests.bodies('POST', EXT)).toEqual([
        expect.objectContaining({ url: JIRA }),
        expect.objectContaining({ url: `${JIRA}-2`, title: '다른 링크' }),
      ]),
    )
  })

  test('닫히는 중에 다시 열면 앞 입력이 남지 않는다', async () => {
    keepClosingDialogContent()
    const { server } = setup()
    const { user } = await openIssue(server)
    await openExternalTab(user, JIRA, '에픽')
    fireEvent.keyDown(titleField(), { key: 'Escape' })
    await waitClosing()
    // 닫히는 동안에는 내용이 그대로다 — 비워지는 것은 다시 열 때다.
    expect(titleField()).toHaveValue('에픽')
    fireEvent.click(screen.getByTestId('issue-relation-add'))
    await waitFor(() => expect(dialog()).toHaveAttribute('data-state', 'open'))
    // 처음 연 창처럼 「이슈」 탭부터 시작하고, 외부 링크 칸은 비어 있다.
    expect(screen.getByTestId('issue-relation-search')).toHaveValue('')
    fireEvent.mouseDown(screen.getByTestId('issue-relation-tab-external'))
    expect(await screen.findByTestId('issue-relation-url')).toHaveValue('')
    expect(titleField()).toHaveValue('')
  })

  test('닫히는 중에 다른 외부 링크의 수정 창을 열면 그 링크의 값으로 저장한다', async () => {
    keepClosingDialogContent()
    const { server, requests } = setup()
    seedLink(server, 900, 'CL-1', '첫 링크')
    seedLink(server, 901, 'CL-2', '둘째 링크')
    const { user } = await openIssue(server)
    await user.click(await screen.findByTestId('issue-external-link-edit-900'))
    fireEvent.keyDown(await screen.findByTestId('issue-relation-title'), { key: 'Escape' })
    await waitClosing()
    fireEvent.click(screen.getByTestId('issue-external-link-edit-901'))
    await waitFor(() => expect(dialog()).toHaveAttribute('data-state', 'open'))
    expect(titleField()).toHaveValue('둘째 링크')
    expect(screen.getByTestId('issue-relation-key')).toHaveValue('CL-2')
    fireEvent.click(submitButton())
    await waitFor(() =>
      expect(requests.bodies('PUT', `${EXT}/901`)).toEqual([{ typeId: 2, side: 'source', key: 'CL-2', title: '둘째 링크' }]),
    )
    expect(requests.count('PUT', `${EXT}/900`)).toBe(0)
  })

  test('고친 직후 상세를 다시 받기 전에 같은 링크의 수정 창을 열어도 고친 값에서 시작한다', async () => {
    keepClosingDialogContent()
    const { server, requests } = setup()
    seedLink(server, 900, 'CL-1', '첫 링크')
    const { user } = await openIssue(server)
    await user.click(await screen.findByTestId('issue-external-link-edit-900'))
    fireEvent.change(await screen.findByTestId('issue-relation-title'), { target: { value: '고친 링크' } })
    // 저장 뒤의 상세 다시 받기를 붙잡아 둔다 — 화면은 저장 응답만으로 고친 값을 알아야 한다.
    const held = gate()
    mswServer.use(http.get('/api/v1/projects/:key/issues/:n', async () => { await held.promise }))
    fireEvent.click(submitButton())
    await waitFor(() => expect(requests.count('PUT', `${EXT}/900`)).toBe(1))
    await waitClosing()
    fireEvent.click(screen.getByTestId('issue-external-link-edit-900'))
    await waitFor(() => expect(dialog()).toHaveAttribute('data-state', 'open'))
    expect(titleField()).toHaveValue('고친 링크')
    held.release()
  })

  test.each([
    ['닫히는 중에', true],
    ['다 닫힌 뒤에', false],
  ])('저장을 기다리는 동안 Esc 로 닫고 %s 다시 열면, 늦게 온 성공이 새 창을 닫지 않는다', async (_name, closing) => {
    if (closing) keepClosingDialogContent()
    const { server, requests } = setup()
    const { user } = await openIssue(server)
    // 첫 저장의 응답을 테스트가 풀 때까지 붙잡는다 — 그 뒤 처리는 원래 모킹 서버가 한다.
    const held = gate()
    mswServer.use(http.post('/api/v1/projects/:key/issues/:n/external-links', async () => { await held.promise }, { once: true }))
    await openExternalTab(user, JIRA, '에픽')
    fireEvent.click(submitButton())
    await waitFor(() => expect(requests.count('POST', EXT)).toBe(1))
    fireEvent.keyDown(titleField(), { key: 'Escape' })
    if (closing) await waitClosing()
    else await waitFor(() => expect(screen.queryByTestId('issue-relation-dialog')).not.toBeInTheDocument())
    fireEvent.click(screen.getByTestId('issue-relation-add'))
    await waitFor(() => expect(dialog()).toHaveAttribute('data-state', 'open'))
    fireEvent.mouseDown(screen.getByTestId('issue-relation-tab-external'))
    fireEvent.change(await screen.findByTestId('issue-relation-title'), { target: { value: '새로 쓰는 제목' } })
    held.release()
    expect(await screen.findByText('외부 링크를 추가했습니다')).toBeInTheDocument()
    await settle()
    expect(dialog()).toHaveAttribute('data-state', 'open')
    expect(titleField()).toHaveValue('새로 쓰는 제목')
  })
})

// 다른 이슈로 옮기면 화면이 새로 시작해, 열어 둔 창과 입력이 따라가 거기 저장되지 않는다.
describe('이슈를 옮기면 열린 창이 따라가지 않는다 (WP-3455)', () => {
  const heading = () => screen.getByTestId('issue-title-heading')

  /** WP-2 를 먼저 본 뒤(캐시에 남아 뒤로 가면 바로 그려진다) 같은 화면에서 WP-1 로 옮긴다. */
  async function openFirstFromSecond(server: IssueRelationServer) {
    const view = await openIssue(server, 2)
    act(() => {
      window.history.pushState({}, '', `/projects/${KEY}/issues/1`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await waitFor(() => expect(heading()).toHaveTextContent('결제 모듈'))
    await expandRelations(view.user)
    return view
  }

  test('관계 추가 창을 연 채 뒤로 가면 창이 닫히고 아무것도 저장되지 않는다', async () => {
    const { server, requests } = setup()
    const { user } = await openFirstFromSecond(server)
    await openExternalTab(user, JIRA, '에픽')
    await goBack()
    await waitFor(() => expect(heading()).toHaveTextContent('환불 처리'))
    expect(screen.queryByTestId('issue-relation-dialog')).not.toBeInTheDocument()
    expect(requests.count('POST', EXT)).toBe(0)
    expect(requests.count('POST', EXT2)).toBe(0)
  })

  test('외부 링크 수정 창을 연 채 뒤로 가면 창이 닫힌다', async () => {
    const { server, requests } = setup()
    seedLink(server, 900, 'CL-1867', '에픽')
    // WP-2 에도 링크가 있어야 「관계」 본문이 수정 창을 계속 그린다 — 「없음」이면 창이 저절로 내려가 헛통과한다.
    seedLink(server, 901, 'CL-2', '환불 링크', 2)
    const { user } = await openFirstFromSecond(server)
    await user.click(await screen.findByTestId('issue-external-link-edit-900'))
    await screen.findByTestId('issue-relation-dialog')
    await goBack()
    await waitFor(() => expect(heading()).toHaveTextContent('환불 처리'))
    expect(screen.queryByTestId('issue-relation-dialog')).not.toBeInTheDocument()
    expect(requests.count('PUT', `${EXT}/900`)).toBe(0)
    expect(requests.count('PUT', `${EXT2}/900`)).toBe(0)
  })

  test('외부 링크 저장을 기다리는 동안 옮겨도 옮겨 간 이슈의 창과 목록은 그대로다', async () => {
    const { server, requests } = setup()
    seedLink(server, 900, 'CL-1867', '에픽')
    // WP-2 에도 링크를 둬야 옮긴 뒤에도 「관계」 본문과 수정 창이 내려가지 않아, 늦은 응답이 WP-2 에 닿는 결함이 드러난다.
    seedLink(server, 901, 'CL-2', '환불 링크', 2)
    const { user } = await openFirstFromSecond(server)
    await user.click(await screen.findByTestId('issue-external-link-edit-900'))
    fireEvent.change(await screen.findByTestId('issue-relation-title'), { target: { value: '고친 링크' } })
    const saved = gate()
    mswServer.use(http.put('/api/v1/projects/:key/issues/:n/external-links/:id', async () => { await saved.promise }, { once: true }))
    fireEvent.click(screen.getByTestId('issue-relation-submit'))
    await waitFor(() => expect(requests.count('PUT', `${EXT}/900`)).toBe(1))
    // WP-2 재조회도 붙잡는다 — 다시 받은 값이 잘못 넣은 캐시를 덮어 가리지 않게.
    const refetch = gate()
    mswServer.use(http.get('/api/v1/projects/:key/issues/2', async () => { await refetch.promise }))
    await goBack()
    await waitFor(() => expect(heading()).toHaveTextContent('환불 처리'))
    fireEvent.click(screen.getByTestId('issue-relation-add'))
    // 고치기 전에는 WP-1 수정 창이 남아 창이 둘이 된다 — 여기서 멈추지 않고 늦은 응답의 영향까지 본다.
    await screen.findAllByTestId('issue-relation-dialog')

    saved.release()
    expect(await screen.findByText('외부 링크를 고쳤습니다')).toBeInTheDocument()
    await settle()
    const section = screen.getByTestId('issue-relations-section')
    expect(section).toHaveTextContent('환불 링크')
    expect(section).not.toHaveTextContent('고친 링크')
    // 새로 연 창 하나만 열린 채다.
    expect(screen.getByTestId('issue-relation-dialog')).toHaveAttribute('data-state', 'open')
    refetch.release()
  })

  test('댓글 입력과 제목 초안은 다른 이슈로 넘어가지 않는다', async () => {
    const { server } = setup()
    // 제목 편집 중에는 heading 글자로 도착을 알 수 없어, WP-2 에만 있는 링크로 판정한다.
    seedLink(server, 901, 'CL-2', '환불 링크', 2)
    const { user } = await openFirstFromSecond(server)
    setRichText(await screen.findByTestId('issue-comment-input'), '결제 모듈에 쓰던 댓글')
    expect(screen.getByTestId('issue-comment-input')).toHaveTextContent('결제 모듈에 쓰던 댓글')
    await user.click(screen.getByRole('button', { name: '제목 편집' }))
    fireEvent.change(screen.getByTestId('issue-title-input'), { target: { value: '결제 모듈 새 제목' } })
    await goBack()
    await waitFor(() => expect(screen.getByTestId('issue-relations-section')).toHaveTextContent('환불 링크'))
    expect.soft(screen.getByTestId('issue-comment-input')).toHaveTextContent(/^$/)
    expect.soft(screen.queryByTestId('issue-title-input')).not.toBeInTheDocument()
  })
})
