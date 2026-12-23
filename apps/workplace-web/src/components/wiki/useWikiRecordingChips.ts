// 본문 근거 칩의 누름 가능 범위(WP-3234) — 녹음 목록을 칩 플러그인(wikiRecordingChips)에 알린다.
import type { Editor } from '@tiptap/react'
import { useEffect, useMemo } from 'react'

import type { RecordingList } from '@/types/wikiRecording'

import { setPlayableRecordings } from './wikiRecordingChips'

/**
 * enabled 가 아니면(공유 화면) 전부 글자, 목록이 아직 없으면 전부 누를 수 있고(누르면 녹음 칸이 받아 본다),
 * 있으면 목록에 있는 녹음만 누를 수 있다 — 지워진 녹음의 근거는 글자로 남는다.
 */
export function useWikiRecordingChips(editor: Editor | null, enabled: boolean, list: RecordingList | undefined): void {
  const ids = useMemo(() => (list ? new Set(list.items.map((r) => r.id)) : null), [list])
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    setPlayableRecordings(editor.view, enabled ? (ids ?? 'unknown') : 'none')
  }, [editor, enabled, ids])
}
