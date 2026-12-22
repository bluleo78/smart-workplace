// WP-3153: 저장한 「마지막 위치」가 아직 열리는지 확인한다 — 지워졌거나 권한을 잃은 곳으로 레일이 보내지 않게 하는 방어.
// 같은 queryKey·queryFn 으로 fetchQuery 해 화면이 쓰는 캐시를 공유하고, 갓 받은 캐시는 다시 요청하지 않는다.
import type { QueryClient } from '@tanstack/react-query'

import { driveApi } from '../api/drive'
import { listMailAccounts } from '../api/mailAccounts'
import { messagingApi } from '../api/messaging'
import { projectsApi } from '../api/projects'
import { driveKeys } from '../hooks/queries/driveKeys'
import { messagingKeys } from '../hooks/queries/messagingKeys'
import { mailAccountKeys } from '../hooks/queries/useMailAccounts'
import { projectKeys } from '../hooks/queries/useProjects'
import { isNotFoundOrForbiddenError } from './api-error'
import { splitPath } from './appLastLocation'

/** ok: 열린다(또는 확인할 것 없음) · gone: 없어졌거나 권한 없음 · error: 확인 실패(기록 유지). */
export type LastLocationCheck = 'ok' | 'gone' | 'error'

/** 방금 받은 캐시는 다시 요청하지 않는 기간. */
const STALE_MS = 30_000

/** fetchQuery 공통 옵션 — 재시도하지 않고 캐시를 짧게 재사용한다. */
function opts<T>(queryKey: readonly unknown[], queryFn: () => Promise<T>) {
  return { queryKey, queryFn, staleTime: STALE_MS, retry: false as const }
}

/** 저장한 경로를 서버에 물어 아직 열리는지 판정한다. 404·403 → gone, 그 밖의 실패 → error. */
export async function checkAppLastLocation(path: string, qc: QueryClient): Promise<LastLocationCheck> {
  const { pathname, search } = splitPath(path)
  const params = new URLSearchParams(search)
  const seg = pathname.split('/').filter((s) => s !== '')

  try {
    if (seg[0] === 'projects' && seg[1]) {
      const key = seg[1]
      await qc.fetchQuery(opts(projectKeys.detail(key), () => projectsApi.get(key).then((r) => r.data)))
      return 'ok'
    }
    if (seg[0] === 'chat' && seg[1] === 'channels' && seg[2]) {
      const id = Number(seg[2])
      await qc.fetchQuery(opts(messagingKeys.detail(id), () => messagingApi.getChannel(id).then((r) => r.data)))
      return 'ok'
    }
    if (seg[0] === 'chat' && seg[1] === 'dms' && seg[2]) {
      const id = Number(seg[2])
      const dms = await qc.fetchQuery(opts(messagingKeys.dms(), () => messagingApi.listDms().then((r) => r.data)))
      return dms.some((d) => d.id === id) ? 'ok' : 'gone'
    }
    if (seg[0] === 'mail' && seg[1]) {
      const id = Number(seg[1])
      const accounts = await qc.fetchQuery(opts(mailAccountKeys.all, listMailAccounts))
      return accounts.some((a) => a.id === id) ? 'ok' : 'gone'
    }
    if (seg[0] === 'drive' && seg[1] === 'spaces' && seg[2]) {
      const id = Number(seg[2])
      const folderId = params.get('folderId')
      // 공간과 폴더는 서로 기다릴 필요가 없어 함께 묻는다 — 어느 하나라도 실패하면 아래 catch 가 판정한다.
      await Promise.all([
        qc.fetchQuery(opts(driveKeys.space(id), () => driveApi.getSpace(id).then((r) => r.data))),
        folderId ? driveApi.getFolderPath(Number(folderId)) : undefined,
      ])
      return 'ok'
    }
    return 'ok'
  } catch (e) {
    return isNotFoundOrForbiddenError(e) ? 'gone' : 'error'
  }
}
