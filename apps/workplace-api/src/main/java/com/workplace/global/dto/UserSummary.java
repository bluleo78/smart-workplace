package com.workplace.global.dto;

import com.fasterxml.jackson.annotation.JsonInclude;

/**
 * 이슈 응답 내부에서 사용하는 사용자 요약. id/username/name/kind 만 노출한다. Phase 5a 에서 kind 가 추가됨 — 프론트에서 AGENT 배지 등
 * 분기에 사용한다.
 *
 * <p>active 는 「이 워크스페이스에서 활성」(WP-417 {@code WorkspaceActive})을 아는 응답만 채운다 — 지금은 이슈 담당자(WP-1080: 정지된
 * 담당자를 담당자 칸·작업 목록에서 「비활성」으로 구분)와 AI 작업의 작업자(WP-1160: 담당에서 빠진 작업자도 정지 여부를 보인다). 채우지 않는 응답(null)은
 * JSON 에 싣지 않아 다른 화면의 응답 모양은 그대로다.
 */
public record UserSummary(
    Long id,
    String username,
    String name,
    String kind,
    @JsonInclude(JsonInclude.Include.NON_NULL) Boolean active) {

  /** 활성 여부를 모르는(싣지 않는) 요약 — 담당자 밖의 기존 사용처. */
  public UserSummary(Long id, String username, String name, String kind) {
    this(id, username, name, kind, null);
  }

  /** 시스템 주체의 kind(WP-2185) — 사람(HUMAN)·AI(AGENT)가 아닌, 워크플로우 일정 같은 시스템이 한 일. */
  public static final String SYSTEM_KIND = "SYSTEM";

  /** 시스템 주체의 화면 이름. */
  public static final String SYSTEM_NAME = "시스템";

  /**
   * 시스템 주체 요약(WP-2185) — 일정이 만든 이슈처럼 사용자 행이 없는(보고자 NULL) 일의 주체. 사람으로 가장하지 않으려고 id·username 은 비우고 화면
   * 이름 「시스템」과 kind SYSTEM 만 싣는다.
   */
  public static UserSummary system() {
    return new UserSummary(null, null, SYSTEM_NAME, SYSTEM_KIND);
  }

  /**
   * 이력 행위자의 화면 이름(WP-2185) — 행위자 id 가 없으면 시스템(워크플로우 일정 등)이 한 일이라 「시스템」, 있으면 사용자 행의 이름. 이슈 이력·홈 최근
   * 활동처럼 행위자를 바깥 조인으로 읽는 곳이 같은 규칙을 쓰게 한 곳에 둔다.
   */
  public static String actorName(Long actorId, String userName) {
    return actorId == null ? SYSTEM_NAME : userName;
  }

  /**
   * 이력 행위자의 표시 이름 — {@link #actorName(Long, String)} 에 더해, 행위자가 없는 이력에 라벨({@code actor_label}, 예
   * 「GitLab 연동」, WP-2343)이 있으면 「시스템」 대신 그 라벨을 쓴다(종류는 그대로 {@link #SYSTEM_KIND}). 이슈 이력·홈 활동처럼 같은 이력
   * 행을 읽는 곳이 같은 규칙을 쓰게 한 곳에 둔다.
   */
  public static String actorName(Long actorId, String userName, String actorLabel) {
    if (actorId == null && actorLabel != null && !actorLabel.isBlank()) return actorLabel;
    return actorName(actorId, userName);
  }

  /**
   * 이력 행위자의 종류(WP-2185) — 행위자 id 가 없으면 {@link #SYSTEM_KIND}, 있으면 사용자 행의 종류. {@link #actorName} 과 짝.
   */
  public static String actorKind(Long actorId, String userKind) {
    return actorId == null ? SYSTEM_KIND : userKind;
  }
}
