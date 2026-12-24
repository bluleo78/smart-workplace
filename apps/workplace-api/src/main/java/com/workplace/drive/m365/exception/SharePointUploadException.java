package com.workplace.drive.m365.exception;

import com.workplace.global.exception.CodedException;
import com.workplace.mail.exception.GraphHttpException;
import java.util.Map;
import java.util.Optional;
import org.springframework.http.HttpStatus;

/** SharePoint 업로드 거절(WP-3310) — 상태·문구·사유 코드(errors.code)를 정적 팩터리가 정한다. 웹은 코드로 다시 시도 여부를 고른다. */
public class SharePointUploadException extends RuntimeException implements CodedException {

  private final HttpStatus status;
  private final String code;

  private SharePointUploadException(HttpStatus status, String code, String message) {
    super(message);
    this.status = status;
    this.code = code;
  }

  /** 그 폴더에 쓸 권한이 없음. */
  public static SharePointUploadException forbidden() {
    return new SharePointUploadException(
        HttpStatus.FORBIDDEN, "SHAREPOINT_UPLOAD_FORBIDDEN", "이 폴더에 올릴 권한이 없습니다");
  }

  /** 같은 이름의 파일이 있음. */
  public static SharePointUploadException nameConflict() {
    return new SharePointUploadException(
        HttpStatus.CONFLICT, "SHAREPOINT_NAME_CONFLICT", "같은 이름의 파일이 있습니다");
  }

  /** Microsoft 365(SharePoint·OneDrive) 이름 규칙에 어긋남. */
  public static SharePointUploadException invalidName() {
    return new SharePointUploadException(
        HttpStatus.BAD_REQUEST, "SHAREPOINT_INVALID_NAME", "Microsoft 365 에서 쓸 수 없는 이름입니다");
  }

  /** 덮어쓸 파일을 다른 사람이 편집 중. */
  public static SharePointUploadException fileLocked() {
    return new SharePointUploadException(
        HttpStatus.LOCKED, "SHAREPOINT_FILE_LOCKED", "다른 사람이 편집 중인 파일입니다");
  }

  /** 저장 공간 부족. */
  public static SharePointUploadException quotaExceeded() {
    return new SharePointUploadException(
        HttpStatus.INSUFFICIENT_STORAGE, "SHAREPOINT_QUOTA_EXCEEDED", "Microsoft 365 저장 공간이 부족합니다");
  }

  /** 업로드 토큰·세션을 더 쓸 수 없음 — 처음부터 다시 올린다. */
  public static SharePointUploadException expired() {
    return new SharePointUploadException(
        HttpStatus.NOT_FOUND, "SHAREPOINT_UPLOAD_EXPIRED", "업로드 시간이 지났습니다 — 다시 시도하면 처음부터 올립니다");
  }

  /**
   * HTTP 상태 없이 Graph 오류 코드({@code error.code})만으로 가를 수 있는 거절 — 이름 겹침·잠김·공간 부족. 그 밖(null 포함)은 빈 값이다.
   * 접수 뒤에 드러나는 복사 실패도 이 판정을 함께 쓴다.
   */
  static Optional<SharePointUploadException> fromErrorCode(String errorCode) {
    String graphCode = errorCode == null ? "" : errorCode;
    if (graphCode.equalsIgnoreCase("nameAlreadyExists")) {
      return Optional.of(nameConflict());
    }
    if (graphCode.equalsIgnoreCase("resourceLocked")) {
      return Optional.of(fileLocked());
    }
    if (graphCode.equalsIgnoreCase("quotaLimitReached")
        || graphCode.equalsIgnoreCase("insufficientStorage")) {
      return Optional.of(quotaExceeded());
    }
    return Optional.empty();
  }

  /**
   * Graph 오류를 업로드 API 오류로 바꾼다. 오류 코드 판정이 상태보다 먼저다. 표에 없는 것은 그대로 돌려줘 5xx 로 나가고 화면이 다시 보낸다.
   *
   * @param session true 면 열린 업로드 세션 호출(조각·상태·완료·취소), false 면 시작·빈 파일. 세션 호출은 사전 인증 주소만 쓰므로 401 은
   *     권한이 아니라 주소가 낡은 것(만료)이다
   */
  public static RuntimeException fromGraph(GraphHttpException e, boolean session) {
    Optional<SharePointUploadException> byCode = fromErrorCode(e.errorCode());
    if (byCode.isPresent()) {
      return byCode.get();
    }
    return switch (e.status()) {
      case 401 -> session ? expired() : forbidden();
      case 403 -> forbidden();
      case 409 -> nameConflict();
      case 423 -> fileLocked();
      case 507 -> quotaExceeded();
      // 세션의 400 은 그 세션이 망가진 것이라 다시 보내도 같다 — 만료로 알려 화면이 새 세션으로 시작하게 한다. 시작의 400 은 이름 문제다
      case 400 -> session ? expired() : invalidName();
      // 시작의 404 는 올릴 폴더가 없는 것, 세션의 404·410 은 세션이 사라진 것
      case 404 -> session ? expired() : new SharePointNotFoundException();
      case 410 -> session ? expired() : e;
      default -> e;
    };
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
