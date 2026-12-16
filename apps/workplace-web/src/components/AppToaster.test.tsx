// 앱 토스트 영역 AppToaster(WP-1428) — 토스트 컨테이너 section 의 접근성 이름이 sonner 영어 기본값
// 「Notifications」가 아니라 한국어 「알림 토스트」로 나오는지 본다.
// sonner 는 토스트가 없어도 section 을 늘 그리고, next-themes ThemeProvider 없이도 useTheme 이 기본값을 돌려준다.
import { render, screen } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { describe, expect, it } from 'vitest'

import { AppToaster } from './AppToaster'

describe('AppToaster 접근성 이름', () => {
  it('토스트 영역 이름이 한국어 「알림 토스트」로 시작하고 영어 기본값은 없다', () => {
    render(<AppToaster />)
    // 스크린리더가 읽는 그대로 — 랜드마크(region)를 접근성 이름으로 찾는다.
    const region = screen.getByRole('region', { name: /^알림 토스트(\s|$)/ })
    const label = region.getAttribute('aria-label')
    // sonner 는 이름 뒤에 단축키 표기(alt+T)를 늘 덧붙이므로 앞부분으로 판정한다.
    expect(label).toMatch(/^알림 토스트(\s|$)/)
    expect(label).not.toContain('Notifications')
  })
})

// WP-2895 — sonner 2.0.7 Toaster 는 구독 effect deps 가 [toasts] 라 목록이 바뀔 때마다 구독을 다시 걸어,
// 같은 커밋에서 앞선 형제의 효과가 부른 toast() 가 구독자 없이 사라졌다(2.0.8 에서 deps [] 로 고침).
// 「앞 토스트 dismiss + 효과에서 발행」을 한 커밋으로 만들어 회귀를 지킨다.
// AppToaster 의 duration prop 에 Infinity 를 넘겨 자동 닫힘을 막는다. 테스트 사이 토스트 정리는 setup.ts 의 afterEach 가 한다.

/** 마운트 효과에서 토스트를 띄우는 형제 — Toaster 보다 앞에 두어 효과가 Toaster 의 다시 구독보다 먼저 돈다. */
function EffectToaster({ message, id }: { message: string; id: string }) {
  useEffect(() => {
    toast(message, { id })
  }, [message, id])
  return null
}

/** 지금 떠 있는 Harness 의 트리거 — 마운트 동안만 들고, 언마운트되면 비워 다음 테스트가 옛 setter 를 부르지 않게 한다. */
let showEffect: (() => void) | null = null

function Harness({ message, id }: { message: string; id: string }) {
  const [show, setShow] = useState(false)
  useEffect(() => {
    // 앞 토스트 dismiss 와 마운트를 같은 rAF 흐름에서 일으켜 Toaster 의 목록 변화와 효과 발행이 겹치게 한다.
    // 이 순서로 sonner 2.0.7 에서 두 테스트가 늘 실패하는 것을 확인했다(3/3) — 순서를 바꾸면 2.0.7 로 다시 확인한다.
    showEffect = () => {
      toast.dismiss('prev')
      requestAnimationFrame(() => setShow(true))
    }
    return () => {
      showEffect = null
    }
  }, [])
  return (
    <>
      {show && <EffectToaster message={message} id={id} />}
      <AppToaster duration={Infinity} />
    </>
  )
}

function triggerSameCommit() {
  if (!showEffect) throw new Error('Harness 가 마운트되지 않았다')
  showEffect()
}

describe('AppToaster 구독 틈(WP-2895)', () => {
  it('앞 토스트를 닫는 커밋에 효과에서 띄운 토스트도 보인다', async () => {
    render(<Harness message="효과 토스트" id="fx" />)
    toast('앞 토스트', { id: 'prev' })
    await screen.findByText('앞 토스트')
    triggerSameCommit()
    expect(await screen.findByText('효과 토스트')).toBeInTheDocument()
  })

  it('같은 id 로 다시 띄운 토스트도 같은 커밋에서 갱신된다', async () => {
    render(<Harness message="바뀐 글" id="same" />)
    toast('처음 글', { id: 'same' })
    toast('앞 토스트', { id: 'prev' })
    await screen.findByText('처음 글')
    await screen.findByText('앞 토스트')
    triggerSameCommit()
    expect(await screen.findByText('바뀐 글')).toBeInTheDocument()
  })
})
