package com.workplace.file.exception;

import java.util.Map;

/**
 * 카테고리별 파일 크기 한도 초과 — HTTP 400 매핑.
 *
 * <p>문구는 웹이 그대로 토스트로 보여 주므로 사용자 말로 쓴다(WP-834) — 범주는 영문 enum(OTHER·IMAGE) 대신 한국어 이름, 한도는 MB, 여러 파일을
 * 함께 올려도 어느 파일인지 알게 파일 이름을 붙인다. 예: 「이 형식의 파일은 최대 25MB까지 업로드할 수 있습니다: backup.zip」.
 */
public class FileSizeLimitExceededException extends RuntimeException {

  private static final long MB = 1024L * 1024;
  private static final long GB = 1024L * MB;

  /** 범주 → 문구에 쓰는 이름. 미분류(OTHER)는 범주 이름이 없어 「이 형식의」로 쓴다. */
  private static final Map<String, String> CATEGORY_LABELS =
      Map.of(
          "IMAGE", "이미지",
          "PDF", "PDF",
          "TEXT", "텍스트",
          "DATA", "데이터",
          "DOCUMENT", "문서",
          "VIDEO", "동영상",
          "OTHER", "이 형식의");

  /**
   * @param category 파일 범주(FileUploadService 의 IMAGE·PDF·TEXT·DATA·DOCUMENT·VIDEO·OTHER)
   * @param maxBytes 그 범주의 상한(바이트)
   * @param fileName 거절한 파일 이름(없으면 null — 이름을 붙이지 않는다)
   */
  public FileSizeLimitExceededException(String category, long maxBytes, String fileName) {
    super(message(category, maxBytes, fileName));
  }

  /** 문구를 바로 받는 생성자 — 범주 없이 파일당 상한으로 거절하는 {@link #perFile} 이 쓴다(WP-2600). */
  private FileSizeLimitExceededException(String message) {
    super(message);
  }

  /**
   * 드라이브 파일당 상한 초과(WP-2600) — 형식과 무관하게 파일당 상한 하나로 거절한다. 공유 범주 표(IMAGE 10MB 등)는 이슈·채널·노트 첨부와 함께 쓰는
   * 값이라 건드리지 않고, 드라이브만 이 예외로 따로 알린다. 예: 「파일당 최대 1GB까지 업로드할 수 있습니다: big.zip」.
   */
  public static FileSizeLimitExceededException perFile(long maxBytes, String fileName) {
    return new FileSizeLimitExceededException(perFileMessage(maxBytes, fileName));
  }

  /**
   * 드라이브 HTML 상한 초과(WP-2600 리뷰 후속) — HTML 은 스크립트 보안 검사가 읽는 크기까지만 받는다. 예: 「HTML 파일은 최대 20MB까지 업로드할 수
   * 있습니다: page.html」.
   */
  public static FileSizeLimitExceededException html(long maxBytes, String fileName) {
    return new FileSizeLimitExceededException(htmlMessage(maxBytes, fileName));
  }

  /** 드라이브 HTML 상한 초과 안내 문구 — 업로드 링크처럼 다른 예외로 거절하는 곳도 같은 문구를 쓴다. */
  public static String htmlMessage(long maxBytes, String fileName) {
    return withFileName("HTML 파일은 최대 " + formatSize(maxBytes) + "까지 업로드할 수 있습니다", fileName);
  }

  /**
   * 메일 첨부를 드라이브에 저장할 때의 상한 초과(WP-2600 리뷰 후속) — 메일 첨부는 메모리에 받아 저장하므로 드라이브 파일당 상한(1GB)보다 작은 상한이 걸린다.
   * 화면의 「파일당 최대 1GB」와 헷갈리지 않게 메일 저장 상한임을 밝힌다. 예: 「메일 첨부는 최대 100MB까지 드라이브에 저장할 수 있습니다: a.zip」.
   */
  public static FileSizeLimitExceededException mailToDrive(long maxBytes, String fileName) {
    return new FileSizeLimitExceededException(
        withFileName("메일 첨부는 최대 " + formatSize(maxBytes) + "까지 드라이브에 저장할 수 있습니다", fileName));
  }

  /** 파일당 상한 초과 안내 문구 — 업로드 링크처럼 다른 예외로 거절하는 곳도 같은 문구를 쓴다(WP-2600). */
  public static String perFileMessage(long maxBytes, String fileName) {
    return withFileName("파일당 최대 " + formatSize(maxBytes) + "까지 업로드할 수 있습니다", fileName);
  }

  /**
   * 크기 초과 안내 문구 — 노트 이미지처럼 다른 예외로 거절하는 곳도 같은 문구를 쓴다.
   *
   * <p>예: 「이미지 파일은 최대 10MB까지 업로드할 수 있습니다: photo.png」.
   */
  public static String message(String category, long maxBytes, String fileName) {
    String label = CATEGORY_LABELS.getOrDefault(category, "이 형식의");
    return withFileName(label + " 파일은 최대 " + formatSize(maxBytes) + "까지 업로드할 수 있습니다", fileName);
  }

  /**
   * 첨부(이슈·채널·이슈 챗) 크기 초과 안내 — 바이트 수 대신 MB 한도와 파일 이름으로 알린다(WP-848).
   *
   * <p>예: 「첨부 파일은 최대 25MB까지 업로드할 수 있습니다: backup.zip」.
   */
  public static String attachmentMessage(long maxBytes, String fileName) {
    return withFileName("첨부 파일은 최대 " + formatSize(maxBytes) + "까지 업로드할 수 있습니다", fileName);
  }

  /**
   * 바이트 → 읽을 수 있는 크기. 1MB 이상은 MB(딱 떨어지면 정수 「25MB」, 아니면 소수 한 자리 「9.5MB」), 그보다 작으면 KB·B — 설정으로 작게 바꾼
   * 한도도 「0MB」로 읽히지 않게.
   */
  private static String formatSize(long bytes) {
    // 딱 떨어지는 GB(동영상 상한 1GB, WP-1519)는 「1024MB」 대신 「1GB」 — 웹 사전 검사 문구와 같게.
    if (bytes >= GB && bytes % GB == 0) {
      return (bytes / GB) + "GB";
    }
    if (bytes >= MB) {
      return (bytes % MB == 0
              ? Long.toString(bytes / MB)
              : String.format("%.1f", bytes / (double) MB))
          + "MB";
    }
    return bytes >= 1024 ? (bytes / 1024) + "KB" : bytes + "B";
  }

  /** 안내 문구 끝에 거절한 파일 이름을 붙인다(없으면 붙이지 않는다) — 여러 파일을 함께 올려도 어느 파일인지 알게. */
  private static String withFileName(String text, String fileName) {
    return fileName == null || fileName.isBlank() ? text : text + ": " + fileName;
  }
}
