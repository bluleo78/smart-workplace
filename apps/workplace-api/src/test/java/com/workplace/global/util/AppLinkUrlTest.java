package com.workplace.global.util;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.util.AppLinkUrl.Kind;
import com.workplace.global.util.AppLinkUrl.Target;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * 앱 링크 주소 문법(WP-3172) — 종류마다 주소 하나씩 기대 종류를 확인한다. 카드 여부의 경계 사례는 웹과 공용인 사례표
 * (LinkPreviewDispatcherTest)가 본다.
 */
class AppLinkUrlTest {

  private static final String HOST = "localhost";

  @ParameterizedTest
  @CsvSource({
    "http://localhost:6173/projects/WP/issues/12, ISSUE",
    "http://localhost/wiki/spaces/3/pages/4, PAGE",
    "http://localhost/wiki/open/4, PAGE",
    "http://localhost/drive/spaces/5?file=7, FILE",
    "http://localhost/drive/spaces/5?preview=7, FILE",
    "http://localhost/drive/spaces/5?folderId=9, FOLDER",
    "http://localhost/drive/spaces/5?folderId=9&preview=7, FILE",
    "http://localhost/drive/spaces/5, DRIVE_SPACE",
    "http://localhost/chat/channels/2?message=8, MESSAGE",
    "http://localhost/chat/dms/2?message=8, MESSAGE",
    "http://localhost/calendar?eventId=6, EVENT",
    "http://localhost/mail/1?messageId=11, MAIL",
    "http://localhost/board/posts/12, BOARD_POST",
    "http://localhost/board/posts/12/?from=chat#c, BOARD_POST",
  })
  void 종류마다_주소를_읽는다(String url, Kind kind) {
    assertThat(AppLinkUrl.parse(url, HOST)).contains(new Target(kind, null));
  }

  @ParameterizedTest
  @ValueSource(strings = {"http://localhost/s/sl_abc", "http://LOCALHOST:6173/s/sl_abc?x=1#y"})
  void 공유_링크는_토큰을_함께_준다(String url) {
    assertThat(AppLinkUrl.parse(url, HOST)).contains(new Target(Kind.SHARE, "sl_abc"));
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "http://example.com/projects/WP/issues/12",
        "http://localhost/wiki/share/abc",
        "ftp://localhost/wiki/open/4",
        "http://localhost/board/posts/12/edit",
        "http://localhost/board/posts/new",
      })
  void 다른_호스트거나_앱_링크가_아니면_빈_값(String url) {
    assertThat(AppLinkUrl.parse(url, HOST)).isEmpty();
  }

  @ParameterizedTest
  @ValueSource(strings = {"http://localhost/projects/WP/issues/12", "http://localhost/s/sl_abc"})
  void 앱_호스트를_모르면_빈_값(String url) {
    assertThat(AppLinkUrl.parse(url, null)).isEmpty();
  }
}
