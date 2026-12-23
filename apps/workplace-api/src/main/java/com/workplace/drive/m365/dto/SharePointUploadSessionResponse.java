package com.workplace.drive.m365.dto;

/**
 * 업로드 세션 상태(WP-3310).
 *
 * @param token 이후 호출의 {@code X-Upload-Token} 헤더 값(암호화 — 업로드 주소는 밖으로 나가지 않는다)
 */
public record SharePointUploadSessionResponse(
    String token, long chunkSize, long receivedBytes, long size) {}
