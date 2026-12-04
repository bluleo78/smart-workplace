package com.workplace.devlink.client;

/** GitLab 호출 실패(WP-2340). 메시지는 사용자에게 그대로 보일 수 있는 한국어 한 줄이며, 토큰·URL 쿼리·응답 본문은 담지 않는다. */
public class GitLabApiException extends RuntimeException {

  public GitLabApiException(String message) {
    super(message);
  }

  public GitLabApiException(String message, Throwable cause) {
    super(message, cause);
  }
}
