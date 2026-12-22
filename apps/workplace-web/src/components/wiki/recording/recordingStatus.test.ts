// 녹음 줄 상태 판정 테스트(WP-3232).
import { describe, expect, test } from 'vitest'

import type { Recording } from '@/types/wikiRecording'

import { recordingHasAudio, recordingRowState, recordingStateLabel } from './recordingStatus'

const rec = (over: Partial<Recording> = {}): Recording => ({
  id: 1,
  startedAt: '2026-12-22T05:00:00Z',
  startedAtConfirmed: false,
  durationMs: 60000,
  status: 'READY',
  failedStage: null,
  errorCode: null,
  diarized: false,
  speakers: [],
  audioDeletedAt: null,
  audioExpiresAt: null,
  canRetry: false,
  utteranceCount: 3,
  ...over,
})
const label = (r: Recording, pct: number | null = null, canEdit = true) => recordingStateLabel(recordingRowState(r, pct, canEdit))

describe('녹음 줄 상태어', () => {
  test('올리는 중은 퍼센트가 있으면 함께', () => {
    expect(label(rec({ status: 'UPLOADING' }), 42)).toBe('올리는 중 42%')
    expect(label(rec({ status: 'UPLOADING' }), null)).toBe('올리는 중')
  })
  test('변환·받아쓰기는 변환 중', () => {
    expect(label(rec({ status: 'CONVERTING' }))).toBe('변환 중')
    expect(label(rec({ status: 'TRANSCRIBING' }))).toBe('변환 중')
  })
  test('실패는 다시 시도 가능 여부로 갈린다', () => {
    expect(label(rec({ status: 'FAILED', canRetry: true }))).toBe('변환 실패 · 다시 시도')
    expect(label(rec({ status: 'FAILED', canRetry: false }))).toBe('변환 실패')
  })
  test('보기 권한은 다시 시도 가능해도 「변환 실패」 로만 보인다', () => {
    expect(recordingRowState(rec({ status: 'FAILED', canRetry: true }), null, false)).toEqual({ kind: 'failed', canRetry: false })
    expect(label(rec({ status: 'FAILED', canRetry: true }), null, false)).toBe('변환 실패')
  })
  test('소리가 있는 줄은 ready·silent 뿐', () => {
    expect(recordingHasAudio(recordingRowState(rec(), null, true))).toBe(true)
    expect(recordingHasAudio(recordingRowState(rec({ utteranceCount: 0 }), null, true))).toBe(true)
    expect(recordingHasAudio(recordingRowState(rec({ audioDeletedAt: '2026-12-01T00:00:00Z' }), null, true))).toBe(false)
    expect(recordingHasAudio(recordingRowState(rec({ status: 'CONVERTING' }), null, true))).toBe(false)
  })
  test('전문 줄이 없으면 음성 없음', () => {
    expect(label(rec({ utteranceCount: 0 }))).toBe('음성 없음')
  })
  test('소리가 지워졌으면 줄 수가 0 이어도 만료가 먼저', () => {
    expect(label(rec({ audioDeletedAt: '2026-12-01T00:00:00Z', utteranceCount: 0 }))).toBe('소리 보관 기간 만료')
    expect(label(rec({ audioDeletedAt: '2026-12-01T00:00:00Z' }))).toBe('소리 보관 기간 만료')
  })
  test('평범한 준비됨은 상태어가 없다', () => {
    expect(label(rec())).toBeNull()
  })
})
