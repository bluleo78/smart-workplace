package com.workplace.mail.service;

import com.workplace.drive.exception.DriveShareLinkGoneException;
import com.workplace.drive.exception.DriveShareLinkNotFoundException;
import com.workplace.drive.service.DriveShareLinkService;
import com.workplace.drive.service.DriveSharePreview;
import com.workplace.drive.service.DriveSharePreviewMeta;
import com.workplace.drive.service.DriveShareTarget;
import com.workplace.global.util.AppLinkUrl;
import com.workplace.global.util.BoundedHtml;
import com.workplace.global.util.FileSizeFormatter;
import com.workplace.global.util.PublicAppHost;
import com.workplace.mail.exception.MailValidationException;
import java.io.UncheckedIOException;
import java.time.Duration;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.UnaryOperator;
import java.util.regex.Pattern;
import org.jsoup.nodes.Attribute;
import org.jsoup.nodes.Comment;
import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import org.jsoup.nodes.Node;
import org.jsoup.nodes.TextNode;
import org.jsoup.select.NodeTraversor;
import org.jsoup.select.NodeVisitor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 메일 본문의 앱 링크를 공유 범위대로 바꾼다(WP-3172). 메일은 밖으로 전달될 수 있어 비공개 대상의 제목·이름이 본문(HTML·text)에 남지 않게 하되, 무엇인지는
 * 한 줄로 알린다. 이름을 보이는 것은 누구나 열 수 있는 드라이브 공유 링크뿐이다.
 */
@Component
public class MailAppLinkRenderer {

  /** 바꾼 결과 — 바꿀 것이 없으면 입력 문자열 그대로. */
  public record Rendered(String bodyHtml, String bodyText) {}

  private static final Logger log = LoggerFactory.getLogger(MailAppLinkRenderer.class);
  private static final String TOO_COMPLEX = "본문의 서식이 너무 복잡해 보낼 수 없습니다. 서식을 줄여 다시 시도해 주세요";
  // 메일 한 통이 공유 링크 조회에 쓸 시간 — 넘으면 남은 링크는 이름 없는 줄로 보낸다(WP-3585).
  private static final Duration LOOKUP_BUDGET = Duration.ofSeconds(5);
  private static final String MARK = "data-app-link";
  private static final String SIGNATURE_MARK = "data-mail-signature";
  // 남의 글(인용문) — 표식 없는 링크는 손대지 않는다.
  private static final String QUOTED = "blockquote, .gmail_quote, .wp_quote";
  // 감싼 요소에서 지우는, 제목이 실릴 수 있는 속성(data-* 도 함께 지운다).
  private static final Set<String> TITLE_ATTRIBUTES = Set.of("title", "aria-label", "alt");
  // 보이지 않는 글자(공백·편집기가 남기는 nbsp)뿐인지.
  private static final Pattern BLANK = Pattern.compile("[\\s\\u00a0]*");

  private static final String TABLE_STYLE =
      "border:1px solid #e2e8f0;border-radius:6px;margin:4px 0;max-width:100%";
  private static final String CELL_STYLE =
      "padding:6px 10px;font-size:14px;line-height:20px;white-space:nowrap;color:#64748b";
  private static final String BADGE_STYLE =
      "background:#f1f5f9;color:#475569;border-radius:4px;padding:1px 6px;margin-right:8px;"
          + "font-size:12px";
  private static final String LINK_STYLE = "color:#1d4ed8;font-weight:600;text-decoration:none";
  private static final String INLINE_LINK_STYLE =
      LINK_STYLE + ";border:1px solid #e2e8f0;border-radius:4px;padding:0 6px";
  private static final String NAME_STYLE =
      "display:inline-block;max-width:220px;overflow:hidden;text-overflow:ellipsis;"
          + "white-space:nowrap;vertical-align:bottom";
  private static final String META_STYLE = "margin-left:8px;font-size:12px;color:#64748b";

  private final DriveShareLinkService shareLinks;
  private final TransactionTemplate outsideTx;
  private final String appHost;

