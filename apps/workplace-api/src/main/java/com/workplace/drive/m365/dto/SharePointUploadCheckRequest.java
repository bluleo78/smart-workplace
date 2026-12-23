package com.workplace.drive.m365.dto;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;

/**
 * 같은 이름 확인 요청(WP-3310).
 *
 * @param itemId 올릴 폴더(없으면 라이브러리 루트)
 * @param names 올리려는 파일 이름(최대 100개)
 */
public record SharePointUploadCheckRequest(
    @NotNull Long accountId,
    String itemId,
    @NotNull @Size(min = 1, max = 100) List<@NotNull String> names) {}
