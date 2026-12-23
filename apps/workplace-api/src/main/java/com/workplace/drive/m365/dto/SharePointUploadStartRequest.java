package com.workplace.drive.m365.dto;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;

/**
 * 업로드 세션 시작 요청(WP-3310).
 *
 * @param itemId 올릴 폴더(없으면 라이브러리 루트)
 * @param size 파일 크기 — 빈 파일은 empty-files 로 올린다
 */
public record SharePointUploadStartRequest(
    @NotNull Long accountId,
    String itemId,
    @NotNull String fileName,
    @NotNull @Min(1) Long size,
    @NotNull UploadConflict conflict) {}