  public MailAppLinkRenderer(
      DriveShareLinkService shareLinks,
      PlatformTransactionManager txManager,
      @Value("${workplace.public-base-url:}") String publicBaseUrl) {
    this.shareLinks = shareLinks;
    // 바깥 트랜잭션에 합류하면 공유 링크 조회 예외가 발송 트랜잭션을 rollback-only 로 만들고,
    // 링크 워크스페이스 전환이 RLS 에 반영되지 않는다 — 잠시 떼어 놓고 부른다.
    this.outsideTx = new TransactionTemplate(txManager);
    this.outsideTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_NOT_SUPPORTED);
    this.appHost = PublicAppHost.of(publicBaseUrl);
  }

  /** 한 줄의 문구 — badge 는 종류 표지, name 은 보일 수 있는 이름(없으면 「열기」 줄), meta 는 뒤에 붙는 정보(없으면 null). */
  private record Line(String badge, String name, String meta) {}

  /**
   * 본문을 정해진 시간 안에 읽을 수 있는지만 본다 — 대기열에 올리기 전에 거절해 화면이 바로 오류를 받게 한다(WP-3585). 링크 바꾸기는 공유 링크 조회가 들어 미리
   * 돌리지 않는다 — 거기서 마감을 넘기는 본문은 발송 때 거절된다.
   *
   * @throws MailValidationException 서식이 복잡해 정해진 시간 안에 읽지 못함(400)
   */
  public void requireReadable(String bodyHtml) {
    if (bodyHtml != null) read(bodyHtml, BoundedHtml.deadline());
  }

  /** 마감 시각을 두고 읽는다 — 읽지 못한 본문은 링크를 가릴 수 없어 보내지 않는다. */
  private static Document read(String bodyHtml, long deadline) {
    try {
      return BoundedHtml.parseBodyFragment(bodyHtml, deadline);
    } catch (UncheckedIOException e) {
      throw new MailValidationException(TOO_COMPLEX);
    }
  }

  /** 읽은 뒤 트리를 도는 반복에서 부른다 — 링크마다 형제·조상을 훑는 일은 길이의 제곱으로 늘 수 있어 읽기와 같은 마감으로 끊는다(WP-3585). */
  private static void checkTime(long deadline) {
    if (BoundedHtml.isPast(deadline)) throw new MailValidationException(TOO_COMPLEX);
  }

  /**
   * 바꿀 것이 없으면 입력 문자열을 그대로 담는다. null 입력은 null 그대로.
   *
   * @throws MailValidationException 본문을 정해진 시간 안에 읽고 바꾸지 못함(400)
   */
  public Rendered render(String bodyHtml, String bodyText) {
    if (bodyHtml == null) return new Rendered(null, bodyText);
    // 읽기와 그 뒤 일이 마감 하나를 함께 쓴다. 공유 링크 조회에 쓴 시간은 따로 센다.
    long deadline = BoundedHtml.deadline();
    long lookupNanos = 0;
    Document doc = read(bodyHtml, deadline);
    doc.outputSettings().prettyPrint(false);

    boolean changed = false;
    // 같은 대상은 한 메일에서 한 번만 판정한다(공유 링크는 조회가 든다).
    Map<AppLinkUrl.Target, Line> lines = new HashMap<>();
    // 제목을 보이는 칩이 있었으면 작성창이 준 text 는 믿지 않고 바꾼 HTML 에서 다시 만든다.
    boolean titledChip = false;
    for (Element anchor : doc.body().select("a[href], a[data-app-link]")) {
      checkTime(deadline);
      // 앞에서 바깥 앵커를 바꾸며 함께 떨어져 나간 겹친 앵커 — HTML 은 손대지 않는다.
      boolean attached = anchor.parents().contains(doc.body());
      if (!anchor.hasAttr("href")) {
        // 주소 없는 칩 — 남길 것이 없으니 제목째 지운다.
        titledChip = true;
        changed = true;
        if (attached) {
          stripWrappers(anchor, deadline);
          anchor.remove();
        }
        continue;
      }
      String href = anchor.attr("href").trim();
      boolean marked = anchor.hasAttr(MARK);
      Optional<AppLinkUrl.Target> target = AppLinkUrl.parse(href, appHost);
      // 표식 없는 링크는 앱 링크이고 글자가 주소 그대로이며 인용문 밖일 때만 바꾼다.
      if (!marked
          && (target.isEmpty()
              || !showsAddress(anchor.text(), href)
              || anchor.closest(QUOTED) != null)) {
        continue;
      }

      titledChip |= marked && !anchor.text().trim().equals(href);
      changed = true;
      // 떨어져 나간 칩의 제목도 text 에 있을 수 있어 위에서 기록한 뒤 건너뛴다.
      if (!attached) continue;
      stripWrappers(anchor, deadline);
      if (target.isPresent()) {
        Line line = lines.get(target.get());
        if (line == null) {
          long started = System.nanoTime();
          line = line(target.get(), lookupNanos > LOOKUP_BUDGET.toNanos());
          long took = System.nanoTime() - started;
          lookupNanos += took;
          // 조회가 느린 것은 서식 탓이 아니다 — 걸린 만큼 마감을 늦춰 평범한 메일이 거절되지 않게 한다.
          deadline += took;
          lines.put(target.get(), line);
        }
        place(anchor, href, line, deadline);
      } else {
        // 앱 링크가 아닌 칩 — 어떤 속성(aria-label 등)에도 제목이 남지 않게 주소만 남긴다.
        anchor.clearAttributes().attr("href", href).text(href);
      }
    }
    if (!changed) return new Rendered(bodyHtml, bodyText);
    String text = titledChip && bodyText != null ? plainText(doc.body(), deadline) : bodyText;
    return new Rendered(doc.body().html(), text);
  }

  /**
   * 감싼 요소의 속성에 제목이 실려 나가지 않게 지운다. 설명 속성은 조상 모두에서, data-* 는 앵커만 감싼 요소에서 지운다 — 서명 블록 표시는 작성창이 다시 읽으므로
   * 둔다. style·class 는 모양이라 둔다.
   */
  private static void stripWrappers(Element anchor, long deadline) {
    Element node = anchor;
    boolean only = true;
    while (!node.parent().normalName().equals("body")) {
      checkTime(deadline);
      only = only && isOnlyContent(node, deadline);
      node = node.parent();
      for (Attribute attribute : node.attributes().asList()) {
        checkTime(deadline);
        String key = attribute.getKey().toLowerCase(Locale.ROOT);
        if (TITLE_ATTRIBUTES.contains(key)
            || (only && key.startsWith("data-") && !key.equals(SIGNATURE_MARK))) {
          node.removeAttr(key);
        }
      }
    }
  }

  /** 보이는 글자가 주소 그대로인지 — {@code https://}·{@code http://} 를 생략한 표기 포함. */
  private static boolean showsAddress(String text, String href) {
    String shown = text.trim().replaceFirst("/$", "");
    String address = href.replaceFirst("/$", "");
    return shown.equals(address) || shown.equals(address.replaceFirst("(?i)^https?://", ""));
  }

  /**
   * 대상의 문구 — 비공개 대상은 종류만, 공유 링크만 판정해 이름을 보일 수 있다.
   *
   * @param skipLookup 이 메일의 조회 시간을 다 썼으면 true — 공유 링크를 조회하지 않고 판정 실패처럼 이름 없는 줄로 둔다. 링크가 수만 개인 본문이
   *     발송을 오래 붙잡지 않게(WP-3585).
   */
  private Line line(AppLinkUrl.Target target, boolean skipLookup) {
    return switch (target.kind()) {
      case ISSUE -> open("이슈");
      case PAGE -> open("노트");
      case FILE -> open("파일");
      case FOLDER -> open("폴더");
      case DRIVE_SPACE -> open("드라이브");
      case MESSAGE -> open("메시지");
      case EVENT -> open("일정");
      case MAIL -> open("메일");
      case BOARD_POST -> open("글");
      case SHARE -> skipLookup ? open("파일") : shareLine(target.shareToken());
    };
  }

  /** 이름 없는 「열기」 줄. */
  private static Line open(String kind) {
    return new Line(kind, null, null);
  }

  /** 공유 링크 문구 — 판정 실패(만료·폐기·없음·휴지통·오류)는 이름 없는 「파일 열기」 줄로 두고 발송을 막지 않는다. */
  private Line shareLine(String token) {
    try {
      DriveSharePreview preview = outsideTx.execute(st -> shareLinks.previewCard(token));
      return switch (preview) {
        case DriveSharePreview.Open o -> {
          String type = DriveSharePreviewMeta.typeLabel(o.name(), o.mimeType());
          String size = FileSizeFormatter.format(o.sizeBytes()).replace(" ", "");
          yield new Line(type, o.name(), type + " · " + size);
        }
        case DriveSharePreview.FolderOpen f ->
            new Line("폴더", f.name(), "폴더 · 파일 " + f.fileCount() + "개");
        case DriveSharePreview.PasswordProtected p -> locked(p.target());
        case DriveSharePreview.InternalOnly i -> locked(i.target());
      };
    } catch (DriveShareLinkGoneException | DriveShareLinkNotFoundException e) {
      return open("파일");
    } catch (RuntimeException e) {
      // 토큰은 남기지 않는다 — 조회 장애가 만료 링크처럼 조용히 묻히지 않게.
      log.warn("[mail-app-link] 공유 링크 판정 실패: {}", e.toString());
      return open("파일");
    }
  }

  /** 잠긴 링크 — 파일·폴더만 가르고 이름은 모른다. */
  private static Line locked(DriveShareTarget target) {
    return open(target == DriveShareTarget.FOLDER ? "폴더" : "파일");
  }

  /** 앵커 자리에 새 요소를 놓는다 — 링크만 있는 문단·항목은 표 한 줄, 문장 중간은 인라인. */
  private static void place(Element anchor, String href, Line line, long deadline) {
    Element node = anchor;
    Element parent = node.parent();
    while (!parent.tag().isBlock() && isOnlyContent(node, deadline)) {
      node = parent;
      parent = node.parent();
    }
    String tag = parent.normalName();
    if (tag.equals("body") && standsAlone(node, deadline)) {
      node.replaceWith(table(href, line));
    } else if ((tag.equals("li") || tag.equals("div")) && isOnlyContent(node, deadline)) {
      // div 는 남긴다 — 인용문(.wp_quote·.gmail_quote)·서명을 감싼 표시가 사라지지 않게.
      parent.empty().appendChild(table(href, line));
    } else if (tag.equals("p") && isOnlyContent(node, deadline)) {
      parent.replaceWith(table(href, line));
    } else {
      Element link = link(href, line, INLINE_LINK_STYLE);
      anchor.replaceWith(link);
      if (line.meta() != null) link.after(meta(line));
    }
  }

  /** 문서 바로 아래 앵커가 한 줄을 혼자 쓰는지 — 앞뒤에 이어지는 글·인라인 요소가 있으면 문장 중간이다. */
  private static boolean standsAlone(Node node, long deadline) {
    return breaksLine(node, Node::previousSibling, deadline)
        && breaksLine(node, Node::nextSibling, deadline);
  }

  /** 그 방향의 첫 보이는 이웃이 줄을 나누는지. */
  private static boolean breaksLine(Node node, UnaryOperator<Node> step, long deadline) {
    Node n = step.apply(node);
    while (n != null && !(n instanceof Element) && isBlank(n)) {
      checkTime(deadline);
      n = step.apply(n);
    }
    return n == null || (n instanceof Element e && breaks(e));
  }

  /**
   * 부모 안에 보이는 내용이 이 노드뿐인지(공백·br·주석은 무시). 자식은 번호로 하나씩 본다 — jsoup 의 childNodes() 는 부를 때마다 목록을 통째로 베껴,
   * 첫 형제에서 답이 나와도 자식이 많은 부모에서는 느리다(WP-3585).
   */
  private static boolean isOnlyContent(Node node, long deadline) {
    Node parent = node.parent();
    for (int i = 0; i < parent.childNodeSize(); i++) {
      checkTime(deadline);
      Node n = parent.childNode(i);
      if (n != node && !isBlank(n)) return false;
    }
    return true;
  }

  /** 화면에 보이지 않는 노드인지. */
  private static boolean isBlank(Node n) {
    if (n instanceof TextNode t) return BLANK.matcher(t.getWholeText()).matches();
    return n instanceof Comment || (n instanceof Element e && e.normalName().equals("br"));
  }

  /** 링크 한 줄을 담는 표. */
  private static Element table(String href, Line line) {
    Element table =
        new Element("table")
            .attr("role", "presentation")
            .attr("cellpadding", "0")
            .attr("cellspacing", "0")
            .attr("style", TABLE_STYLE);
    Element cell =
        table
            .appendElement("tbody")
            .appendElement("tr")
            .appendElement("td")
            .attr("style", CELL_STYLE);
    cell.appendElement("span").attr("style", BADGE_STYLE).text(line.badge());
    cell.appendChild(link(href, line, LINK_STYLE));
    if (line.meta() != null) cell.appendChild(meta(line));
    return table;
  }

  /** 원래 앵커의 속성·자식은 버리고 href 만 가진 새 링크 — 이름은 text() 로 넣어 이스케이프한다. */
  private static Element link(String href, Line line, String style) {
    Element a = new Element("a").attr("href", href).attr("style", style);
    if (line.name() == null) return a.text("Gen:iA Works " + line.badge() + " 열기 ›");
    a.appendElement("span").attr("style", NAME_STYLE).text(line.name());
    a.appendText(" ›");
    return a;
  }

  /** 링크 뒤 종류·크기 정보. */
  private static Element meta(Line line) {
    return new Element("span").attr("style", META_STYLE).text(line.meta());
  }

  /**
   * 바꾼 HTML 에서 text/plain 을 만든다 — 작성창 text 에서 제목 글자를 찾아 바꾸면 같은 낱말이 깨지거나 제목이 남을 수 있다. 블록·br 은 줄을
   * 바꾸고, 글자가 주소와 다른 링크는 뒤에 주소를 붙인다.
   */
  private static String plainText(Element body, long deadline) {
    StringBuilder out = new StringBuilder();
    NodeTraversor.traverse(
        new NodeVisitor() {
          @Override
          public void head(Node node, int depth) {
            // 겹친 링크마다 안쪽 글자를 다시 모으므로(tail 의 text()) 여기서도 마감을 본다.
            checkTime(deadline);
            if (node instanceof TextNode t) out.append(t.getWholeText());
            else if (node instanceof Element e && breaks(e)) out.append('\n');
            // 표지 「이슈」와 링크 글자가 붙지 않게.
            else if (node.normalName().equals("a")) out.append(' ');
          }

          @Override
          public void tail(Node node, int depth) {
            checkTime(deadline);
            if (!(node instanceof Element e)) return;
            String href = e.normalName().equals("a") ? e.attr("href") : "";
            if (!href.isEmpty() && !e.text().equals(href)) out.append(' ').append(href).append(' ');
            if (e.tag().isBlock()) out.append('\n');
          }
        },
        body);
    return out.toString()
        .replaceAll("[ \\t\\u00a0]{2,}", " ")
        .replaceAll("[ \\t\\u00a0]*\n\\s*", "\n")
        .strip();
  }

  /** 앞에서 줄을 바꿔야 하는 요소인지. */
  private static boolean breaks(Element e) {
    return e.tag().isBlock() || e.normalName().equals("br");
  }
}
