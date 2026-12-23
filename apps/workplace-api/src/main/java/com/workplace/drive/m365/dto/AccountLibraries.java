package com.workplace.drive.m365.dto;

import java.util.List;

/**
 * M365 계정 한 개의 탐색 결과. status 는 OK / CONSENT_REQUIRED(SharePoint 동의 필요) / ERROR(조회 실패).
 *
 * @param oneDrive 내 OneDrive(WP-3354). 없거나 조회에 실패했으면 null. 팀·사이트만 실패한 ERROR 에는 남는다
 */
public record AccountLibraries(
    long accountId,
    String email,
    String status,
    Library oneDrive,
    List<TeamLibraries> teams,
    List<SiteLibraries> sites) {}
