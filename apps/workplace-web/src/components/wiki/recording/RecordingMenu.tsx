// 녹음 줄의 ··· 메뉴(WP-3232) — 편집자는 시각·화자·다시 변환·내려받기·삭제, 보기 권한은 내려받기만. 맨 아래 흐린 소리 삭제 예정일.
import { MoreHorizontal } from 'lucide-react'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import { Button } from '@/components/ui/button'
import { formatAudioDeleteDate } from '@/lib/recordingTime'

import type { RecordingRowState } from './recordingStatus'

interface Props {
  state: RecordingRowState
  canEdit: boolean
  /** 소리가 있는가(지워지지 않은 준비된 녹음). */
  hasAudio: boolean
  /** 소리가 지워질 예정 시각 — 이미 지웠거나 계속 보관이면 null. */
  audioExpiresAt: string | null
  /** 전문이 있는 녹음인가 — 화자 이름 메뉴의 조건(화자는 전문에서 고친다). */
  hasTranscript: boolean
  diarized: boolean
  onEditTime: () => void
  onOpenTranscript: () => void
  onReconvert: () => void
  onDownload: () => void
  onDelete: () => void
}

/** 줄 메뉴. 보일 항목도 안내도 없으면 단추 자체를 그리지 않는다. */
export function RecordingMenu(p: Props) {
  // 올리는 중인 줄은 「올리기 취소」 가 지우기를 대신하므로 편집 항목·삭제를 모두 숨긴다.
  const editable = p.canEdit && p.state.kind !== 'uploading'
  const showExpiry = p.audioExpiresAt != null && p.hasAudio
  const hasAny = editable || p.hasAudio || showExpiry
  if (!hasAny) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="녹음 메뉴">
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {editable && <DropdownMenuItem onSelect={p.onEditTime}>시각 고치기</DropdownMenuItem>}
        {editable && p.diarized && p.hasTranscript && <DropdownMenuItem onSelect={p.onOpenTranscript}>화자 이름</DropdownMenuItem>}
        {editable && p.hasAudio && <DropdownMenuItem onSelect={p.onReconvert}>다시 변환</DropdownMenuItem>}
        {p.hasAudio && <DropdownMenuItem onSelect={p.onDownload}>소리 내려받기</DropdownMenuItem>}
        {editable && (
          <DropdownMenuItem variant="destructive" onSelect={p.onDelete}>
            삭제
          </DropdownMenuItem>
        )}
        {showExpiry && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              {formatAudioDeleteDate(p.audioExpiresAt as string)}
            </DropdownMenuLabel>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
