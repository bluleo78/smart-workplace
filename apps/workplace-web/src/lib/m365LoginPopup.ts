// Microsoft 로그인 창 공용 모듈(WP-3371) — 메일·드라이브 연결이 같은 이름의 창을 함께 쓰므로,
// 「지금 이 창을 누가 쓰나」를 화면·훅 밖에 하나로 두고 지난 시도의 늦은 응답을 가려낸다.
// 로그인 결과가 어느 시도의 것인지는 인가 주소의 state 로 가린다(WP-3420).
import { getM365AuthorizeUrl } from '@/api/mailAccounts'
import { markPopupTaken } from '@/lib/m365-oauth'

/** 로그인에서 함께 요청할 SharePoint 권한 */
export interface M365LoginOptions {
  sharepoint?: boolean
  sharepointWrite?: boolean
}

export interface M365LoginAttempt {
  /** 사용자가 로그인 창을 닫았나 */
  isClosed(): boolean
  /** 더 새로운 시도(메일·드라이브 어느 쪽이든)가 같은 창을 쓰나 */
  isSuperseded(): boolean
  /** 이 결과가 내 것일 수 있나 — state 가 없으면 true, 있으면 받은 인가 주소의 state 와 같을 때만(주소를 받기 전이면 false) */
  isOwnResult(state: string | undefined): boolean
  /** 더 기다리지 않는다 — 창은 바로 닫지 않고, 아직 주소를 못 받았으면 응답이 올 때 닫는다 */
  abandon(): void
}

/** 지금 로그인 창을 쓰는 시도 — 창을 여는 데 성공한 새 시도만 바꾼다. */
let currentAttempt: M365LoginAttempt | null = null

/** 창을 동기로 열고 인가 주소를 받아 보낸다. 팝업이 막히면 null(조회도 하지 않는다). onError 는 살아 있는 시도의 조회 실패에만 부른다. */
export function startM365Login(opts: M365LoginOptions | undefined, onError: () => void): M365LoginAttempt | null {
  // 동기 open 필수 — 비동기 뒤에는 사용자 제스처가 풀려 팝업이 차단된다.
  const popup = window.open('', 'm365-oauth', 'width=520,height=640')
  if (!popup) return null
  // 앞 로그인의 콜백 화면이 남아 있으면 그 자동 닫기를 멈춘다(WP-3420).
  markPopupTaken(popup)

  let abandoned = false
  // 이 시도가 창에 실은 인가 주소의 state
  let ownState: string | null = null
  const attempt: M365LoginAttempt = {
    isClosed: () => popup.closed,
    isSuperseded: () => currentAttempt !== attempt,
    // 끝냈거나 버린 시도는 어떤 결과도 받지 않는다 — 다시 그리기 전에 같은 결과가 거듭 와도 한 번만 알린다.
    isOwnResult: (state) => !abandoned && (state === undefined || state === ownState),
    // currentAttempt 는 비우지 않는다 — 비우면 버린 시도가 밀려난 것으로 보여 빈 창을 닫지 못한다.
    abandon: () => {
      abandoned = true
    },
  }
  currentAttempt = attempt

  // 버렸거나 밀려난 시도의 응답은 주소·오류를 건너뛴다. 창은 다른 시도가 쓰고 있지 않을 때만 닫는다.
  const discardIfStale = () => {
    if (!abandoned && !attempt.isSuperseded()) return false
    if (!attempt.isSuperseded()) popup.close()
    return true
  }
  void getM365AuthorizeUrl(opts)
    .then((url) => {
      if (discardIfStale()) return
      // 창에 싣기 전에 기억한다 — 로그인 결과가 내 것인지 가리는 기준이다.
      ownState = new URL(url, window.location.origin).searchParams.get('state')
      popup.location.href = url
    })
    .catch(() => {
      // 사용자가 이미 창을 닫았으면 실패가 아니라 취소다 — 창을 감시하는 쪽이 알린다.
      if (discardIfStale() || popup.closed) return
      popup.close()
      onError()
    })

  return attempt
}
