// 작성창 닫힘 뒤 초점 복귀(WP-2871 — 디자인 시스템 10-accessibility H 「닫히면 직전 트리거 요소로 포커스 복귀」,
// 탐색 체크리스트 F3 「트리거가 사라졌으면 합리적 대체」). ✕ 로 닫힌 뒤 초점이 BODY 로 떨어지지 않고
// ① 연 트리거 → ② 사이드바 「편지쓰기」(mail-compose-new) → ③ 본문 영역(#main-content) 순으로 돌아간다.
// 닫는 순간 초점이 이미 밖에 있으면 건드리지 않는다. 브라우저 없이 판정되므로 vitest 화면 테스트다(E2E 아님).
// 리뷰 후속 2·3(WP-2871 2차): ② 메뉴·팝오버·토스트처럼 오버레이에서 연 작성창은 오버레이 밖 마지막 초점을 대체 후보로 남겨
// 오버레이가 사라져도 진짜 출발점으로 돌아간다 ③ 회차(열기→닫기)가 열려 있는 동안 다시 openCompose 해도 처음 연 트리거를 덮지 않는다.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, expect, test } from 'vitest'

import { useMailCompose } from '@/components/mail/MailComposeContext'
import { renderMail } from '@/test/kits/mail/testkit-b4'

/** 사이드바 「편지쓰기」로 작성창을 열고 그 단추(닫힘 복귀 ① 트리거)를 돌려준다. */
async function openNew(view: ReturnType<typeof renderMail>) {
  const trigger = await screen.findByTestId('mail-compose-new')
  await view.user.click(trigger)
  await screen.findByTestId('mail-compose-dock')
  return trigger
}

/** ✕ 로 닫고 도크가 사라질 때까지 기다린다 — 닫힘 커밋이 DOM 에 반영된 뒤에 초점 복귀가 돈다. */
async function closeViaX(view: ReturnType<typeof renderMail>) {
  await view.user.click(screen.getByRole('button', { name: '닫기' }))
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
}

test('작성창을 「편지쓰기」로 열어 ✕ 로 닫으면 초점이 「편지쓰기」 단추로 돌아간다', async () => {
  const view = renderMail('/mail/1')
  const trigger = await openNew(view)
  await closeViaX(view)
  expect(document.activeElement).toBe(trigger)
})

test('연 트리거와 「편지쓰기」가 모두 사라졌으면 본문 영역으로 돌아간다', async () => {
  const view = renderMail('/mail/1')
  const trigger = await openNew(view)
  const main = document.createElement('div')
  main.id = 'main-content'
  main.tabIndex = -1
  document.body.append(main) // renderMail 은 앱 셸을 거치지 않아 테스트가 본문 영역을 만든다
  trigger.remove()
  await closeViaX(view)
  expect(document.activeElement).toBe(main)
  main.remove()
})

// 구현 전에도 통과하는 회귀 가드 — 초점이 이미 밖에 있으면 복귀하지 않는 동작을 고정한다(WP-2871 계획 룰링).
test('닫는 순간 초점이 이미 다른 곳에 있으면 그대로 둔다', async () => {
  const view = renderMail('/mail/1')
  await openNew(view)
  const outside = document.createElement('button')
  document.body.append(outside)
  outside.focus()
  fireEvent.click(screen.getByRole('button', { name: '닫기' })) // 초점을 옮기지 않는 클릭
  await waitFor(() => expect(screen.queryByTestId('mail-compose-dock')).not.toBeInTheDocument())
  expect(document.activeElement).toBe(outside)
  outside.remove()
})

/** 작성 컨텍스트 — 프로브가 렌더 때마다 최신 값을 잡아 두어, 테스트가 act 안에서 openCompose 를 직접 부른다. */
const ctx: { current: ReturnType<typeof useMailCompose> | null } = { current: null }

/** 컨텍스트 프로브 — renderMail 트리에 openCompose 단추를 넣지 않고 공급자 안에서 회차 중 다시 열기를 부르게 잡아 둔다. */
function CtxProbe() {
  const compose = useMailCompose()
  useEffect(() => {
    ctx.current = compose
  })
  return null
}

afterEach(() => {
  // 다음 테스트가 풀린 공급자의 컨텍스트를 읽지 않게 비운다.
  ctx.current = null
})

/** 클릭 없이 공급자에 직접 openCompose 를 불러 연다 — 회차 중 다시 열기와 오버레이 밖 단추 없는 경로가 같은 방식으로 작성창을 연다. */
function openViaCtx() {
  act(() => {
    ctx.current!.openCompose({
      mode: 'new',
      accountId: 1,
      to: [],
      cc: [],
      bcc: [],
      subject: '',
      initialHtml: '',
      quote: null,
      inReplyToMessageId: null,
    })
  })
}

