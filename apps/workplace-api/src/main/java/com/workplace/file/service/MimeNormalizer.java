package com.workplace.file.service;

import com.workplace.file.api.ImageSniffer;
import com.workplace.file.storage.FilePathBuilder;
import java.io.UncheckedIOException;
import java.nio.file.Path;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.SortedSet;
import java.util.TreeSet;
import org.springframework.http.InvalidMediaTypeException;
import org.springframework.http.MediaType;

/**
 * 업로드 경계 mime 정규화(#735). 브라우저가 확장자를 모르는 파일(.hwp/.hwpx 등)은 {@code application/octet-stream} 으로 보내는데,
 * 이 값이 그대로 저장되면 {@link com.workplace.fileai.ExtractableTypes} 가 추출 가능 여부를 판정할 수 없어 SKIPPED 로 굳는다.
 * 브라우저가 이미 구체적인 mime 을 알려준 경우는 그대로 신뢰하고, octet-stream(또는 빈 값)일 때만 파일명 확장자로 보정한다.
 *
 * <p>매핑 표는 계획서 Global Constraints "확장자 → mime 정규화 표"와 verbatim 일치해야 한다. V125 마이그레이션의 백필 CASE 문도 동일
 * 표를 미러하므로 한쪽만 고치면 드리프트가 발생한다.
 */
public final class MimeNormalizer {

  /**
   * Content-Disposition: inline 으로 내려줄 mime — 웹 썸네일·ai-agent 이미지 블록이 쓰는 이미지 4종. 그 외(특히 사용자가 올린
   * HTML·SVG)는 attachment 로 내려 API 출처에서 렌더되지 않게 한다 (WP-1406, 홈 첨부 CONTRACT NOTE 1 과 같은 정책).
   */
  public static final Set<String> INLINE_CONTENT_MIMES =
      Set.of("image/jpeg", "image/png", "image/gif", "image/webp");

  private MimeNormalizer() {}

