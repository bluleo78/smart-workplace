/**
 * 접수한 SharePoint·OneDrive 복사의 결과 추적(WP-3357).
 *
 * 복사는 Microsoft 쪽에서 시간이 걸려 접수 토큰으로 끝날 때까지 묻는다. 화면과 독립된 함수라 다른 화면으로 옮겨도 이어지고,
 * 탭을 닫거나 새로고침하면 알림만 나오지 않는다(복사는 Microsoft 에서 계속된다).
 */
import { toast } from 'sonner'

import { m365DriveApi } from '../../api/m365Drive'
import { sleep } from '../abortableWait'
import { apiErrorStatus, isTransientRequestError } from '../api-error'
import { onIdentityChange } from '../auth/identityChange'

/** 처음 세 번의 확인 간격 — 작은 파일은 금방 끝난다. */
const FIRST_DELAYS = [1000, 2000, 3000]
const STEADY_DELAY = 5000
/** 이보다 오래 걸리면 확인을 그만둔다. */
const GIVE_UP_MS = 30 * 60_000

/** 늦은 실패 문구 — 여러 복사 가운데 어느 것인지 알 수 있게 파일 이름을 앞에 둔다. */
function failureMessage(itemName: string, code?: string, message?: string): string {
  const failed = `"${itemName}" 복사하지 못했습니다`
  // 바로 거절될 때의 화면 문구와 같게.
  if (code === 'SHAREPOINT_NOT_FOUND') return `${failed} — 찾을 수 없습니다`
  // 이유가 「복사하지 못했습니다」 자체면 되풀이하지 않는다.
  if (!message || code === 'SHAREPOINT_COPY_FAILED') return failed
  return `${failed} — ${message}`
}

/**
 * 복사가 끝날 때까지 확인하고 토스트 하나를 「복사하는 중」에서 결과로 바꾼다. reject 하지 않는다 — 요청 오류에는 토큰 헤더가 들어 있다.
 * onSettled 는 완료·실패·포기에 한 번 부른다. 로그아웃·계정 전환(신원 바뀜·401)은 토스트만 닫고 부르지 않는다.
 */
export async function followM365Copy({
  token,
  itemName,
  onSettled,
}: {
  token: string
  itemName: string
  /** 대상 목록을 새로 읽을 때 — 결과를 확인하지 못해도 이미 복사됐을 수 있다. */
  onSettled: () => void
}): Promise<void> {
  const id = toast.loading(`"${itemName}" 복사하는 중…`)
  // 신원이 바뀌면 대기·진행 중 요청을 끊는다 — 다음 사용자에게 앞 사용자의 파일 이름이 남지 않게.
  const controller = new AbortController()
  const { signal } = controller
  const unsubscribe = onIdentityChange(() => {
    controller.abort()
    toast.dismiss(id)
  })
  // 횟수가 아니라 시각으로 잰다 — 백그라운드 탭은 타이머가 느려진다.
  const deadline = Date.now() + GIVE_UP_MS
  try {
    for (let attempt = 0; ; attempt++) {
      await sleep(FIRST_DELAYS[attempt] ?? STEADY_DELAY, signal)
      // 타이머가 밀려 마감을 넘겼어도 한 번은 묻고 포기한다.
      const expired = Date.now() >= deadline
      try {
        const { status, code, message } = await m365DriveApi.copyStatus(token, signal)
        // 끊긴 뒤에 온 응답은 알리지 않는다.
        if (signal.aborted) return
        if (status === 'COMPLETED') {
          toast.success(`"${itemName}" 복사했습니다`, { id })
          onSettled()
          return
        }
        // 실패는 바로 멈춘다 — 다시 물으면 서버 감사에 실패가 또 남는다.
        if (status === 'FAILED') {
          toast.error(failureMessage(itemName, code, message), { id })
          onSettled()
          return
        }
      } catch (err) {
        // 취소 오류는 일시 오류처럼 보여 분류 전에 가른다.
        if (signal.aborted) return
        if (apiErrorStatus(err) === 401) {
          toast.dismiss(id)
          return
        }
        // 5xx·네트워크·시간 초과·429 는 복사 실패가 아니라 확인 실패라 다시 묻는다. 그 밖(404 만료 등)은 다시 물어도 같다.
        if (!isTransientRequestError(err)) break
      }
      if (expired) break
    }
    toast.error(`"${itemName}" 복사 결과를 확인하지 못했습니다. 복사한 곳의 목록을 확인하세요`, { id })
    onSettled()
  } catch (err) {
    // 대기가 끊긴 것은 정상 종료다.
    if (!signal.aborted) throw err
  } finally {
    unsubscribe()
  }
}
