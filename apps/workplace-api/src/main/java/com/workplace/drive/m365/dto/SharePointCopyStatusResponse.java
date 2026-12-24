package com.workplace.drive.m365.dto;

import com.fasterxml.jackson.annotation.JsonInclude;

/**
 * 복사 상태(WP-3357).
 *
 * @param status {@code IN_PROGRESS}·{@code COMPLETED}·{@code FAILED}
 * @param code 실패 사유 코드(FAILED 만)
 * @param message 실패 문구(FAILED 만)
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record SharePointCopyStatusResponse(String status, String code, String message) {

  /** 사유가 없는 상태. */
  public static SharePointCopyStatusResponse of(String status) {
    return new SharePointCopyStatusResponse(status, null, null);
  }
}
