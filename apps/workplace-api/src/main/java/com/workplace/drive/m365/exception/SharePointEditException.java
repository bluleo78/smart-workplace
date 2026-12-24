package com.workplace.drive.m365.exception;

import com.workplace.global.exception.CodedException;
import com.workplace.mail.exception.GraphHttpException;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * SharePoint 정리(새 폴더·이름 변경·삭제 WP-3356, 이동·복사 WP-3357) 거절 — 업로드와 문구가 다른 권한·이름 겹침과 잘못된 위치, 복사 결과만 둔다.
 * 이름·잠김·공간·404 는 업로드의 것을 그대로 쓴다.
 */
public class SharePointEditException extends RuntimeException implements CodedException {

  /** 오류가 어떤 요청에서 났는지 — 같은 Graph 오류라도 뜻이 달라진다. */
  public enum Sent {
    /** 삭제·사전 조회 — 이름 겹침·400 을 바꾸지 않는다. */
    OTHER,
    /** 이름을 보내는 요청(새 폴더·이름 변경 PATCH) — 400 은 이름 문제다. */
    NAME,
    /** 위치를 보내는 요청(이동·복사) — 400 은 위치 문제다. */
    PLACE
  }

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

  /** 옮길 곳이 폴더가 아니거나 Microsoft 가 그 위치를 받지 않음. */
  public static SharePointEditException invalidTarget() {
    return new SharePointEditException(
        HttpStatus.BAD_REQUEST, "SHAREPOINT_INVALID_TARGET", "이 위치로는 옮기거나 복사할 수 없습니다");
  }

  /** 접수한 복사가 이유를 옮길 수 없는 까닭으로 실패. */
  public static SharePointEditException copyFailed() {
    return new SharePointEditException(
        HttpStatus.BAD_GATEWAY, "SHAREPOINT_COPY_FAILED", "복사하지 못했습니다");
  }

  /** 복사 결과를 더 확인할 수 없음 — 토큰이나 확인 주소를 더 쓸 수 없다. */
  public static SharePointEditException copyExpired() {
    return new SharePointEditException(
        HttpStatus.NOT_FOUND, "SHAREPOINT_COPY_EXPIRED", "복사 결과를 더 확인할 수 없습니다");
  }

  /** 접수 뒤에 드러난 복사 실패(Graph {@code error.code})를 정리 API 와 같은 코드·문구로 바꾼다. 모르는 코드는 복사 실패다. */
  public static RuntimeException fromCopyFailure(String graphCode) {
    if ("accessDenied".equalsIgnoreCase(graphCode)) {
      return forbidden();
    }
    if ("itemNotFound".equalsIgnoreCase(graphCode)) {
      return new SharePointNotFoundException();
    }
    // HTTP 상태가 없는 실패라 오류 코드만 본다. 이름 겹침은 정리 API 의 문구를 쓴다
    return SharePointUploadException.fromErrorCode(graphCode)
        .<RuntimeException>map(
            e ->
                e.code().equals(SharePointUploadException.nameConflict().code())
                    ? nameConflict()
                    : e)
        .orElseGet(SharePointEditException::copyFailed);
  }

  /**
   * Graph 오류를 정리 API 오류로 바꾼다. 판정(오류 코드 우선)은 업로드와 같고 권한·이름 겹침과 위치 요청의 400 만 바꾼다. 표에 없는 것은 그대로 돌려줘
   * 5xx 로 나간다.
   *
   * @param sent 오류가 난 요청의 종류. {@link Sent#OTHER} 면 이름 겹침·400 은 원래 예외를 돌려주고, {@link Sent#PLACE} 의
   *     400 은 잘못된 위치다
   */
  public static RuntimeException fromGraph(GraphHttpException e, Sent sent) {
    RuntimeException mapped = SharePointUploadException.fromGraph(e, false);
    if (mapped instanceof SharePointUploadException upload) {
      if (upload.code().equals(SharePointUploadException.forbidden().code())) {
        return forbidden();
      }
      if (upload.code().equals(SharePointUploadException.nameConflict().code())) {
        return sent == Sent.OTHER ? e : nameConflict();
      }
      if (upload.code().equals(SharePointUploadException.invalidName().code())) {
        return switch (sent) {
          case NAME -> mapped;
          case PLACE -> invalidTarget();
          case OTHER -> e;
        };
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
