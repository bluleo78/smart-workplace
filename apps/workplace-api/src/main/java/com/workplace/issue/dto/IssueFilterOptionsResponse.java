package com.workplace.issue.dto;

import java.util.List;

/**
 * 「모든 이슈」 이름 필터 선택지(WP-2317) — 내가 볼 수 있는 여러 프로젝트의 라벨·상태·유형·멤버를 이름(멤버는 userId) 기준으로 합친 합집합. 웹이
 * 프로젝트마다 불러 합치지 않게 서버가 한 번에 내 준다. 각 목록은 이름 오름차순이다.
 *
 * @param labels 대소문자 무시 같은 이름은 하나(프로젝트 id 가 가장 작은 쪽의 색)
 * @param statuses 같은 이름(statusNameKey)은 하나 — 범주는 가장 많이 쓰인 것
 * @param types 대소문자 무시 같은 이름은 하나(프로젝트 id 가 가장 작은 쪽의 아이콘·색)
 * @param members userId 로 중복 제거한 직접·부서 멤버 전원
 */
public record IssueFilterOptionsResponse(
    List<LabelOption> labels,
    List<StatusOption> statuses,
    List<TypeOption> types,
    List<MemberOption> members) {

  /** 라벨 선택지. */
  public record LabelOption(String name, String colorToken) {}

  /** 상태 선택지 — category 는 TODO·IN_PROGRESS·DONE·CANCELED. */
  public record StatusOption(String name, String category) {}

  /** 유형 선택지. */
  public record TypeOption(String name, String icon, String colorToken, boolean system) {}

  /** 멤버 선택지 — active 는 이 워크스페이스에서의 활성 여부. */
  public record MemberOption(
      Long userId, String username, String name, String kind, boolean active) {}
}
