package com.workplace.global.util;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 앱 링크 주소 문법 — 주소가 우리 앱의 어떤 화면(이슈·노트·파일 등)을 가리키는지 읽는다. 채팅 OG 미리보기 제외(LinkPreviewDispatcher)와 메일 발송의
 * 앱 링크 처리(WP-3172)가 같은 규칙을 쓰도록 global 에 둔다. 경로 규칙은 웹 {@code src/lib/appLinks.ts} 와 같아야 한다.
 */
public final class AppLinkUrl {

  /** 앱 링크가 가리키는 대상 종류. */
  public enum Kind {
    ISSUE,
    PAGE,
    FILE,
    FOLDER,
    DRIVE_SPACE,
    MESSAGE,
    EVENT,
    MAIL,
    SHARE,
    BOARD_POST
  }

  /** shareToken 은 SHARE 일 때만, 그 밖은 null. */
  public record Target(Kind kind, String shareToken) {}

  // scheme://[userinfo@]host[:port][path][?query][#fragment] 로 나눈다.
  //   - URI.create 는 추출기가 받는 [ ] 등에서 실패해 직접 나눈다
  //   - userinfo 는 웹(URL.hostname)처럼 건너뛴다(WP-1165)
  private static final Pattern URL_PARTS =
      Pattern.compile(
          "^https?://(?:[^/?#@]*@)?([^/?#:]+)(?::\\d*)?([^?#]*)(?:\\?([^#]*))?.*$",
          Pattern.CASE_INSENSITIVE);
  // id 자릿수 상한(WP-1165) — 웹 lib/appLinks.ts 의 ISSUE_NUMBER·ID 와 같다.
  //   - 이슈 번호: 카드 API 가 int 로 받아 9자리까지
  //   - 노트·파일 id: 웹이 Number 로 바꿔도 값이 그대로인 15자리까지
  // 넘는 주소는 웹도 앱 카드로 그리지 않으니 OG 미리보기를 그대로 만든다.
  private static final Pattern ISSUE_NUMBER = Pattern.compile("[1-9][0-9]{0,8}");
  private static final Pattern ID = Pattern.compile("[1-9][0-9]{0,14}");
  private static final Pattern PROJECT_KEY = Pattern.compile("[A-Za-z][A-Za-z0-9]{1,9}");
  // 쿼리 이름(WP-1536) — 값은 웹 URLSearchParams 처럼 디코딩한 뒤 본다(queryParam).
  //   - file: 드라이브 파일 · preview: 드라이브 미리보기(WP-1235, 웹의 🔗·⇧⌘, 가 복사하는 파일 링크)
  //   - folderId: 드라이브 폴더(WP-1536, 웹 driveFolderPath)
  //   - message·eventId·messageId: 메시지·일정·메일(WP-1236) — 그 쿼리가 있어야 카드다(/chat/channels/5·/calendar 만은
  // 아니다)
  private static final String FILE_PARAM = "file";
  private static final String PREVIEW_PARAM = "preview";
  private static final String FOLDER_PARAM = "folderId";
  private static final String MESSAGE_PARAM = "message";
  private static final String EVENT_PARAM = "eventId";
  private static final String MAIL_PARAM = "messageId";

  private AppLinkUrl() {}

