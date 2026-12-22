package com.workplace.project.dto;

/**
 * 멤버 부서를 보기 전용으로 바꿀 때의 영향(WP-3225) — 확인창이 「N명이 보기 전용이 됩니다」를 알리는 데 쓴다.
 *
 * @param affected 새로 보기 전용이 되는 사람 수 — 부서 구성원 중 직접 멤버 행이 없고 다른 MEMBER 부서로도 걸리지 않는 사람
 * @param unchanged 역할이 그대로인 사람 수(직접 멤버 행이 있거나 다른 MEMBER 부서로 걸린 사람)
 * @param openAssignedIssues affected 가 담당 중인 이 프로젝트의 열린(TODO·IN_PROGRESS) 이슈 수 — 최대 50
 * @param more 열린 담당 이슈가 50개를 넘어 openAssignedIssues 가 잘렸는가
 */
public record MemberGroupViewerImpactResponse(
    int affected, int unchanged, int openAssignedIssues, boolean more) {}
