package com.workplace.mail.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.workplace.drive.exception.DriveShareLinkNotFoundException;
import com.workplace.drive.service.DriveShareLinkService;
import com.workplace.drive.service.DriveSharePreview;
import com.workplace.drive.service.DriveShareTarget;
import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.exception.MailValidationException;
import com.workplace.mail.service.MailAppLinkRenderer.Rendered;
import java.time.Duration;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;

/** 메일 본문 앱 링크 렌더러(WP-3172) — 어떤 링크를 바꾸는지, 어떤 모양이 되는지, 제목이 남지 않는지. */
class MailAppLinkRendererTest {

  private static final String ISSUE = "http://localhost:6173/projects/WP/issues/12";
  private static final String PAGE = "http://localhost/wiki/open/4";
  private static final String SHARE = "http://localhost/s/sl_abc";
  private static final String SECRET = "극비 인수 계획";

  private final DriveShareLinkService shareLinks = mock(DriveShareLinkService.class);
  private final PlatformTransactionManager txManager = mock(PlatformTransactionManager.class);
  private final MailAppLinkRenderer renderer =
      new MailAppLinkRenderer(shareLinks, txManager, "http://localhost:6173");

  @AfterEach
  void 컨텍스트_정리() {
    TenantContext.clear();
  }

  private static String a(String href, String text) {
    return "<a href=\"" + href + "\">" + text + "</a>";
  }

  private static String chip(String href, String text) {
    return "<a href=\"" + href + "\" data-app-link=\"1\" title=\"" + text + "\">" + text + "</a>";
  }

  private Document render(String html) {
    return Jsoup.parseBodyFragment(renderer.render(html, null).bodyHtml());
  }

  @Test
  void render_tooSlow_rejected() {
    // 읽는 시간이 길이의 제곱으로 늘어나는 5MB 입력(WP-3585).
    String slow = "<table><b>".repeat(500_000);

    assertTimeoutPreemptively(
        Duration.ofSeconds(15),
        () ->
            assertThatThrownBy(() -> renderer.render(slow, "본문"))
                .isInstanceOf(MailValidationException.class)
                .hasMessage("본문의 서식이 너무 복잡해 보낼 수 없습니다. 서식을 줄여 다시 시도해 주세요"));
  }

  /** WP-3585 — 읽기는 금방 끝나도 링크를 돌며 형제·조상을 훑는 일이 제곱으로 늘어나는 본문. 정해진 시간 안에 끝나거나 거절한다. */
  @ParameterizedTest
  @ValueSource(strings = {"br", "nested", "br-href", "nested-href"})
  void render_manyChips_finishesInTime(String shape) {
    String open = "<a data-app-link=1" + (shape.endsWith("-href") ? " href='" + ISSUE + "'>" : ">");
    String html =
        shape.startsWith("br")
            ? "<div>" + "<br>".repeat(80_000) + (open + "x</a>").repeat(80_000)
            : (open + "<b>").repeat(160_000);

    assertTimeoutPreemptively(
        Duration.ofSeconds(15),
        () -> {
          try {
            assertThat(renderer.render(html, "본문").bodyHtml()).doesNotContain("data-app-link");
          } catch (MailValidationException e) {
            assertThat(e).hasMessage("본문의 서식이 너무 복잡해 보낼 수 없습니다. 서식을 줄여 다시 시도해 주세요");
          }
        });
  }

  @ParameterizedTest
  @CsvSource({
    "http://localhost/projects/WP/issues/12, 이슈",
    "http://localhost/wiki/open/4, 노트",
    "http://localhost/drive/spaces/5?file=7, 파일",
    "http://localhost/drive/spaces/5?folderId=9, 폴더",
    "http://localhost/drive/spaces/5, 드라이브",
    "http://localhost/chat/channels/2?message=8, 메시지",
    "http://localhost/calendar?eventId=6, 일정",
    "http://localhost/mail/1?messageId=11, 메일",
    "http://localhost/board/posts/12, 글",
  })
  void 종류마다_표지와_열기_글자를_붙인_표로_바꾼다(String url, String label) {
    Document d = render("<p>" + a(url, url) + "</p>");

    assertThat(d.select("table[role=presentation] td > span").first().text()).isEqualTo(label);
    assertThat(d.select("table a").text()).isEqualTo("Gen:iA Works " + label + " 열기 ›");
    assertThat(d.select("table a").attr("href")).isEqualTo(url);
    assertThat(d.select("p")).isEmpty();
  }

