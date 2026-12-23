package com.workplace.drive.m365.dto;

import com.fasterxml.jackson.annotation.JsonInclude;

/**
 * 조각 업로드 결과(WP-3310).
 *
 * @param item 이 조각으로 업로드가 끝났을 때만 — 화면은 완료를 부르지 않는다
 */
public record SharePointUploadChunkResponse(
    long receivedBytes, @JsonInclude(JsonInclude.Include.NON_NULL) SharePointItem item) {}
