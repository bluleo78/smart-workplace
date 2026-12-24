package com.workplace.drive.m365.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;

/** 복사 요청(WP-3357). {@code targetItemId} 가 없으면 대상 라이브러리의 루트로 복사한다. */
public record SharePointCopyRequest(
    @NotNull Long accountId, @NotBlank String targetDriveId, String targetItemId) {}