  @Test
  void 게시판_글_칩의_제목은_메일에_남지_않는다() {
    String url = "http://localhost/board/posts/12";
    MailAppLinkRenderer.Rendered r = renderer.render("<p>" + chip(url, SECRET) + "</p>", SECRET);

    assertThat(r.bodyHtml()).doesNotContain(SECRET).contains("Gen:iA Works 글 열기");
    assertThat(r.bodyText()).doesNotContain(SECRET).contains("Gen:iA Works 글 열기");
  }

  @Test
  void 스킴을_생략한_주소_글자도_바꾸고_글자를_따로_적은_링크는_둔다() {
    assertThat(render(a(PAGE, "localhost/wiki/open/4")).select("table")).hasSize(1);
    assertThat(render(a(PAGE, "  " + PAGE + "&nbsp;")).select("table")).hasSize(1);

    String html =
        "<p>"
            + a(PAGE, "회의록 보기")
            + " "
            + a("http://example.com/x", "http://example.com/x")
            + "</p>";
    assertThat(renderer.render(html, "본문").bodyHtml()).isSameAs(html);
  }

  @Test
  void 인용문의_표식_없는_링크는_두고_표식_칩은_바꾼다() {
    for (String open :
        new String[] {"<blockquote>", "<div class=\"gmail_quote\">", "<div class=\"wp_quote\">"}) {
      String close = open.startsWith("<div") ? "</div>" : "</blockquote>";
      String plain = open + "<p>" + a(PAGE, PAGE) + "</p>" + close;
      assertThat(renderer.render(plain, null).bodyHtml()).isSameAs(plain);

      String out =
          renderer
              .render(
                  open + "<p>" + chip(ISSUE, SECRET) + "</p><p>" + a(PAGE, PAGE) + "</p>" + close,
                  null)
              .bodyHtml();
      assertThat(out).doesNotContain(SECRET).contains("Gen:iA Works 이슈 열기").contains(a(PAGE, PAGE));
    }
  }

  @Test
  void 표식이_있는데_앱_링크가_아니면_글자를_주소로_바꾸고_표식과_title_을_없앤다() {
    Rendered r = renderer.render("<p>" + chip("http://example.com/x", SECRET) + "</p>", SECRET);

    assertThat(r.bodyHtml())
        .isEqualTo("<p>" + a("http://example.com/x", "http://example.com/x") + "</p>");
    assertThat(r.bodyText()).isEqualTo("http://example.com/x");
  }

  @Test
  void 앱_주소를_모르면_칩은_주소로_바꾸고_표식_없는_링크는_둔다() {
    var noHost = new MailAppLinkRenderer(shareLinks, txManager, "");

    String labelled = chip(ISSUE, SECRET).replace("title=", "aria-label=\"" + SECRET + "\" title=");

    Rendered r = noHost.render("<p>" + labelled + "</p><p>" + a(PAGE, PAGE) + "</p>", SECRET);

    assertThat(r.bodyHtml())
        .isEqualTo("<p>" + a(ISSUE, ISSUE) + "</p><p>" + a(PAGE, PAGE) + "</p>");
    assertThat(r.bodyText()).isEqualTo(ISSUE + "\n" + PAGE);
  }

  @Test
  void 링크만_있는_문단은_감싼_태그까지_표_한_줄로_바꾼다() {
    Document d =
        render(
            "<div><p> <strong><em>" + chip(ISSUE, SECRET) + "</em></strong>&nbsp;<br></p></div>");

    assertThat(d.select("div > table")).hasSize(1);
    assertThat(d.select("p, strong, em")).isEmpty();
  }

  @Test
  void 목록_항목은_내용을_표로_바꾼다() {
    Document d =
        render("<ul><li>" + a(PAGE, PAGE) + "</li><li><p>" + a(ISSUE, ISSUE) + "</p></li></ul>");

    assertThat(d.select("ul > li > table")).hasSize(2);
  }