  /**
   * 앱 링크 주소 읽기 — 호스트가 우리 앱이고 경로가 {@code /projects/{KEY}/issues/{n}}·{@code
   * /wiki/spaces/{s}/pages/{id}}·{@code /wiki/open/{id}}·{@code /drive/spaces/{s}?file={id}}·{@code
   * /drive/spaces/{s}?preview={id}}·{@code /drive/spaces/{s}?folderId={id}}(폴더)·{@code
   * /drive/spaces/{s}}(공간 첫 화면 — 쿼리가 없을 때만, WP-1536)·{@code /chat/channels/{c}?message={id}}·{@code
   * /chat/dms/{c}?message={id}}·{@code /calendar?eventId={id}}·{@code
   * /mail/{a}?messageId={id}}·{@code /s/{token}}(드라이브 공유 링크, WP-1474 — 쿼리·조각은 보지 않는다)·{@code
   * /board/posts/{id}}(게시판 글, WP-3168) 중 하나(쿼리는 웹처럼 디코딩하고 처음 나온 값만 본다). 웹 parseAppLink 와 같은 문법이어야
   * 한다 — 두 쪽 테스트가 같은 사례 표(test/resources/app-links/app-card-urls.json)를 읽어 어긋나면 실패한다.
   *
   * @param appHost {@link PublicAppHost#of} 값. null 이거나 앱 링크가 아니면 empty.
   */
  public static Optional<Target> parse(String url, String appHost) {
    // 앱 호스트를 모르면(공개 웹 주소 미설정) 어떤 주소도 우리 앱으로 보지 않는다.
    if (appHost == null) return Optional.empty();
    Matcher m = URL_PARTS.matcher(url);
    if (!m.matches() || !PublicAppHost.normalizeHost(m.group(1)).equals(appHost))
      return Optional.empty();
    String[] p =
        Arrays.stream(m.group(2).split("/")).filter(x -> !x.isEmpty()).toArray(String[]::new);
    if (p.length == 4 && p[0].equals("projects") && p[2].equals("issues")) {
      return when(
          PROJECT_KEY.matcher(p[1]).matches() && ISSUE_NUMBER.matcher(p[3]).matches(), Kind.ISSUE);
    }
    if (p.length == 5 && p[0].equals("wiki") && p[1].equals("spaces") && p[3].equals("pages")) {
      return when(ID.matcher(p[2]).matches() && ID.matcher(p[4]).matches(), Kind.PAGE);
    }
    if (p.length == 3 && p[0].equals("wiki") && p[1].equals("open")) {
      return when(ID.matcher(p[2]).matches(), Kind.PAGE);
    }
    if (p.length == 3 && p[0].equals("drive") && p[1].equals("spaces")) {
      if (!ID.matcher(p[2]).matches()) return Optional.empty();
      return driveSpaceKind(m.group(3)).map(k -> new Target(k, null));
    }
    // 메시지(WP-1236): /chat/channels|dms/{c}?message={id} — thread= 등 다른 쿼리가 함께 있어도 된다.
    if (p.length == 3
        && p[0].equals("chat")
        && (p[1].equals("channels") || p[1].equals("dms"))
        && ID.matcher(p[2]).matches()) {
      return when(idParam(MESSAGE_PARAM, m.group(3)), Kind.MESSAGE);
    }
    // 일정(WP-1236): /calendar?eventId={id}
    if (p.length == 1 && p[0].equals("calendar")) {
      return when(idParam(EVENT_PARAM, m.group(3)), Kind.EVENT);
    }
    // 메일(WP-1236): /mail/{accountId}?messageId={id}
    if (p.length == 2 && p[0].equals("mail") && ID.matcher(p[1]).matches()) {
      return when(idParam(MAIL_PARAM, m.group(3)), Kind.MAIL);
    }
    // 게시판 글(WP-3168): /board/posts/{id} — /edit 등 하위 경로와 /board/posts/new 는 카드가 아니다.
    if (p.length == 3 && p[0].equals("board") && p[1].equals("posts")) {
      return when(ID.matcher(p[2]).matches(), Kind.BOARD_POST);
    }
    // 드라이브 공유 링크(WP-1474): /s/{token} — 보는 사람 권한 카드를 웹이 그린다. 하위 경로·다른 접두어는 카드가 아니다.
    if (p.length == 2
        && p[0].equals("s")
        && CapabilityTokens.SHARE_LINK_TOKEN.matcher(p[1]).matches()) {
      return Optional.of(new Target(Kind.SHARE, p[1]));
    }
    return Optional.empty();
  }

  /** 문법이 맞으면 토큰 없는 대상, 아니면 empty. */
  private static Optional<Target> when(boolean matched, Kind kind) {
    return matched ? Optional.of(new Target(kind, null)) : Optional.empty();
  }

