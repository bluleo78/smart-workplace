package com.workplace.drive.m365.dto;

import jakarta.validation.constraints.NotNull;

/** 빈 파일 올리기 요청(WP-3310) — 업로드 세션 시작에서 size 를 뺀 것. */
public record SharePointEmptyFileRequest(
    @NotNull Long accountId,
    String itemId,
    @NotNull String fileName,
    @NotNull UploadConflict conflict) {}