// 리뷰 후속 3 — 회차 중 다시 openCompose(예: 편집 중 다른 메일 답장)가 닫힘 복귀 대상을 덮지 않는다.
// 1차 코드는 두 번째 openCompose 시점의 초점(도크 밖 임의 요소)으로 triggerRef 가 바뀌어 처음 연 트리거를 잃는다.
test('작성창이 열린 채 다시 열어도 처음 연 트리거를 잃지 않는다', async () => {
  const view = renderMail('/mail/1', { extra: <CtxProbe /> })
  const first = await openNew(view)
  // 회차가 열린 뒤 초점이 임의 요소에 있는 상태에서 다른 메일 답장처럼 다시 열기
  const inside = document.createElement('button')
  document.body.append(inside)
  inside.focus()
  openViaCtx()
  await closeViaX(view)
  expect(document.activeElement).toBe(first)
  inside.remove()
})

// 리뷰 후속 2 — 오버레이(메뉴·팝오버) 안 요소에서 연 작성창은 그 요소가 사라져도 진짜 출발점(오버레이 밖 마지막 초점)으로 돌아간다.
// 1차 코드는 끊긴 트리거(메뉴 항목)를 건너뛰고 사이드바 「편지쓰기」로 가지만, 대체 후보가 그 자리를 잇는다.
test('오버레이 메뉴 안 요소에서 연 뒤 메뉴가 사라지면 메뉴를 연 단추로 돌아간다', async () => {
  const view = renderMail('/mail/1', { extra: <CtxProbe /> })
  const menuButton = document.createElement('button')
  menuButton.setAttribute('aria-expanded', 'true') // 오버레이를 여는 제어 요소 — 진짜 열기 단추만 대체 후보로 받는다(머지 후 리뷰 후속 1)
  document.body.append(menuButton)
  menuButton.focus() // 오버레이 밖 마지막 초점 기록 — 메뉴를 연 단추가 진짜 출발점이다
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  const item = document.createElement('button')
  menu.append(item)
  document.body.append(menu)
  item.focus() // 오버레이 안 초점 — openCompose 는 이 요소를 트리거로 저장하고, 이 요소가 곧 사라진다
  openViaCtx()
  await screen.findByTestId('mail-compose-dock')
  menu.remove() // 트리거와 메뉴가 DOM 에서 끊긴 상태로 닫는다 — 실제 메뉴가 닫히는 순간과 같다
  await closeViaX(view)
  expect(document.activeElement).toBe(menuButton)
  menuButton.remove()
})

// 머지 후 리뷰 후속 1 — 오버레이를 여는 제어 요소가 아닌 기록은 받지 않는다.
// Safari 처럼 클릭이 초점을 주지 않는 경우·초점 없는 요소로 오버레이를 열면 기록은 오버레이와 무관한 옛 초점이다.
test('기록이 오버레이 제어 요소가 아니면 대체 후보로 쓰지 않고 사이드바로 돌아간다', async () => {
  const view = renderMail('/mail/1', { extra: <CtxProbe /> })
  const stale = document.createElement('button') // aria-* 없는 임의 요소 — 오버레이와 무관한 옛 초점
  document.body.append(stale)
  stale.focus()
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  const item = document.createElement('button')
  menu.append(item)
  document.body.append(menu)
  item.focus()
  openViaCtx()
  await screen.findByTestId('mail-compose-dock')
  menu.remove()
  await closeViaX(view)
  expect(document.activeElement).toBe(screen.getByTestId('mail-compose-new'))
  stale.remove()
})

// 머지 후 리뷰 후속 1 — 닫힌 콤보박스처럼 aria-expanded 은 있지만 값이 "false" 인 기록도 받지 않는다.
// 통합 검색(SearchPalette)·받는사람 콤보박스는 닫힌 상태에서도 속성을 갖고 있어, "속성 존재"만 보면 오버레이와 무관한 옛 초점으로 통과한다.
test('aria-expanded 이 false 인 기록은 대체 후보로 쓰지 않는다', async () => {
  const view = renderMail('/mail/1', { extra: <CtxProbe /> })
  const closedCombo = document.createElement('button')
  closedCombo.setAttribute('aria-expanded', 'false')
  document.body.append(closedCombo)
  closedCombo.focus() // 오버레이와 무관한 옛 초점 — 닫힌 콤보박스의 검색칸 등
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  const item = document.createElement('button')
  menu.append(item)
  document.body.append(menu)
  item.focus()
  openViaCtx()
  await screen.findByTestId('mail-compose-dock')
  menu.remove()
  await closeViaX(view)
  expect(document.activeElement).toBe(screen.getByTestId('mail-compose-new'))
  closedCombo.remove()
})

// 머지 후 리뷰 후속 3 — 회차가 열려 있는 동안 저장된 트리거가 끊겼으면(쓸모없는 값) 새 초점으로 덮어 쓴다.
// 앞 라운드 코드는 가드가 끊긴 옛 트리거를 그대로 지켜, 복귀가 사이드바로만 갔다.
test('회차 중 저장된 트리거가 사라지면 다시 열 때 새 트리거를 받는다', async () => {
  const view = renderMail('/mail/1', { extra: <CtxProbe /> })
  const first = await openNew(view)
  first.remove() // 처음 트리거가 DOM 에서 끊긴 채 회차가 열려 있다
  const next = document.createElement('button')
  document.body.append(next)
  next.focus()
  openViaCtx() // 저장된 것이 끊겼으니 새 값으로 덮는다
  await closeViaX(view)
  expect(document.activeElement).toBe(next)
  next.remove()
})
