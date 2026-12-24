// 라이브러리 화면의 올리기 흐름(WP-3310) — 파일 고르기·놓기 → 같은 이름 확인 → (겹치면) 확인 창 → 전역 업로드 큐.
// 전송·진행·취소·다시 시도는 드라이브와 함께 쓰는 큐가 맡고, 여기는 큐에 넣기 전까지만 맡는다.
import { useEffect, useRef, useState } from 'react'

import { m365DriveApi } from '@/api/m365Drive'
import { useDriveUpload } from '@/components/drive/upload/driveUploadContext'
import { extractApiErrorCode, handleApiError } from '@/lib/api-error'
import type { M365UploadPlace, SharePointItem, UploadConflict } from '@/types/m365Drive'

import { notifyUploadBusy } from '../uploadBusyToast'
import { DRIVE_MAX_UPLOAD_BYTES } from '../uploadLimit'
import type { UploadRoot } from '../uploadQueue'
import type { UploadTarget } from '../useDriveUploadQueue'

/** 확인 창의 한 줄 — index 는 고른 파일 묶음 안 자리(같은 이름을 두 번 골라도 줄마다 따로 정한다). */
export interface M365ConflictRow {
  index: number
  name: string
  existing: SharePointItem
}

/** 겹친 파일의 처리 방법 — 둘 다 보관 / 덮어쓰기 / 건너뛰기. */
export type M365ConflictChoice = Exclude<UploadConflict, 'FAIL'> | 'SKIP'

/** 확인 창이 떠 있는 동안 붙잡아 두는 것 — 자리는 고른 순간의 것이다. */
interface PendingUpload {
  root: UploadRoot
  files: File[]
  rows: M365ConflictRow[]
}

/** 동의 상태는 화면이 갖는다(WP-3356) — 정리(새 폴더·이름 변경·삭제)와 같은 안내 하나를 쓴다. */
export function useM365Upload({
  onConsentRequired,
  onConsentOk,
}: {
  /** 이 계정에 쓰기 동의가 없다. */
  onConsentRequired: (accountId: number) => void
  /** 이 계정의 쓰기 요청(이름 확인)이 통과했다. */
  onConsentOk: (accountId: number) => void
}) {
  const queue = useDriveUpload()
  const [checking, setChecking] = useState(false)
  const [pending, setPending] = useState<PendingUpload | null>(null)
  // 이름 확인 중인가 — 렌더를 기다리지 않고 두 번째 고르기를 막는다(확인 창이 뜬 뒤는 pending 이 맡는다).
  const lockedRef = useRef(false)
  const controllerRef = useRef<AbortController | null>(null)

  // 화면을 떠나면 확인을 끊는다 — 보이지 않는 곳에서 업로드가 시작되지 않게.
  useEffect(() => () => controllerRef.current?.abort(), [])

  /** 큐에 넣는다 — 처리 방법을 안 정한 파일은 FAIL(덮어쓰지 않는다). 큐가 바쁘면 false. */
  const enqueue = (root: UploadRoot, files: File[], conflicts = new Map<number, M365ConflictChoice>()): boolean => {
    const targets = files.flatMap<UploadTarget>((file, i) => {
      const choice = conflicts.get(i) ?? 'FAIL'
      return choice === 'SKIP' ? [] : [{ file, path: [], conflict: choice }]
    })
    if (queue.start(targets, root)) return true
    notifyUploadBusy()
    return false
  }

  /** 파일을 골랐거나 놓았다 — 자리는 이 순간에 잡아, 확인하는 동안 폴더를 옮겨도 바뀌지 않는다. */
  const pick = async (files: File[], place: M365UploadPlace) => {
    if (files.length === 0) return
    if (queue.busy || lockedRef.current || pending) {
      notifyUploadBusy()
      return
    }
    const root: UploadRoot = { kind: 'm365', ...place }
    // 1GB 넘는 파일은 확인하지 않는다 — 큐가 요청 없이 실패 행으로 둔다.
    const sendable = files.filter((f) => f.size <= DRIVE_MAX_UPLOAD_BYTES)
    if (sendable.length === 0) {
      enqueue(root, files)
      return
    }
    const controller = new AbortController()
    controllerRef.current = controller
    lockedRef.current = true
    setChecking(true)
    try {
      const names = [...new Set(sendable.map((f) => f.name))]
      const conflicts = await m365DriveApi.checkUploadNames(
        place.driveId,
        place.itemId,
        place.accountId,
        names,
        controller.signal,
      )
      if (controller.signal.aborted) return
      onConsentOk(place.accountId)
      const existing = new Map(conflicts.map((c) => [c.name, c.item]))
      const rows = files.flatMap((file, index) => {
        const item = file.size <= DRIVE_MAX_UPLOAD_BYTES ? existing.get(file.name) : undefined
        return item ? [{ index, name: file.name, existing: item }] : []
      })
      if (rows.length === 0) enqueue(root, files)
      else setPending({ root, files, rows })
    } catch (err) {
      if (controller.signal.aborted) return
      const code = extractApiErrorCode(err)
      if (code === 'SHAREPOINT_WRITE_CONSENT_REQUIRED') onConsentRequired(place.accountId)
      // 권한 없음은 파일마다 실패 행으로 알려야 한다 — 확인을 건너뛰고 FAIL 로 넣으면 서버가 파일마다 거절한다.
      else if (code === 'SHAREPOINT_UPLOAD_FORBIDDEN') enqueue(root, files)
      else handleApiError(err, '업로드 실패')
    } finally {
      setChecking(false)
      lockedRef.current = false
    }
  }

  /** 확인 창의 「업로드」 — 큐가 바쁘면 고른 값을 잃지 않게 창을 그대로 둔다. */
  const confirm = (choices: Map<number, M365ConflictChoice>) => {
    if (pending && enqueue(pending.root, pending.files, choices)) setPending(null)
  }

  return {
    busy: queue.busy,
    checking,
    pending,
    pick,
    confirm,
    /** 확인 창의 취소·닫기 — 아무 파일도 올리지 않는다. */
    cancel: () => setPending(null),
  }
}
