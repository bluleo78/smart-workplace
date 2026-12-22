package com.workplace.project.dto;

import java.time.Instant;

/**
 * 프로젝트 멤버 응답 DTO. username/name/kind/active 는 user 테이블 JOIN 결과.
 *
 * <p>멤버 목록(GET /projects/{key}/members)은 <b>실효 멤버</b>다(WP-1057) — 직접 멤버 행과, 멤버로 둔 조직도 부서·하위 부서의 활성
 * 사람 구성원. 담당자·멘션·필터 후보가 모두 이 목록을 쓰므로 부서로 들어온 사람도 직접 멤버처럼 고를 수 있다. 멤버 관리 화면은 {@code direct} 로 직접 멤버
 * 행만 골라 보이고, 부서는 부서 행(member-groups)으로 따로 보인다.
 *
 * @param role 실효 역할 — 직접 행 역할(OWNER·MEMBER·VIEWER), 부서로만 들어왔으면 걸린 부서 행 역할 중 높은 것(MEMBER 부서가 하나라도
 *     있으면 MEMBER, 모두 보기 전용이면 VIEWER — WP-3225)
 * @param createdAt 직접 행이면 추가 시각, 부서로만 들어왔으면 그 부서 행이 추가된 시각(가장 이른 것)
 * @param direct 직접 멤버 행이 있는가 — false 면 조직도 부서로만 들어온 사람(직접 제거·역할 변경 대상이 아니다)
 * @param assignable 이 프로젝트의 이슈 담당으로 새로 고를 수 있는가(WP-2639) — 개인 프로젝트에서 개인 비서·공용 비서가 아닌 AI 만 false(멤버
 *     목록 조회가 채운다, 그 밖에는 늘 true). 이미 담당인 사람은 화면이 칩으로 그대로 보이고 뺄 수 있다.
 * @param agentGroup AI 가 속한 에이전트 그룹(WP-2917) — 멤버 목록 조회만 채운다. 사람·그룹 없는 AI·멤버 추가/역할 변경 응답은 null.
 */
public record MemberResponse(
    Long userId,
    String username,
    String name,
    String kind,
    String role,
    Instant createdAt,
    boolean active,
    boolean direct,
    boolean assignable,
    MemberAgentGroup agentGroup) {

  /** 담당 가능 표시만 바꾼 사본 — 멤버 목록 조회가 개인 프로젝트의 허용 밖 AI 에 false 를 단다. */
  public MemberResponse withAssignable(boolean assignable) {
    return new MemberResponse(
        userId, username, name, kind, role, createdAt, active, direct, assignable, agentGroup);
  }

  /** 에이전트 그룹만 채운 사본 — 멤버 목록 조회가 AI 행에 설정의 그룹을 단다. */
  public MemberResponse withAgentGroup(MemberAgentGroup agentGroup) {
    return new MemberResponse(
        userId, username, name, kind, role, createdAt, active, direct, assignable, agentGroup);
  }
}