  /**
   * 드라이브 공간 주소(/drive/spaces/{s})의 쿼리가 가리키는 종류(카드가 아니면 empty) — 웹 parseAppLink 와 같은 순서로 본다. 빈
   * 값(「?file」·「?file=」)은 없는 것과 같다(웹 URLSearchParams 가 둘 다 '' 로 읽는다).
   *
   * <ol>
   *   <li>file 이 카드 id 면 파일 카드, 아니면 preview 가 카드 id 면 파일 카드(WP-1235)
   *   <li>file·preview 중 하나라도 id 가 아닌 값이 있으면 카드가 아니다 — 깨진 파일 링크를 폴더·공간 카드로 바꿔 보이지 않게
   *   <li>folderId 가 있으면 카드 id 일 때만 폴더 카드(WP-1536)
   *   <li>쿼리가 아예 없을 때만 공간 첫 화면 카드(WP-1536) — 다른 쿼리가 붙은 주소는 무엇을 가리키는지 몰라 원래 링크로 둔다
   * </ol>
   */
  private static Optional<Kind> driveSpaceKind(String query) {
    String file = queryParam(query, FILE_PARAM);
    String preview = queryParam(query, PREVIEW_PARAM);
    if (isId(file) || isId(preview)) return Optional.of(Kind.FILE);
    if (!isEmpty(file) || !isEmpty(preview)) return Optional.empty();
    String folder = queryParam(query, FOLDER_PARAM);
    if (!isEmpty(folder)) return isId(folder) ? Optional.of(Kind.FOLDER) : Optional.empty();
    return isEmpty(query) ? Optional.of(Kind.DRIVE_SPACE) : Optional.empty();
  }

  /** 값이 있고 카드 id(ID 문법)인지. */
  private static boolean isId(String v) {
    return v != null && ID.matcher(v).matches();
  }

  /** 쿼리 값이 없거나 빈 값인지 — 둘은 같게 본다. */
  private static boolean isEmpty(String v) {
    return v == null || v.isEmpty();
  }

  /** 쿼리에서 처음 나온 그 이름의 값이 카드 id(ID 문법)인지. 쿼리가 없으면 false. */
  private static boolean idParam(String name, String query) {
    return isId(queryParam(query, name));
  }

  /**
   * 쿼리에서 처음 나온 그 이름의 값(디코딩한 것) — 쿼리나 그 이름이 없으면 null, 「?name」처럼 = 이 없으면 빈 값. 웹은 URLSearchParams 로
   * 이름·값을 디코딩해 읽으므로(「?fol%64erId=%33」도 folderId=3) 같은 규칙으로 디코딩해야 웹이 카드로 그리는 주소의 OG 를 따로 가져오지 않는다.
   */
  private static String queryParam(String query, String name) {
    if (query == null || query.isEmpty()) return null;
    for (String pair : query.split("&", -1)) {
      if (pair.isEmpty()) continue;
      int eq = pair.indexOf('=');
      String key = formDecode(eq < 0 ? pair : pair.substring(0, eq));
      if (key.equals(name)) return eq < 0 ? "" : formDecode(pair.substring(eq + 1));
    }
    return null;
  }

  /**
   * application/x-www-form-urlencoded 디코딩 — WHATWG URL 표준(URLSearchParams)과 같다: + 는 공백, %XX(16진 두
   * 자리)는 바이트, 그 밖의 % 는 글자 그대로, 바이트는 UTF-8(깨진 바이트는 대체 문자). java.net.URLDecoder 는 잘못된 %(예: %zz)에서 예외를
   * 던져 웹과 갈리므로 직접 푼다.
   */
  private static String formDecode(String s) {
    if (s.indexOf('%') < 0 && s.indexOf('+') < 0) return s;
    ByteArrayOutputStream out = new ByteArrayOutputStream(s.length());
    byte[] raw = s.getBytes(StandardCharsets.UTF_8);
    for (int i = 0; i < raw.length; i++) {
      byte c = raw[i];
      if (c == '+') {
        out.write(' ');
      } else if (c == '%'
          && i + 2 < raw.length
          && Character.digit(raw[i + 1], 16) >= 0
          && Character.digit(raw[i + 2], 16) >= 0) {
        out.write(Character.digit(raw[i + 1], 16) * 16 + Character.digit(raw[i + 2], 16));
        i += 2;
      } else {
        out.write(c);
      }
    }
    return out.toString(StandardCharsets.UTF_8);
  }
}
