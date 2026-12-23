// 느린 기기에서 쓴 직후 바로 저장하는 상황(WP-3321) — 저장이 라우터 위치(transition)보다 먼저 끝나야 드러나는 결함용.
import { expect, type Page } from '@playwright/test'

/**
 * CPU 를 6배 늦춘 채 입력칸에 글을 넣자마자 단추를 누르고, 주소가 url 이 되면 늦춤을 푼다.
 * 늦추는 까닭: 늦추지 않으면 라우터 위치가 저장보다 먼저 따라와 결함이 가끔만 드러난다. fill·click 은 사이가 벌어져 한 번에 한다.

 * 브라우저 테스트인 까닭: jsdom 은 transition 을 곧바로 끝내 이 순서가 저절로 나오지 않는다.
 * 늦춰도 결함이 드물게 숨을 수 있다 — 매번 잡는 것은 순서를 붙들어 만드는 useSheetHistory.test.tsx 다.
 */
export async function typeAndClickAtOnce(page: Page, { inputId, value, button, url }: { inputId: string; value: string; button: string; url: RegExp }) {
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
    await page.getByRole('button', { name: button }).evaluate(
      (el: HTMLButtonElement, { inputId, value }) => {
        const input = document.getElementById(inputId) as HTMLInputElement
        // React 가 값 변화를 알아채도록 네이티브 setter 로 넣고 input 이벤트를 보낸다.
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        el.click()
      },
      { inputId, value },
    )
    await expect(page).toHaveURL(url)
  } finally {
    // 앱을 이어 쓰는 다음 테스트로 늦춤이 새지 않게 한다.
    await cdp.detach()
  }
}
