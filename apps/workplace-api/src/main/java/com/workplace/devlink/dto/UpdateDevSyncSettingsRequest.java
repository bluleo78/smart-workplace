package com.workplace.devlink.dto;

/**
 * 프로젝트 개발 연동 설정 부분 수정(WP-2343) — null 은 바꾸지 않는다. 둘 다 null 이면 변경 없이 현재 값을 돌려준다.
 *
 * @param autoLink 이슈 자동 연결 켬 여부
 * @param autoStatus MR 상태로 이슈 상태 자동 변경 켬 여부
 */
public record UpdateDevSyncSettingsRequest(Boolean autoLink, Boolean autoStatus) {}