  @Test
  void 문장_중간_링크는_인라인으로_바꾼다() {
    Document d = render("<p>먼저 " + a(PAGE, PAGE) + " 그리고 " + a(ISSUE, ISSUE) + " 확인</p>");

    assertThat(d.select("table")).isEmpty();
    assertThat(d.select("p > a").eachText())
        .containsExactly("Gen:iA Works 노트 열기 ›", "Gen:iA Works 이슈 열기 ›");
    assertThat(d.select("p > a").first().attr("style")).contains("border:1px solid #e2e8f0");
  }

  @Test
  void 이미지가_함께_있는_문단은_표로_바꾸지_않고_cid_이미지를_보존한다() {
    Document d = render("<p><img src=\"cid:a@b\">" + a(PAGE, PAGE) + "</p>");

    assertThat(d.select("table")).isEmpty();
    assertThat(d.select("img").attr("src")).isEqualTo("cid:a@b");
  }

  @Test
  void 바꿀_것이_없으면_입력을_그대로_주고_null_은_null() {
    String html = "<p>안녕<img src=\"cid:a@b\"></p>";
    String text = "안녕";

    Rendered r = renderer.render(html, text);

    assertThat(r.bodyHtml()).isSameAs(html);
    assertThat(r.bodyText()).isSameAs(text);
    assertThat(renderer.render(null, text)).isEqualTo(new Rendered(null, text));
    assertThat(renderer.render(html, null).bodyText()).isNull();
    verifyNoInteractions(shareLinks, txManager);
  }

  @Test
  void 칩의_제목은_html_과_text_어디에도_남지_않고_다시_바꿔도_같다() {
    String html =
        "<p><a href=\""
            + ISSUE
            + "\" data-app-link=\"1\" title=\""
            + SECRET
            + "\" aria-label=\""
            + SECRET
            + "\"><span><b>극비 인수</b>&nbsp;계획</span></a></p><p>참고 "
            + chip(PAGE, "노트 제목")
            + " 끝</p>";

    Rendered once = renderer.render(html, "극비 인수 계획\n참고 노트 제목 끝");
    Rendered twice = renderer.render(once.bodyHtml(), once.bodyText());

    assertThat(once.bodyHtml()).doesNotContain("극비", "계획", "노트 제목", "data-app-link", "title=");
    assertThat(once.bodyText())
        .isEqualTo("이슈 Gen:iA Works 이슈 열기 › " + ISSUE + "\n참고 Gen:iA Works 노트 열기 › " + PAGE + " 끝");
    assertThat(twice).isEqualTo(once);
    assertThat(twice.bodyHtml()).isSameAs(once.bodyHtml());
  }

  @Test
  void 열린_공유_파일은_이름과_종류_크기를_보인다() {
    when(shareLinks.previewCard("sl_abc"))
        .thenReturn(new DriveSharePreview.Open("<b>&견적.pdf", "application/pdf", 2_516_582, null));

    String out = renderer.render("<p>" + a(SHARE, SHARE) + "</p>", null).bodyHtml();
    Document d = Jsoup.parseBodyFragment(out);

    assertThat(out).contains("&lt;b&gt;&amp;견적.pdf").doesNotContain("<b>");
    assertThat(d.select("td > span").first().text()).isEqualTo("PDF");
    assertThat(d.select("table a").text()).isEqualTo("<b>&견적.pdf ›");
    assertThat(d.select("table a > span").attr("style")).contains("text-overflow:ellipsis");
    assertThat(d.select("td > span").last().text()).isEqualTo("PDF · 2.4MB");
  }

  @Test
  void 열린_공유_폴더는_파일_수를_보인다() {
    when(shareLinks.previewCard("sl_abc"))
        .thenReturn(new DriveSharePreview.FolderOpen("자료", 1, 3, null));

    Document d = render("<p>보기 " + a(SHARE, SHARE) + "</p>");

    assertThat(d.select("p > a").text()).isEqualTo("자료 ›");
    assertThat(d.select("p > a + span").text()).isEqualTo("폴더 · 파일 3개");
  }

