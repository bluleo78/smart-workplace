// 라이브러리 정리 요청의 공통 처리(WP-3356·3357) — 새 폴더·이름 변경·삭제(M365EditDialogs)와 이동·복사(M365TransferDialog)가 함께 쓴다.
import { useQueryClient } from '@tanstack/react-query'
import axios from 'axios'
import { useCallback, useEffect, useRef } from 'react'
import { toast } from 'sonner'

import { m365DriveKeys } from '@/hooks/queries/m365DriveKeys'
import { extractApiError, extractApiErrorCode, handleApiError, isNotFoundError, isServerError } from '@/lib/api-error'
import type { M365UploadPlace } from '@/types/m365Drive'

/** 요청의 끝 — 됐다 / 대상이 없어졌다 / 쓰기 동의가 없다. 그 밖의 실패는 던져진다. */
export type M365EditOutcome = 'done' | 'gone' | 'consent'

/**
 * 결과를 모르는 실패인가 — 응답이 없거나 5xx 인데 도메인 코드가 없다. Microsoft 에서는 이미 됐을 수 있고 서버 문구도 내부 문구라
 * 그대로 보이지 않는다. 코드가 있는 5xx 는 서버가 이유를 아는 실패다.
 */
export function isUnknownOutcome(err: unknown): boolean {
  return axios.isAxiosError(err) && (!err.response || isServerError(err)) && extractApiErrorCode(err) == null
}

/** 결과를 모르는 실패의 문구 — 무엇을 못 했는지 앞에 붙인다. */
export const unknownMessage = (failed: string) => `${failed}. 목록을 확인한 뒤 다시 시도하세요`

/** 폴더 고르기 창의 새 폴더 실패 문구 — 입력 줄 아래와, 창이 없을 때의 토스트가 같이 쓴다. */
export const describeCreateFolderError = (err: unknown) =>
  isUnknownOutcome(err) ? unknownMessage('만들지 못했습니다') : extractApiError(err, '폴더를 만들지 못했습니다.')

/** 그 라이브러리의 폴더 목록·항목 조회를 새로 읽는다 — 기다리지 않는다(재조회 실패를 정리 실패로 보이지 않게). */
function useM365Refresh() {
  const queryClient = useQueryClient()
  return useCallback(
    (driveId: string) => {
      void queryClient.invalidateQueries({ queryKey: m365DriveKeys.childrenOf(driveId) })
      void queryClient.invalidateQueries({ queryKey: m365DriveKeys.itemsOf(driveId) })
    },
    [queryClient],
  )
}

export function useM365EditRun({
  onConsentRequired,
  onConsentOk,
}: {
  onConsentRequired: (accountId: number) => void
  /** 이 계정의 정리 요청이 통과했다 — 쓰기 동의가 있다. */
  onConsentOk: (accountId: number) => void
}) {
  const refresh = useM365Refresh()
  // 화면을 떠났는지 — 떠난 뒤에 온 실패는 창에도 동의 안내 줄에도 보일 곳이 없어 토스트로 알린다.
  const left = useRef(false)
  useEffect(() => {
    left.current = false
    return () => {
      left.current = true
    }
  }, [])

  /** 쓰기 동의가 없는 실패면 안내하고 true. */
  const consentHandled = (err: unknown, accountId: number): boolean => {
    // 이름 겹침도 409 라 상태가 아니라 코드로 가른다.
    if (extractApiErrorCode(err) !== 'SHAREPOINT_WRITE_CONSENT_REQUIRED') return false
    if (left.current) handleApiError(err, '쓰기 권한이 아직 없습니다')
    else onConsentRequired(accountId)
    return true
  }

  /** 결과를 모르는 실패면 이미 반영됐을 수 있어 그 라이브러리를 새로 읽는다. */
  const refreshIfUnknown = (err: unknown, driveId: string) => {
    if (isUnknownOutcome(err)) refresh(driveId)
  }

  /** 정리 요청이 통과했다 — 남아 있던 동의 안내를 걷고, 바뀐 라이브러리가 있으면(null 이 아니면) 새로 읽는다. */
  const succeeded = (accountId: number, changedDriveId: string | null) => {
    onConsentOk(accountId)
    if (changedDriveId != null) refresh(changedDriveId)
  }

  /**
   * 공통 처리 — 동의 없음·404 는 여기서 알리고 정상으로 끝내 창이 닫히게 한다. 그 밖은 다시 던지되, 결과를 모르는 실패는 목록을
   * 먼저 다시 읽는다.
   */
  const run = async (
    place: M365UploadPlace,
    request: () => Promise<unknown>,
    /** 쓰기가 반영되는 라이브러리 — 성공·결과 모름에 새로 읽는다. null 은 성공해도 아직 바뀐 것이 없다(복사 접수). */
    changes: { onDone: string | null; onUnknown: string } = { onDone: place.driveId, onUnknown: place.driveId },
  ): Promise<M365EditOutcome> => {
    try {
      await request()
    } catch (err) {
      // 쓰는 쪽이 스스로 끊은 요청은 알리거나 새로 읽지 않는다.
      if (axios.isCancel(err)) throw err
      if (consentHandled(err, place.accountId)) return 'consent'
      if (!isNotFoundError(err)) {
        refreshIfUnknown(err, changes.onUnknown)
        throw err
      }
      toast.error('찾을 수 없습니다')
      refresh(place.driveId)
      return 'gone'
    }
    succeeded(place.accountId, changes.onDone)
    return 'done'
  }

  return { run, refresh, left, succeeded, consentHandled, refreshIfUnknown }
}
