package com.workplace.drive.m365.dto;

import jakarta.validation.constraints.NotNull;

/**
 * 새 폴더 요청(WP-3356). {@code itemId} 가 없으면 라이브러리 루트에 만든다. 이름 규칙은 서비스가 본다(빈 이름도 같은 사유 코드로 답하려고
 * {@code @NotBlank} 를 쓰지 않는다).
 */
public record SharePointFolderCreateRequest(
    @NotNull Long accountId, String itemId, @NotNull String name) {}