  @Test
  void 잠긴_공유_링크는_이름_없는_열기_줄() {
    when(shareLinks.previewCard("sl_abc"))
        .thenReturn(
            new DriveSharePreview.PasswordProtected(DriveShareTarget.FOLDER),
            new DriveSharePreview.PasswordProtected(DriveShareTarget.FILE),
            new DriveSharePreview.InternalOnly(DriveShareTarget.FOLDER),
            new DriveSharePreview.InternalOnly(DriveShareTarget.FILE));

    for (String label : new String[] {"폴더", "파일", "폴더", "파일"}) {
      assertThat(render(chip(SHARE, SECRET)).select("table a").text())
          .isEqualTo("Gen:iA Works " + label + " 열기 ›");
    }
  }

  @Test
  void 공유_판정이_실패하면_파일_열기_줄이고_트랜잭션_밖에서_부르며_컨텍스트는_그대로() {
    TenantContext.set(7L);
    when(shareLinks.previewCard("sl_abc")).thenThrow(new DriveShareLinkNotFoundException());

    Rendered r = renderer.render("<p>" + chip(SHARE, SECRET) + "</p>", SECRET);

    assertThat(r.bodyHtml()).contains("Gen:iA Works 파일 열기 ›").doesNotContain(SECRET);
    assertThat(r.bodyText()).isEqualTo("파일 Gen:iA Works 파일 열기 › " + SHARE);
    assertThat(TenantContext.get()).isEqualTo(7L);
    var definition = ArgumentCaptor.forClass(TransactionDefinition.class);
    verify(txManager).getTransaction(definition.capture());
    assertThat(definition.getValue().getPropagationBehavior())
        .isEqualTo(TransactionDefinition.PROPAGATION_NOT_SUPPORTED);
    verify(shareLinks).previewCard(any());
  }

  /** WP-3585 — 조회가 느린 것은 서식 탓이 아니니 거절하지 않고, 조회 시간을 다 쓴 뒤의 링크는 이름 없이 보낸다. */
  @Test
  void render_slowShareLookups_notRejected() {
    when(shareLinks.previewCard(any()))
        .thenAnswer(
            call -> {
              Thread.sleep(5_100);
              return new DriveSharePreview.Open("견적.pdf", "application/pdf", 10, null);
            });
    String second = SHARE + "d";

    Document d = render("<p>" + chip(SHARE, SECRET) + "</p><p>" + chip(second, SECRET) + "</p>");

    assertThat(d.select("table a").eachText()).containsExactly("견적.pdf ›", "Gen:iA Works 파일 열기 ›");
    verify(shareLinks).previewCard("sl_abc");
  }

  /** 제목을 실은 속성을 가진 감싼 요소. */
  private static String wrap(String tag, String inner) {
    return "<"
        + tag
        + " title=\""
        + SECRET
        + "\" aria-label=\""
        + SECRET
        + "\" alt=\""
        + SECRET
        + "\" data-name=\""
        + SECRET
        + "\" class=\"k\" style=\"color:red\">"
        + inner
        + "</"
        + tag
        + ">";
  }

  @Test
  void 앵커만_감싼_요소의_제목_속성은_모든_경로에서_없애고_style_class_는_둔다() {
    String inline = "<p>앞 " + wrap("span", wrap("em", chip(ISSUE, "가"))) + " 뒤</p>";
    String block = "<div><p>" + wrap("strong", chip(ISSUE, "가")) + "</p></div>";
    String li = "<ul>" + wrap("li", wrap("span", chip(ISSUE, "가"))) + "</ul>";
    String div = wrap("div", wrap("div", "<p>" + chip(ISSUE, "가") + "</p>"));
    String root = wrap("span", chip(ISSUE, "가"));
    String plain = wrap("div", wrap("span", chip("http://example.com/x", "가")));

    for (String html : new String[] {inline, block, li, div, root, plain}) {
      assertThat(renderer.render(html, null).bodyHtml()).doesNotContain(SECRET);
    }
    assertThat(render(inline).select("span.k[style=color:red] > em.k > a")).hasSize(1);
    assertThat(render(li).select("ul > li.k > table")).hasSize(1);
    assertThat(render(plain).select("div.k > span.k > a")).hasSize(1);
  }

