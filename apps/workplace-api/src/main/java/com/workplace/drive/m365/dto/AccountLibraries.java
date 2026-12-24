package com.workplace.drive.m365.dto;

import java.util.List;

/**
 * M365 계정 한 개의 탐색 결과. status 는 OK / CONSENT_REQUIRED(SharePoint 동의 필요) / ERROR(조회 실패).
 *
 * <p>ERROR 에도 읽은 것은 남는다(WP-3409) — 팀 목록·사이트 목록 중 실패한 쪽만 비고, 계정 전체를 못 읽었으면(토큰 발급 실패 등) 모두 빈다.
 *
 * @param oneDrive 내 OneDrive(WP-3354). 없거나 조회에 실패했으면 null
 * @param teams 가입한 Teams 팀별 라이브러리. 팀 목록 조회에 실패했으면 빈 목록
 * @param sites 팔로우한 사이트별 라이브러리. 사이트 목록 조회에 실패했으면 빈 목록
 */
public record AccountLibraries(
    long accountId,
    String email,
    String status,
    Library oneDrive,
    List<TeamLibraries> teams,
    List<SiteLibraries> sites) {}
