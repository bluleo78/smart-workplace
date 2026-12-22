// WP-3153: 앱 레일 「마지막 위치 복원」 훅 — 주소가 바뀔 때마다 앱별 마지막 위치를 기록하고,
// 다른 앱에서 레일 아이콘을 누르면 그 앱에서 마지막으로 보던 곳(아직 열리면)으로 보낸다.
// 기록과 복원이 「대신 보낸 첫 화면은 기록하지 않음」 상태를 함께 써야 해서 한 훅으로 묶었다(AppRail 에서 한 번 부른다).
import { useQueryClient } from '@tanstack/react-query'
import type { MouseEvent } from 'react'
import { useEffect, useRef } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'

import { useAuth } from '@/hooks/useAuth'
import {
  clearAppLastLocation,
  lastLocationAppForRailHref,
  readAppLastLocation,
  restorableLocation,
  writeAppLastLocation,
} from '@/lib/appLastLocation'
import { checkAppLastLocation } from '@/lib/appLastLocationCheck'
import type { StorageOwner } from '@/lib/userScopedKey'
import { withTimeout } from '@/lib/withTimeout'

import type { RailItem } from './appRailModules'

/**
 * 복원 확인의 시간 제한(ms). 네트워크가 멈추면 레일 클릭이 아무 반응 없는 것처럼 보이므로,
 * 이 시간 안에 끝나지 않으면 확인 실패(error)로 보고 앱 첫 화면으로 보낸다(기록은 남긴다).
 */
const CHECK_TIMEOUT_MS = 3000

/** 지금 로그인 사용자·워크스페이스의 저장 주인. 로그인 전이면 null(기록·복원하지 않는다). */
function useStorageOwner(): StorageOwner | null {
  const { user, activeTenant } = useAuth()
  const userId = user?.id
  const tenantId = activeTenant?.tenantId ?? null
  return userId === undefined ? null : { userId, tenantId }
}

/**
 * 앱별 마지막 위치를 기록하고, 레일 링크 클릭 처리기를 돌려준다.
 *
 * - 기록: 주소가 바뀔 때마다 복원 주소로 정규화해 그 앱의 마지막 위치로 쓴다. 기록하지 않는 주소(다른 앱·새로 만들기 등)는 건드리지 않는다.
 * - 복원: 다른 앱에서 누르면 기록한 곳이 아직 열리는지 확인한 뒤 그곳으로 보낸다.
 *   새 탭 열기(보조 키·가운데 클릭), 이미 그 앱에 있을 때, 기록이 없을 때는 Link 기본 이동(href)을 그대로 둔다.
 * - 확인이 실패해 첫 화면(item.href)으로 대신 보내면, 그 도착과 뒤이은 replace 이동(첫 화면 리다이렉트 사슬)은 기록하지 않는다 —
 *   사용자가 고른 곳이 아니라서, 기록하면 지킨(error) 기록을 덮는다. 다음 PUSH·POP 이동부터 다시 기록한다.
 */
export function useAppLastLocation(): (e: MouseEvent<HTMLAnchorElement>, item: RailItem, active: boolean) => void {
  const navigate = useNavigate()
  const location = useLocation()
  const navigationType = useNavigationType()
  const qc = useQueryClient()
  const owner = useStorageOwner()
  const userId = owner?.userId
  const tenantId = owner?.tenantId ?? null
  const { pathname, search, key } = location

  // 대신 보낸 첫 화면의 기록 멈춤 — landingKey 는 대신 보낸 이동이 도착한 위치의 key(도착 전이면 null).
  // key 로 도착을 가려 StrictMode 이중 실행(같은 key)에도 도착을 다시 「다음 이동」으로 보지 않는다.
  const suppressRef = useRef<{ landingKey: string | null } | null>(null)
  // 확인(비동기) 중 주소가 바뀌었는지 판정하려고 최신 location.key 를 ref 로 들고 있는다.
  const keyRef = useRef(key)
  // 확인 중인 요청 — 같은 앱을 또 누르면 무시하고(두 번 이동 방지),
  // 다른 앱을 누르면 새 요청이 앞선 확인을 대체한다(마지막에 누른 앱으로 가도록).
  const inFlightRef = useRef<{ app: string } | null>(null)

  useEffect(() => {
    keyRef.current = key
  }, [key])

  useEffect(() => {
    if (userId === undefined) return
    const suppress = suppressRef.current
    if (suppress) {
      // 대신 보낸 이동 뒤 첫 위치가 그 도착이다.
      if (suppress.landingKey === null) suppress.landingKey = key
      if (key === suppress.landingKey || navigationType === 'REPLACE') return
      suppressRef.current = null
    }
    const loc = restorableLocation(pathname, search)
    if (loc) writeAppLastLocation(loc.app, { userId, tenantId }, loc.path)
  }, [pathname, search, key, navigationType, userId, tenantId])

  return (e, item, active) => {
    // 새 탭·새 창 열기는 브라우저 기본 동작을 지킨다.
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    if (active || !owner) return
    const app = lastLocationAppForRailHref(item.href)
    if (!app) return
    const path = readAppLastLocation(app, owner)
    if (!path) return

    e.preventDefault()
    if (inFlightRef.current?.app === app) return
    const request = { app }
    inFlightRef.current = request
    const startKey = keyRef.current
    void withTimeout(checkAppLastLocation(path, qc), CHECK_TIMEOUT_MS)
      .then((checked) => {
        // 제한 시간을 넘기면 undefined — 확인 실패(error)로 본다.
        const result = checked ?? 'error'
        // 더 나중에 누른 앱의 확인이 있으면 이 결과는 버린다.
        if (inFlightRef.current !== request) return
        // 확인하는 동안 사용자가 다른 곳으로 옮겼으면 그 선택을 존중해 이동하지 않는다.
        if (keyRef.current !== startKey) return
        if (result === 'ok') {
          navigate(path)
          return
        }
        // 사라졌거나 권한을 잃은 곳은 기록을 지운다. 확인 실패(error)는 일시적일 수 있어 기록을 남긴다.
        if (result === 'gone') clearAppLastLocation(app, owner)
        // 대신 보낸 첫 화면(과 그 리다이렉트)은 기록하지 않는다 — error 때 남긴 기록을 덮지 않게.
        suppressRef.current = { landingKey: null }
        navigate(item.href)
      })
      .finally(() => {
        // 내가 아직 진행 중인 요청일 때만 비운다 — 대체된 요청이 새 요청을 지우지 않게.
        if (inFlightRef.current === request) inFlightRef.current = null
      })
  }
}
