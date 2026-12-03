package com.workplace.issue.exception;

import com.workplace.global.exception.CodedException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * 작업 기록을 찾을 수 없음(WP-2306) — 없거나, 주소의 이슈 기록이 아니다(다른 이슈·프로젝트의 기록 id 로 남의 기록을 건드리지 못하게 같은 404). 공용
 * {@link CodedException} 처리기가 404 + {@code errors.code = WORKLOG_NOT_FOUND} 로 옮긴다.
 */
public class IssueWorklogNotFoundException extends RuntimeException implements CodedException {

  public IssueWorklogNotFoundException() {
    // 문구에 id 를 넣지 않는다 — 응답 message 로 그대로 나가 화면·AI 에 내부 번호가 보인다(WP-619 와 같은 이유).
    super("작업 기록을 찾을 수 없습니다");
  }

  @Override
  public HttpStatus status() {
    return HttpStatus.NOT_FOUND;
  }

  @Override
  public Map<String, String> errors() {
    return Map.of("code", "WORKLOG_NOT_FOUND");
  }
}