  @Test
  void 링크만_있는_div_는_남기고_안에_표를_넣는다() {
    Document d = render("<div class=\"wp_quote\">" + chip(ISSUE, SECRET) + "</div>");

    assertThat(d.select("div.wp_quote > table")).hasSize(1);
  }

  @Test
  void 주소_없는_칩은_html_과_text_에서_지운다() {
    Rendered r =
        renderer.render(
            "<p>앞 " + wrap("span", "<a data-app-link=\"1\">" + SECRET + "</a>") + " 뒤</p>",
            "앞 " + SECRET + " 뒤");

    assertThat(r.bodyHtml()).doesNotContain(SECRET, "<a").contains("앞 ", " 뒤");
    assertThat(r.bodyText()).isEqualTo("앞 뒤");
  }

  @Test
  void 바깥_칩을_바꾸며_떨어져_나간_안쪽_앵커는_건너뛰고_text_의_제목은_지운다() {
    String html =
        "<a href=\""
            + ISSUE
            + "\" data-app-link=\"1\"><table><tbody><tr><td>"
            + chip(PAGE, SECRET)
            + "</td></tr></tbody></table></a>";

    Rendered r = renderer.render(html, "본문 " + SECRET);

    assertThat(r.bodyHtml()).doesNotContain(SECRET).contains("Gen:iA Works 이슈 열기");
    assertThat(r.bodyText()).doesNotContain(SECRET);
  }

  @Test
  void 주소만_남기며_부모를_잃은_안쪽_앵커는_건너뛴다() {
    // math 안에서는 파서가 앵커를 바로 겹쳐 둔다 — 바깥 칩의 자식을 지우면 안쪽 앵커는 부모가 없다.
    String html =
        "<math>" + "<a href=\"http://example.com/x\" data-app-link=\"1\">" + chip(ISSUE, SECRET);

    Rendered r = renderer.render(html, "본문 " + SECRET);

    assertThat(r.bodyHtml()).doesNotContain(SECRET);
    assertThat(r.bodyText()).doesNotContain(SECRET);
  }

  @Test
  void 칩_둘을_함께_감싼_요소의_설명_속성도_지우고_서명_표시는_둔다() {
    String two =
        "<p><span title=\"" + SECRET + "\">" + chip(ISSUE, "가") + chip(PAGE, "나") + "</span></p>";
    assertThat(renderer.render(two, null).bodyHtml()).doesNotContain(SECRET);

    String signature = "<div data-mail-signature=\"\">" + chip(ISSUE, "가") + "</div>";
    assertThat(render(signature).select("div[data-mail-signature] > table")).hasSize(1);
  }

  @Test
  void 문서_바로_아래라도_문장_중간이면_인라인_링크로_둔다() {
    assertThat(render("안내 " + a(PAGE, PAGE) + " 참고").select("table")).isEmpty();
    assertThat(render("<p>안내</p>" + a(PAGE, PAGE) + "<br>끝").select("table")).hasSize(1);
  }

  @Test
  void 칩이_있으면_text_는_바꾼_html_에서_만들어_제목이_남지_않고_낱말이_깨지지_않는다() {
    String html = "<p>공지사항 확인</p><p>" + chip(ISSUE, "공지") + "</p><p>끝<br>줄</p>";

    Rendered r = renderer.render(html, "공지사항 확인\n\n공지\n\n끝\n줄 " + ISSUE);

    assertThat(r.bodyText()).isEqualTo("공지사항 확인\n이슈 Gen:iA Works 이슈 열기 › " + ISSUE + "\n끝\n줄");
  }

  @Test
  void 칩이_없으면_text_는_작성창_것_그대로이고_끝_슬래시_차이는_같은_주소다() {
    Rendered r = renderer.render("<p>" + a(PAGE + "/", PAGE) + "</p>", "본문  " + PAGE);

    assertThat(r.bodyHtml()).contains("<table");
    assertThat(r.bodyText()).isEqualTo("본문  " + PAGE);
  }
}
