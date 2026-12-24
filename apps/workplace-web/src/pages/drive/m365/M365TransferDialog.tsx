// 라이브러리 항목의 이동·복사 창(WP-3357) — 창 상태·요청·실패 처리를 여기 모으고 화면은 핸들만 부른다.
// 창은 여는 순간의 자리(라이브러리·폴더·계정)와 항목을 붙잡고, 열 때마다 회차(round)를 갖는다 — 늦게 끝난 요청이 뒤에 연 창을 건드리지 않게.
import { type Ref, useImperativeHandle, useRef, useState } from 'react'
import { toast } from 'sonner'

import { m365DriveApi } from '@/api/m365Drive'
import { extractApiError } from '@/lib/api-error'
import { onIdentityChange } from '@/lib/auth/identityChange'
import { followM365Copy } from '@/lib/drive/m365CopyFollow'
import { m365CopyTargets } from '@/lib/m365Drive'
import type { M365LibrariesResponse, M365TransferPlace, SharePointItem } from '@/types/m365Drive'

import { useDialogSubmit } from '../useDialogSubmit'
import { M365FolderPicker } from './M365FolderPicker'
import { describeCreateFolderError, isUnknownOutcome, unknownMessage, useM365EditRun } from './useM365EditRun'

export type M365TransferMode = 'move' | 'copy'

/** 화면이 이동·복사 창을 여는 핸들. */
export interface M365TransferDialogHandle {
  open(mode: M365TransferMode, place: M365TransferPlace, item: SharePointItem): void
}

interface TransferState {
  round: number
  mode: M365TransferMode
  place: M365TransferPlace
  item: SharePointItem
}

/** 응답을 기다리는 동안 신원이 바뀌면 끊는 신호 — 앞 사용자의 결과가 새 사용자에게 알림으로 뜨지 않게. 끝나면 release 를 부른다. */
function identitySignal() {
  const identity = new AbortController()
  const release = onIdentityChange(() => identity.abort())
  return { signal: identity.signal, release }
}

