// 녹음 줄의 상태 판정(WP-3232) — 서버 상태·소리 지움·전문 줄 수·이 브라우저의 올리기 진행으로 줄이 보일 모습을 하나로 정한다.
import type { Recording } from '@/types/wikiRecording'

/** 줄이 보일 상태 — ready 만 평범한 줄(재생·전문), 나머지는 짧은 상태어가 붙는다. */
export type RecordingRowState =
  | { kind: 'uploading'; percent: number | null }
  | { kind: 'converting' }
  | { kind: 'failed'; canRetry: boolean }
  | { kind: 'silent' }
  | { kind: 'expired' }
  | { kind: 'ready' }

/**
 * 녹음 한 건의 줄 상태. uploadPercent 는 이 브라우저가 올리는 중일 때만 있다(다른 곳에서 올리면 null → 퍼센트 없이 「올리는 중」).
 * canEdit 가 아니면(보기 권한) 서버가 다시 시도를 허락해도 canRetry 는 false 다 — 보는 사람은 「변환 실패」 만 본다.
 * 소리가 지워졌으면 전문 줄 수와 상관없이 만료가 먼저다 — 재생할 소리가 없다는 사실이 더 중요하다.
 */
export function recordingRowState(r: Recording, uploadPercent: number | null, canEdit: boolean): RecordingRowState {
  switch (r.status) {
    case 'UPLOADING':
      return { kind: 'uploading', percent: uploadPercent }
    case 'CONVERTING':
    case 'TRANSCRIBING':
      return { kind: 'converting' }
    case 'FAILED':
      return { kind: 'failed', canRetry: r.canRetry && canEdit }
    case 'READY':
      if (r.audioDeletedAt) return { kind: 'expired' }
      if (r.utteranceCount === 0) return { kind: 'silent' }
      return { kind: 'ready' }
  }
}

/** 아직 올리거나 변환하는 중인 녹음인가 — 회의록 작성에서 빠진다. */
export function isRecordingInProgress(r: Recording): boolean {
  return r.status === 'UPLOADING' || r.status === 'CONVERTING' || r.status === 'TRANSCRIBING'
}

/** 소리를 재생할 수 있는 줄인가 — 평범한 줄(ready)과 음성 없음(silent)만. */
export function recordingHasAudio(s: RecordingRowState): boolean {
  return s.kind === 'ready' || s.kind === 'silent'
}

/** 상태어 — 평범한 줄(ready)은 null. 이 스토리가 쓰는 짧은 문구만 둔다. */
export function recordingStateLabel(s: RecordingRowState): string | null {
  switch (s.kind) {
    case 'uploading':
      return s.percent == null ? '올리는 중' : `올리는 중 ${s.percent}%`
    case 'converting':
      return '변환 중'
    case 'failed':
      return s.canRetry ? '변환 실패 · 다시 시도' : '변환 실패'
    case 'silent':
      return '음성 없음'
    case 'expired':
      return '소리 보관 기간 만료'
    case 'ready':
      return null
  }
}
