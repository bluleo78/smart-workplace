package com.workplace.global.share;

import java.time.Instant;
import java.util.Optional;

/**
 * 외부 연동(예: GitLab 저장소 연동)이 이슈 상태를 바꾸는 쓰기 포트(WP-2367). 연동 모듈이 issue 모듈의 저장소·알림·이벤트 클래스를 직접 import 하지
 * 않고, 상태 변경과 그에 딸린 후속(알림·화면 갱신·AI 요약)을 issue 쪽 구현에 맡기려고 둔다.
 */
public interface IssueIntegrationStatusPort {

  /**
   * 연동이 할 일 이슈를 진행 중으로 옮긴다. 옮겼으면 true. 이슈가 할 일이 아니거나, 프로젝트에 진행 중 범주 상태가 없거나, 읽은 뒤 그 사이 사람이 먼저 바꿨으면
   * 아무것도 하지 않고 false.
   *
   * @param projectId 이슈가 속한 프로젝트 id
   * @param issueId 이슈 id
   * @param actorLabel 행위자 표시 이름(예: "GitLab 연동") — 이력·알림에 사람 대신 보인다
   * @param at 변경 시각(이력 시각)
   */
  boolean startIfTodo(long projectId, long issueId, String actorLabel, Instant at);

  /**
   * 닫기 결과 — 되돌릴 때 필요한 이전 상태 id 와 닫은 상태 id.
   *
   * @param prevStatusId 닫기 전 프로젝트 상태 id
   * @param doneStatusId 옮겨 간 완료 범주 프로젝트 상태 id
   */
  record Closed(long prevStatusId, long doneStatusId) {}

  /**
   * 이슈가 열림(할 일·진행 중)이면 프로젝트 기본 완료 상태로 닫는다. 이미 종료이거나, 완료 범주 상태가 없거나, 읽은 뒤 그 사이 바뀌었으면 아무것도 하지 않고
   * empty.
   *
   * @param actorLabel 행위자 표시 이름(예: "메일 자동 완료")
   * @param at 닫은 시각(closed_at·이력 시각)
   */
  Optional<Closed> closeIfOpen(long projectId, long issueId, String actorLabel, Instant at);

  /** {@link #closeIfOpenByUser} 결과 — 닫았는지, 경합으로 못 닫았는지, 닫을 범주 상태가 프로젝트에 없는지. */
  enum CloseResult {
    /** 닫았다. */
    CLOSED,
    /** 이미 닫혔거나 그 사이 상태가 바뀌어 닫지 않았다(경합). */
    CHANGED,
    /** 옮겨 갈 범주의 기본 상태가 프로젝트에 없어 닫지 못했다 — 프로젝트 상태 설정 문제. */
    NO_TARGET_STATUS
  }

  /** 사람이 닫을 때 옮겨 갈 범주 — 완료로 닫을지, 취소로 닫을지(WP-2395 리뷰 후속). */
  enum CloseAs {
    /** 프로젝트 기본 완료(DONE 범주) 상태로 닫는다. */
    DONE,
    /** 프로젝트 기본 취소(CANCELED 범주) 상태로 닫는다 — 취소된 일이 완료로 집계되지 않게. */
    CANCELED
  }

  /**
   * 사람이 「완료된 듯」 제안을 확정해 이슈를 닫는다(WP-2395). {@link #closeIfOpen} 과 같은 조건(열림일 때만, 닫을 범주의 기본 상태 필요,
   * 경합이면 아무것도 안 함)이되 이력·이벤트 행위자가 라벨이 아니라 사람이다. 닫을 범주(완료·취소)는 closeAs 로 고른다 — 그 범주 상태가 프로젝트에 없으면 닫지
   * 않고 {@link CloseResult#NO_TARGET_STATUS}, 그 사이 이슈 상태가 바뀌어 못 닫았으면 {@link CloseResult#CHANGED}(경합과
   * 설정 문제를 호출자가 가르도록).
   *
   * @param closeAs 옮겨 갈 범주(완료·취소)
   * @param actorUserId 확정한 사람
   * @param at 닫은 시각(closed_at·이력 시각)
   */
  CloseResult closeIfOpenByUser(
      long projectId, long issueId, CloseAs closeAs, long actorUserId, Instant at);

  /**
   * 자동으로 닫은 이슈를 사람이 되돌린다 — 아직 닫은 상태 그대로이고 닫은 뒤 상태 변경 이력이 없을 때만 이전 상태(프로젝트에 없으면 기본 할 일)로 열어 true.
   * 조건이 안 맞으면 아무것도 하지 않고 false.
   *
   * @param prevStatusId 닫기 전 상태 id
   * @param doneStatusId 닫을 때 옮겨 간 상태 id
   * @param closedAt 닫은 시각 — 이보다 뒤의 상태 변경 이력이 있으면 사람이 이미 손댄 것
   * @param actorUserId 되돌린 사람
   * @param at 되돌린 시각
   */
  boolean reopenIfUnchanged(
      long projectId,
      long issueId,
      long prevStatusId,
      long doneStatusId,
      Instant closedAt,
      long actorUserId,
      Instant at);
}