  private static final Map<String, String> EXTENSION_TO_MIME =
      Map.ofEntries(
          Map.entry("html", "text/html"),
          Map.entry("htm", "text/html"),
          Map.entry("md", "text/markdown"),
          Map.entry("txt", "text/plain"),
          Map.entry("log", "text/plain"),
          Map.entry("csv", "text/csv"),
          Map.entry("json", "application/json"),
          Map.entry("xml", "application/xml"),
          Map.entry("yaml", "application/x-yaml"),
          Map.entry("yml", "application/x-yaml"),
          Map.entry("pdf", "application/pdf"),
          Map.entry(
              "docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
          Map.entry("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
          Map.entry(
              "pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
          Map.entry("doc", "application/msword"),
          Map.entry("xls", "application/vnd.ms-excel"),
          Map.entry("ppt", "application/vnd.ms-powerpoint"),
          Map.entry("hwpx", "application/hwp+zip"),
          Map.entry("hwp", "application/x-hwp"),
          // WP-250: 브라우저가 빈 type·octet-stream 으로 보내기 쉬운 이미지(HEIC 등). 이 매핑 전에 올라온 기존 행은 V174 가
          // 같은 표로 바로잡았다(V125 표는 문서 형식만 — 이미지 항목을 고치면 V174 와 드리프트).
          // 이미지 mime 은 ExtractableTypes.skipReason 이 "image:" 로 분류해 SKIPPED·IMAGE 가 된다.
          Map.entry("heic", "image/heic"),
          Map.entry("heif", "image/heif"),
          Map.entry("tif", "image/tiff"),
          Map.entry("tiff", "image/tiff"),
          Map.entry("bmp", "image/bmp"),
          // WP-1519: 동영상 — Content-Type 없이 올린(curl -T 업로드 링크) 파일이나 OS 가 형식을 모르는 .mkv 등이
          // OTHER(25MB)로 떨어져
          // 동영상 상한(1GB)을 받지 못했다. 범주(VIDEO)는 video/ 접두어로 정해지므로 백필은 없다(기존 행은 octet-stream 그대로).
          // 웹 사전 검사(apps/workplace-web/src/pages/drive/uploadLimit.ts VIDEO_EXTENSIONS)와 같은 목록이다 —
          // 바꾸면 함께 고친다.
          Map.entry("mp4", "video/mp4"),
          Map.entry("m4v", "video/mp4"),
          Map.entry("mov", "video/quicktime"),
          Map.entry("webm", "video/webm"),
          Map.entry("mkv", "video/x-matroska"),
          Map.entry("avi", "video/x-msvideo"),
          Map.entry("wmv", "video/x-ms-wmv"),
          Map.entry("flv", "video/x-flv"),
          Map.entry("mpeg", "video/mpeg"),
          Map.entry("mpg", "video/mpeg"),
          Map.entry("3gp", "video/3gpp"),
          Map.entry("ogv", "video/ogg"),
          Map.entry("mts", "video/mp2t"),
          Map.entry("m2ts", "video/mp2t"));

  /**
   * 텍스트로 만드는 파일(드라이브 텍스트 파일·스테이징 텍스트 업로드)의 확장자 → MIME. 표 밖의 확장자는 text/plain 이다.
   *
   * <p>WP-1323: 예전(WP-369 R4)에는 html 등이 저장 MIME 으로 inline 서빙돼 실행되지 않게 md·txt·csv·json 넷만 두었다. 지금은
   * 미리보기가 샌드박스 iframe(WP-1260)이고 API 는 Authorization 헤더로만 인증하며, 드라이브 원본 응답에 {@code
   * Content-Security-Policy: sandbox} 를 붙여 직접 열어도 이 출처로 스크립트가 돌지 않으므로, AI 가 만든 html·svg 등 텍스트 형식을
   * 확장자대로 저장한다(미리보기에서 웹페이지·그림으로 보이게).
   */
  private static final Map<String, String> TEXT_MIME_BY_EXTENSION =
      Map.ofEntries(
          Map.entry("md", "text/markdown"),
          Map.entry("txt", "text/plain"),
          Map.entry("log", "text/plain"),
          Map.entry("csv", "text/csv"),
          Map.entry("tsv", "text/tab-separated-values"),
          Map.entry("json", "application/json"),
          Map.entry("html", "text/html"),
          Map.entry("htm", "text/html"),
          Map.entry("css", "text/css"),
          Map.entry("js", "text/javascript"),
          Map.entry("xml", "application/xml"),
          Map.entry("svg", "image/svg+xml"),
          Map.entry("yaml", "application/x-yaml"),
          Map.entry("yml", "application/x-yaml"));

  /** 명시 mimeType 으로 받는 값 — 표의 값 전부(중복 제거, 오류 문구에 쓰려고 순서를 고정). */
  private static final SortedSet<String> TEXT_MIMES =
      new TreeSet<>(TEXT_MIME_BY_EXTENSION.values());

  /**
   * 텍스트 내용으로 만드는 파일의 MIME 을 이름 확장자로 정한다(WP-421, drive R4 규칙을 옮겨 공유 — WP-1323 에서 표를 넓힘). 표에 없는
   * 확장자·확장자 없음·null 은 text/plain.
   */
  public static String textMimeOf(String name) {
    return knownTextMimeOf(name).orElse("text/plain");
  }

  /**
   * 스테이징 텍스트 업로드(upload_file 내용 모드)의 MIME — {@link #textMimeOf} 와 같되 html·svg·xml 은
   * text/plain(WP-1323). 스테이징 파일은 이슈·챗·노트 첨부가 되고, 그 첨부 원본 경로(공개 노트 공유 포함)에는 드라이브와 달리 CSP sandbox 가
   * 없어 저장 MIME 그대로 렌더링되면 이 출처로 스크립트가 돌 수 있다.
   */
  public static String inertTextMimeOf(String name) {
    return inertMimeOf(textMimeOf(name));
  }

  /** 문서로 렌더링될 수 있는 html·xml 계열({@link #isActiveDocumentMime})이면 text/plain, 아니면 받은 MIME 그대로. */
  public static String inertMimeOf(String mime) {
    return isActiveDocumentMime(mime) ? "text/plain" : mime;
  }

  /**
   * 브라우저가 문서로 렌더링해 스크립트를 돌릴 수 있는 형식인지 — html·xml 계열(text/xml·application/xml·모든 *+xml, svg·xhtml
   * 포함)과 xsl 스타일시트(text/xsl — WP-2991). CSP sandbox 없이 inline 서빙되는 곳에는 이 MIME 으로 저장하지 않는다.
   */
  public static boolean isActiveDocumentMime(String mime) {
    return mime.equals("text/html")
        || mime.equals("text/xml")
        || mime.equals("application/xml")
        || mime.equals("text/xsl")
        || mime.endsWith("+xml");
  }

  /** 이름 확장자가 텍스트 표에 있으면 그 MIME, 없으면 빈 값 — 갱신 때 지금 MIME 을 둘지 확장자로 바로잡을지 가른다(WP-1323). */
  public static Optional<String> knownTextMimeOf(String name) {
    String ext = FilePathBuilder.extensionOf(name == null ? "" : name).toLowerCase(Locale.ROOT);
    return Optional.ofNullable(TEXT_MIME_BY_EXTENSION.get(ext));
  }

  /** 텍스트 내용으로 만드는 파일에 명시할 수 있는 MIME 인지 — {@link #textMimeOf} 의 확장자 표에 있는 값. null 은 아니다. */
  public static boolean isAllowedTextMime(String mime) {
    return mime != null && TEXT_MIMES.contains(mime);
  }

  /** 명시할 수 있는 MIME 목록(쉼표로 이음) — 400 문구용. */
  public static String textMimesLabel() {
    return String.join(", ", TEXT_MIMES);
  }

  /**
   * mime 기본형 — 파라미터(";" 뒤)를 떼고 앞뒤 공백을 지운 소문자. "application/pdf; charset=binary" →
   * "application/pdf". null 이면 빈 문자열(호출자가 "모름"으로 다룬다). 보기·워커 응답·메일 파트처럼 Content-Type 원문을 비교하는 곳이 같은
   * 규칙을 쓰게 한다.
   */
  public static String baseMime(String mime) {
    if (mime == null) return "";
    int semi = mime.indexOf(';');
    return (semi >= 0 ? mime.substring(0, semi) : mime).trim().toLowerCase(Locale.ROOT);
  }

  /** 형식을 알려 주지 않는 범용 mime — 이때만 파일명 확장자로 HTML 을 고른다. */
  private static final Set<String> GENERIC_MIMES =
      Set.of(
          "application/octet-stream",
          "binary/octet-stream",
          "application/force-download",
          "application/x-download",
          "application/unknown");

  /**
   * HTML 파일인지. mime 기본형이 {@code text/html} 이거나, mime 이 비었거나 범용이면서 파일명이 {@code .html}/{@code .htm}
   * 으로 끝나면 참. 드라이브 HTML 상한(FileUploadService)과 HTML 스크립트 보안 검사(fileai HtmlScriptRules)가 같은 규칙으로
   * HTML 을 가르게 여기 한 곳에 둔다(WP-2600 리뷰 후속 — 「text/html; charset=utf-8」 처럼 파라미터가 붙은 값도 HTML).
   */
  public static boolean isHtml(String mime, String filename) {
    String base = baseMime(mime);
    if ("text/html".equals(base)) return true;
    if (!base.isEmpty() && !GENERIC_MIMES.contains(base)) return false;
    if (filename == null) return false;
    String name = filename.trim().toLowerCase(Locale.ROOT);
    return name.endsWith(".html") || name.endsWith(".htm");
  }

  /**
   * 파일명·브라우저 mime 으로 정규화된 mime 을 결정한다.
   *
   * @param fileName 원본 파일명(확장자 추출용)
   * @param browserMime 브라우저가 보낸 Content-Type. null/blank/octet-stream 이면 확장자로 폴백한다.
   * @return 정규화된 mime. 확장자를 모르면 browserMime(또는 octet-stream)을 그대로 반환한다.
   */
  public static String normalize(String fileName, String browserMime) {
    boolean needsFallback =
        browserMime == null
            || browserMime.isBlank()
            || browserMime.equals("application/octet-stream");
    if (!needsFallback) {
      return browserMime;
    }
    if (fileName != null) {
      String ext = FilePathBuilder.extensionOf(fileName).toLowerCase();
      String mapped = EXTENSION_TO_MIME.get(ext);
      if (mapped != null) {
        return mapped;
      }
    }
    // 빈 문자열("")을 그대로 돌려주면 다운로드 시 MediaType.parseMediaType("") 가 실패하므로 null/blank 는 안전 폴백
    return browserMime != null && !browserMime.isBlank() ? browserMime : "application/octet-stream";
  }

  /**
   * 셸 업로드 링크용 정규화 — {@link #normalize} 결과가 그래도 octet-stream 이면 받아 둔 본문의 앞부분을 {@link ImageSniffer} 로
   * 보고 실제 이미지(png·jpeg·gif·webp)면 그 MIME 을 쓴다(WP-515·WP-523). {@code curl -T} 는 Content-Type 을 보내지
   * 않아 AI 가 올린 스크린샷이 이미지로 보이지 않았다. 확장자가 아니라 바이트로 정하므로 이름만 .png 인 다른 파일은 바뀌지 않고, 공용 확장자 표도 그대로다. 판정용
   * 읽기 실패는 저장을 막지 않는다 — 판정 없이 정규화 결과로 둔다.
   */
  public static String normalizeSniffing(String fileName, String browserMime, Path body) {
    String mime = normalize(fileName, browserMime);
    if (!"application/octet-stream".equals(mime)) return mime;
    try {
      return ImageSniffer.detectFile(body).orElse(mime);
    } catch (UncheckedIOException e) {
      return mime;
    }
  }

  /**
   * 구체 타입(type/subtype)이면 파라미터를 뗀 값, 비었거나 형식이 깨졌거나(헤더 인젝션 포함) 와일드카드면
   * application/octet-stream(WP-574). 스테이징 업로드 저장 MIME 과 메일 첨부 파트의 Content-Type 이 같은 규칙을 쓴다.
   */
  public static String concreteOrOctetStream(String mime) {
    if (mime != null && !mime.isBlank()) {
      try {
        MediaType parsed = MediaType.parseMediaType(mime.trim());
        if (parsed.isConcrete()) {
          return parsed.getType() + "/" + parsed.getSubtype();
        }
      } catch (InvalidMediaTypeException ignored) {
        // 깨진 값 → 기본값
      }
    }
    return MediaType.APPLICATION_OCTET_STREAM_VALUE;
  }
}
