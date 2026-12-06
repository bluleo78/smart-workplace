package com.workplace.issue.workflow.dto;

/**
 * 워크플로우의 이전 버전 실행을 한꺼번에 최신 게시 버전으로 옮기는 요청(WP-2490).
 *
 * <p>둘 다 선택이다 — 본문이 없거나 비어도 된다. 일괄은 건마다 지금 revision 으로 옮기므로 expectedRevision 이 없다.
 *
 * @param fromVersionNo 이 번호 버전에서 도는 실행만 대상(없으면 최신이 아닌 모든 버전)
 * @param dryRun true 면 호환 검사만 하고 아무것도 쓰지 않는다(없거나 null 이면 false — Jackson 2 기본값을 따르는 설정이라 primitive
 *     에 null 이 와도 false)
 */
public record MigrateRunsRequest(Integer fromVersionNo, boolean dryRun) {}
