// 같은 대상의 저장을 한 번에 하나씩, 기다리는 것은 가장 새 값만 보낸다(WP-3575).
// 저장 둘이 함께 가면 서버에 뒤바뀌어 닿아 앞 값이 말없이 남을 수 있다. 화면을 나갔다 돌아와도 순서가 지켜지게 모듈에 둔다.
// TanStack 의 mutation scope 를 쓰지 않는 까닭: 기다리던 저장이 탭이 가려진 동안 멈추고, 로그아웃(캐시 비우기)하면 영영 끝나지 않는다.
import { onIdentityChange } from './auth/identityChange'
import { holdUnsavedInput } from './unsavedInput'

/** 차례를 기다리는 저장 — start 는 저장이 끝날 때까지 기다리고 거절하지 않는다. */
interface WaitingSave {
  start: () => Promise<void>
  drop: () => void
}

/** 저장 중인 대상 하나 — 뒤에 기다리는 저장은 많아야 하나다. */
interface ActiveSave {
  waiting: WaitingSave | null
}

const active = new Map<string, ActiveSave>()

/**
 * key 의 앞 저장이 끝난 뒤 save 를 부르고 그 결과를 돌려준다. 앞 저장이 실패해도 보낸다.
 * 기다리는 사이 더 새 저장이 오거나 로그인 신원이 바뀌면 보내지 않고 null 로 끝난다.
 */
export function saveLatestOnly<T>(key: string, save: () => Promise<T>): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const start = async () => {
      try {
        resolve(await save())
      } catch (e) {
        reject(e)
      }
    }
    const current = active.get(key)
    if (!current) {
      void run(key, start)
      return
    }
    current.waiting?.drop()
    // 기다리는 값은 아직 서버로 가지 않았다 — 보낼 때까지 탭 닫기를 묻는다.
    const release = holdUnsavedInput()
    current.waiting = {
      start: () => {
        release()
        return start()
      },
      drop: () => {
        release()
        resolve(null)
      },
    }
  })
}

/** 첫 저장부터 기다리는 것이 없을 때까지 차례로 보낸다. */
async function run(key: string, first: () => Promise<void>): Promise<void> {
  const current: ActiveSave = { waiting: null }
  active.set(key, current)
  /** 기다리던 저장을 꺼낸다. */
  const takeWaiting = () => {
    const { waiting } = current
    current.waiting = null
    return waiting
  }
  const finish = () => {
    stopWatching()
    active.delete(key)
  }
  // 기다리던 값이 다음 사용자의 토큰으로 나가지 않게 버리고, 다음 사용자의 저장이 앞 사용자의 요청을 기다리지 않게 자리를 비운다.
  const stopWatching = onIdentityChange(() => {
    takeWaiting()?.drop()
    finish()
  })
  await first()
  for (let next = takeWaiting(); next; next = takeWaiting()) await next.start()
  // 신원이 바뀐 뒤 새로 시작한 저장의 자리는 건드리지 않는다.
  if (active.get(key) === current) finish()
}
