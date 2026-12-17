package com.workplace.drive.m365.dto;

import java.util.List;

/** M365 계정 한 개의 탐색 결과. status 는 OK / CONSENT_REQUIRED(SharePoint 동의 필요) / ERROR(조회 실패). */
public record AccountLibraries(
    long accountId,
    String email,
    String status,
    List<TeamLibraries> teams,
    List<SiteLibraries> sites) {}
