package com.workplace.drive.m365.exception;

import com.workplace.global.exception.CodedException;
import com.workplace.mail.exception.GraphHttpException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * SharePoint 정리(새 폴더·이름 변경·삭제, WP-3356) 거절 — 업로드와 문구가 다른 권한·이름 겹침만 둔다. 이름·잠김·공간·404 는 업로드의 것을 그대로
 * 쓴다.
 */
public class SharePointEditException extends RuntimeException implements CodedException {

  private final HttpStatus status;
  private final String code;

  private SharePointEditException(HttpStatus status, String code, String message) {
    super(message);
    this.status = status;
    this.code = code;
  }

  /** 그 폴더를 바꿀 권한이 없음(라이브러리 루트 포함). */
  public static SharePointEditException forbidden() {
    return new SharePointEditException(
        HttpStatus.FORBIDDEN, "SHAREPOINT_EDIT_FORBIDDEN", "이 폴더를 바꿀 권한이 없습니다");
  }

  /** 같은 이름의 파일이나 폴더가 있음. */
  public static SharePointEditException nameConflict() {
    return new SharePointEditException(
        HttpStatus.CONFLICT, "SHAREPOINT_NAME_CONFLICT", "같은 이름의 파일이나 폴더가 있습니다");
  }

  /**
   * Graph 오류를 정리 API 오류로 바꾼다. 판정(오류 코드 우선)은 업로드와 같고 권한·이름 겹침만 바꾼다. 표에 없는 것은 그대로 돌려줘 5xx 로 나간다.
   *
   * @param naming true 면 이름을 보내는 호출(새 폴더·이름 변경 PATCH). 아니면(삭제·이름 변경의 사전 조회) 이름 겹침·400 은 이름 문제가 아니라
   *     원래 예외를 돌려준다
   */
  public static RuntimeException fromGraph(GraphHttpException e, boolean naming) {
    RuntimeException mapped = SharePointUploadException.fromGraph(e, false);
    if (mapped instanceof SharePointUploadException upload) {
      if (upload.code().equals(SharePointUploadException.forbidden().code())) {
        return forbidden();
      }
      if (upload.code().equals(SharePointUploadException.nameConflict().code())) {
        return naming ? nameConflict() : e;
      }
      if (!naming && upload.code().equals(SharePointUploadException.invalidName().code())) {
        return e;
      }
    }
    return mapped;
  }

  /** 응답 {@code errors.code}. */
  public String code() {
    return code;
  }

  @Override
  public HttpStatus status() {
    return status;
  }

  @Override
  public Map<String, String> errors() {
    return Map.of("code", code);
  }
}
