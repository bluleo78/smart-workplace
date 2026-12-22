package com.workplace.wiki.dto;

/**
 * 노트 리비전(버전 기록) 스냅샷 사유(WP-297, 스펙 §6.1) — SESSION·PERIODIC·AI·RESTORE 는 wiki_revision.reason 에 이름
 * 그대로 저장한다. 이 사유가 생기기 전의 행은 reason 이 NULL 이다. EDIT_LOCK·EDIT_UNLOCK 은 저장 값이 아니라 목록 표시 전용이다(아래).
 */
public enum RevisionReason {
  /** 5분 넘게 조용했다가 편집이 다시 시작될 때 — 직전 편집 묶음의 마지막 판. */
  SESSION,
  /** 쉬지 않고 이어지는 편집 중 30분마다 — 긴 편집 세션의 중간 판. */
  PERIODIC,
  /** AI 가 본문을 적용하기 직전 — 되돌리기 대비(✦ 귀속은 ai_actor_id). */
  AI,
  /** 이전 판으로 복원하기 직전 — 복원을 되돌릴 수 있게. */
  RESTORE,
  /**
   * 수정 잠금을 켬(WP-3210) — 목록 표시 전용. wiki_revision 에 저장하지 않고(DB CHECK 도 허용하지 않는다),
   * wiki_page_edit_lock_log 의 행을 리비전 목록에 병합할 때만 쓴다. 본문은 그대로이며 복원 대상이 아니다.
   */
  EDIT_LOCK,
  /** 수정 잠금을 끔(WP-3210) — EDIT_LOCK 과 같이 wiki_page_edit_lock_log 에서 만든 목록 표시 전용 값. */
  EDIT_UNLOCK
}