export function M365TransferDialog({
  ref,
  libraries,
  onConsentRequired,
  onConsentOk,
  onDeleted,
  returnFocus,
}: {
  ref: Ref<M365TransferDialogHandle>
  /** 복사할 곳 후보의 원본 — 아직 못 받았으면 지금 라이브러리만 고를 수 있다. */
  libraries: M365LibrariesResponse | undefined
  onConsentRequired: (accountId: number) => void
  onConsentOk: (accountId: number) => void
  /** 항목이 그 폴더에서 빠졌다(옮김·없어짐). */
  onDeleted: (itemId: string) => void
  /** 행이 사라질 때 초점을 받을 곳(목록 영역). */
  returnFocus: () => void
}) {
  const { run, refresh, left, succeeded, consentHandled, refreshIfUnknown } = useM365EditRun({ onConsentRequired, onConsentOk })
  const { submit, isSubmitting } = useDialogSubmit()
  const [dialog, setDialog] = useState<TransferState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const round = useRef(0)
  // 창이 닫히며 초점을 목록 영역으로 보낼지 — 행이 사라질 때만. 아니면 기본대로 메뉴 단추.
  const focusList = useRef(false)

  // 핸들은 한 번만 만든다 — setState 와 ref 만 써서 낡을 값이 없다.
  useImperativeHandle(
    ref,
    () => ({
      open: (mode, place, item) => {
        focusList.current = false
        setError(null)
        setDialog({ round: ++round.current, mode, place, item })
      },
    }),
    [],
  )

  const close = () => {
    round.current++
    setDialog(null)
  }

  /** 이동 확정 — 실패는 창 안에 보이고, 창을 닫았거나 화면을 떠난 뒤의 실패는 토스트로 알린다. */
  const move = (current: TransferState, targetItemId: string | null) =>
    submit(current, async () => {
      const { round: own, place, item } = current
      setError(null)
      // 앞선 확정이 남긴 초점 예약을 지운다.
      focusList.current = false
      const { signal, release } = identitySignal()
      try {
        const outcome = await run(place, () =>
          m365DriveApi.moveItem(
            place.driveId,
            item.id,
            {
              accountId: place.accountId,
              // 루트는 키를 아예 넣지 않는다.
              ...(targetItemId != null ? { targetItemId } : {}),
            },
            signal,
          ),
        )
        if (outcome !== 'consent') onDeleted(item.id)
        if (outcome === 'done') toast.success('이동했습니다')
        if (round.current !== own) return
        if (outcome !== 'consent') focusList.current = true
        close()
      } catch (err) {
        if (signal.aborted) return
        const unknown = isUnknownOutcome(err)
        const message = unknown ? unknownMessage('옮기지 못했습니다') : extractApiError(err, '옮기지 못했습니다')
        if (left.current || round.current !== own) {
          toast.error(message)
          return
        }
        // 결과를 모르면 이미 옮겨져 다시 읽은 목록에서 행이 사라질 수 있다.
        if (unknown) focusList.current = true
        setError(message)
      } finally {
        release()
      }
    })

  /** 복사 확정 — 접수되면 창을 닫고 결과 추적에 맡긴다. 원본 행은 남으므로 초점은 항목이 없어졌을 때만 목록으로 보낸다. */
  const copy = (current: TransferState, target: { driveId: string; itemId: string | null }) =>
    submit(current, async () => {
      const { round: own, place, item } = current
      setError(null)
      focusList.current = false
      const { signal, release } = identitySignal()
      try {
        const outcome = await run(
          place,
          async () => {
            const accepted = await m365DriveApi.copyItem(
              place.driveId,
              item.id,
              {
                accountId: place.accountId,
                targetDriveId: target.driveId,
                // 루트는 키를 아예 넣지 않는다.
                ...(target.itemId != null ? { targetItemId: target.itemId } : {}),
              },
              signal,
            )
            // 창을 닫았거나 화면을 떠났어도 접수된 복사는 끝까지 알린다. 기다리지 않는다 — 창이 처리 중으로 남지 않게.
            void followM365Copy({ token: accepted.token, itemName: item.name, onSettled: () => refresh(target.driveId) })
          },
          { onDone: null, onUnknown: target.driveId },
        )
        if (outcome === 'gone') {
          // 없어진 것이 원본인지 옮길 곳인지 알 수 없다 — 원본은 run 이 읽었다.
          if (target.driveId !== place.driveId) refresh(target.driveId)
          onDeleted(item.id)
        }
        if (round.current !== own) return
        if (outcome === 'gone') focusList.current = true
        close()
      } catch (err) {
        if (signal.aborted) return
        const message = isUnknownOutcome(err)
          ? unknownMessage('복사하지 못했습니다')
          : extractApiError(err, '복사하지 못했습니다')
        if (left.current || round.current !== own) toast.error(message)
        else setError(message)
      } finally {
        release()
      }
    })

  /**
   * 창의 새 폴더 — 성공·동의 없음·결과 모름은 다른 정리 요청과 같이 처리한다. 실패 문구는 창의 입력 줄 아래에 보이고, 창을 닫았거나
   * 화면을 떠난 뒤의 실패는 토스트로 알린다. 404 는 삼키지 않아야 해서 run 을 쓰지 않는다.
   */
  const createFolder = async (current: TransferState, driveId: string, parentId: string | null, name: string) => {
    const { round: own, place } = current
    const { signal, release } = identitySignal()
    try {
      const folder = await m365DriveApi.createFolder(
        driveId,
        { accountId: place.accountId, ...(parentId != null ? { itemId: parentId } : {}), name },
        signal,
      )
      succeeded(place.accountId, driveId)
      return folder
    } catch (err) {
      if (signal.aborted) throw err
      // 동의가 없으면 확정과 같이 안내하고 창을 닫는다.
      if (consentHandled(err, place.accountId)) {
        if (round.current === own) close()
      } else {
        refreshIfUnknown(err, driveId)
        if (left.current || round.current !== own) toast.error(describeCreateFolderError(err))
      }
      throw err
    } finally {
      release()
    }
  }

  if (!dialog) return null
  const { place, item, mode } = dialog
  const submitting = isSubmitting(dialog)

  return (
    <M365FolderPicker
      key={dialog.round}
      title={mode === 'move' ? '이동' : '복사'}
      subject={{ label: item.name, kind: item.folder ? 'folder' : 'file', mimeType: item.mimeType ?? '' }}
      action={mode}
      accountId={place.accountId}
      driveId={place.driveId}
      libraryName={place.libraryName}
      libraries={
        mode === 'copy'
          ? m365CopyTargets(libraries, place.accountId, { driveId: place.driveId, name: place.libraryName })
          : undefined
      }
      initialTrail={place.path}
      // 주소의 항목 id 가 아니라 경로로 판정한다 — 루트를 실제 id 주소로 열면 경로가 비어 있다.
      currentFolderId={place.path.at(-1)?.id ?? null}
      disabledFolderId={item.folder ? item.id : undefined}
      submitting={submitting}
      error={error}
      onConfirm={(target) => void (mode === 'move' ? move(dialog, target.itemId) : copy(dialog, target))}
      createFolder={(driveId, parentId, name) => createFolder(dialog, driveId, parentId, name)}
      onClose={() => {
        // 이동을 처리하는 중에 닫으면 그 행은 곧 사라진다.
        if (submitting && mode === 'move') focusList.current = true
        close()
      }}
      onCloseAutoFocus={(e) => {
        if (!focusList.current) return
        focusList.current = false
        e.preventDefault()
        returnFocus()
      }}
    />
  )
}
