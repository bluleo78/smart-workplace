package com.workplace.global.util;

import java.io.IOException;
import java.io.Reader;
import java.io.StringReader;
import java.time.Duration;
import org.jsoup.nodes.Document;
import org.jsoup.parser.Parser;

/**
 * jsoup 읽기에 마감 시각을 둔다(WP-3585) — 속성이 아주 많은 HTML 처럼 jsoup 이 제곱으로 느려지는 문서가 요청과 DB 연결을 몇 분씩 붙잡지 못하게.
 * jsoup 은 읽기를 멈추는 방법을 따로 주지 않아, 시각이 지나면 오류를 내는 Reader 로 끊는다.
 *
 * <p>읽기만 묶는다 — 그 뒤 트리를 도는 작업은 부르는 쪽이 {@link #isPast} 로 마감을 본다.
 */
public final class BoundedHtml {

  /** 요청을 받는 길에서 HTML 읽기에 쓰는 시간 — 노트 상한인 5MB 정상 문서가 넉넉히 끝난다. */
  public static final Duration REQUEST_BUDGET = Duration.ofSeconds(5);

  private BoundedHtml() {}

  /** 지금부터 {@link #REQUEST_BUDGET} 뒤의 마감 시각({@link System#nanoTime()} 값). */
  public static long deadline() {
    return System.nanoTime() + REQUEST_BUDGET.toNanos();
  }

  /** 마감이 지났는지 — 읽은 뒤 트리를 도는 쪽이 반복마다 확인해 같은 마감을 지킨다. */
  public static boolean isPast(long deadline) {
    return System.nanoTime() - deadline > 0;
  }

  /** 마감이 지나면 더 읽지 않고 {@link IOException} 을 내는 Reader. */
  public static Reader reader(String html, long deadline) {
    return new DeadlineReader(html, deadline);
  }

  /**
   * {@code Jsoup.parse(html)} 과 같은 결과를 낸다.
   *
   * @throws java.io.UncheckedIOException 마감을 넘긴 때
   */
  public static Document parse(String html, long deadline) {
    return Parser.htmlParser().parseInput(reader(html, deadline), "");
  }

  /**
   * {@code Jsoup.parseBodyFragment(html)} 과 같은 결과를 낸다 — 빈 문서의 body 안에서 조각으로 읽어 붙인다.
   *
   * @throws java.io.UncheckedIOException 마감을 넘긴 때
   */
  public static Document parseBodyFragment(String html, long deadline) {
    Document doc = Document.createShell("");
    doc.body()
        .appendChildren(
            Parser.htmlParser().parseFragmentInput(reader(html, deadline), doc.body(), ""));
    return doc;
  }

  /** jsoup 이 글자를 더 가져갈 때마다 시각을 확인한다. */
  private static final class DeadlineReader extends StringReader {
    private final long deadline;

    DeadlineReader(String s, long deadline) {
      super(s);
      this.deadline = deadline;
    }

    @Override
    public int read(char[] buf, int off, int len) throws IOException {
      if (isPast(deadline)) throw new IOException("읽는 시간을 넘김");
      return super.read(buf, off, len);
    }
  }
}
