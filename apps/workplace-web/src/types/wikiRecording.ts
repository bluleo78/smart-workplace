// 노트 회의 녹음(WP-3231·WP-3232) 웹 계약 — 서버 com.workplace.wiki.recording.dto 와 같은 모양이다.

/** 녹음 처리 단계 — 올리는 중 → 변환 중 → 받아쓰는 중 → 준비됨, 어느 단계든 실패할 수 있다. */
export type RecordingStatus = 'UPLOADING' | 'CONVERTING' | 'TRANSCRIBING' | 'READY' | 'FAILED'

/** 화자 한 명 — userId 는 구성원을 골라 붙였을 때만 있다. */
export interface RecordingSpeaker {
  no: number
  name: string
  userId: number | null
}

/** 노트에 붙은 녹음 한 건. */
export interface Recording {
  id: number
  startedAt: string
  /** 시작 시각을 사람이 확인(고침)했는가. */
  startedAtConfirmed: boolean
  durationMs: number | null
  status: RecordingStatus
  failedStage: string | null
  errorCode: string | null
  diarized: boolean
  speakers: RecordingSpeaker[]
  /** 소리를 지운 시각 — 보관 기간이 지났을 때(전문·화자는 남는다). */
  audioDeletedAt: string | null
  /** 소리가 지워질 예정 시각 — 계속 보관이면 null. */
  audioExpiresAt: string | null
  canRetry: boolean
  utteranceCount: number
}

/** 노트의 녹음 목록 — usable 이 false 면 새 녹음을 올릴 수 없다(꺼짐·엔진 없음). */
export interface RecordingList {
  usable: boolean
  items: Recording[]
}

/** 발화 한 줄 — 시각은 소리 처음부터의 밀리초. */
export interface Utterance {
  seq: number
  startMs: number
  endMs: number
  speakerNo: number | null
  text: string
}

/** 전문 한 쪽 — next 는 이어 받을 때 after 로 넘길 마지막 순번, 더 없으면 null. */
export interface UtterancePage {
  items: Utterance[]
  next: number | null
}

/** 재생·내려받기 봉인 주소(같은 출처 상대 경로)와 만료 시각. */
export interface RecordingPlaybackUrl {
  url: string
  expiresAt: string
}

/** 이어 올리기 상태 — 전체 크기와 서버가 받은 바이트. */
export interface RecordingUploadSession {
  id: number
  chunkSize: number
  receivedBytes: number
  size: number
}

/** 소리 보관 일수 선택지 — null 은 계속 보관. */
export type RetentionDays = 30 | 90 | 365 | null

/** 회의록 작업 단계(WP-3234) — 항목 뽑는 중 → 본문에 넣는 중 → 넣음 → 되돌림, 어느 단계든 실패할 수 있다. */
export type MinutesStatus = 'RUNNING' | 'GENERATED' | 'APPLIED' | 'UNDONE' | 'FAILED'

/** 노트의 회의록 작성 상태 — 작업이 없으면 jobId·status·requestedBy 가 null. */
export interface MinutesState {
  /** 가장 최근 작업. */
  jobId: number | null
  status: MinutesStatus | null
  /** 그 작업을 누른 사람. */
  requestedBy: number | null
  errorCode: string | null
  /** 화면에 그대로 보일 서버 문구(사용 한도 대기). */
  errorMessage: string | null
  /** 아직 올리거나 변환 중이라 작성에 쓰지 못하는 녹음 수 — 화면 문구는 녹음 목록에서 세고, 이 값은 목록이 뒤처졌는지 볼 때 쓴다. */
  skippedRecordings: number
  hasMinutes: boolean
  canAdd: boolean
  canUndo: boolean
  /** 되돌릴 작업 id — 뒤에 실패한 「새로 추가」가 있으면 jobId 와 다르다. */
  undoJobId: number | null
}

/** 워크스페이스 녹음 정책 — 엔진 이름·호스트는 붙은 음성 변환 엔진이 없으면 null. */
export interface RecordingPolicy {
  enabled: boolean
  retentionDays: RetentionDays
  engineName: string | null
  engineHost: string | null
}
