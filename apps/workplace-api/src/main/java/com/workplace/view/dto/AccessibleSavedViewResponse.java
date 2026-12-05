package com.workplace.view.dto;

/**
 * 호출자가 볼 수 있는 저장 뷰 한 건(WP-2319) — 홈 「이슈 목록」 위젯의 뷰 선택용. 프로젝트 뷰와 「모든 이슈」 뷰를 한 목록에 담으므로 「모든 이슈」 뷰는
 * projectId·projectKey·projectName 이 null 이다. mine = 호출자가 owner 인지.
 */
public record AccessibleSavedViewResponse(
    Long id,
    String name,
    String query,
    String visibility,
    boolean mine,
    Long projectId,
    String projectKey,
    String projectName) {}
