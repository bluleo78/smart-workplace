package com.workplace.global.util;

import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.Reader;
import java.io.StringReader;
import java.io.UncheckedIOException;
import java.time.Duration;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import org.jsoup.parser.Parser;

/**
 * jsoup 읽기에 마감 시각을 둔다(WP-3585) — 속성이 아주 많은 HTML 처럼 jsoup 이 제곱으로 느려지는 문서가 요청과 DB 연결을 몇 분씩 붙잡지 못하게.
 * jsoup 은 읽기를 멈추는 방법을 따로 주지 않아, 시각이 지나면 오류를 내는 입력(문자열은 Reader, 바이트는 InputStream)으로 끊는다.
 *
 * <p>읽기만 묶는다 — 그 뒤 트리를 도는 작업은 부르는 쪽이 {@link #isPast} 로 마감을 본다.
 */
public final class BoundedHtml {

  /** 요청을 받는 길에서 HTML 읽기에 쓰는 시간 — 노트 상한인 5MB 정상 문서가 넉넉히 끝난다. */
  public static final Duration REQUEST_BUDGET = Duration.ofSeconds(5);

  private BoundedHtml() {}

  /** 지금부터 {@link #REQUEST_BUDGET} 뒤의 마감 시각({@link System#nanoTime()} 값). */
  public static long deadline() {
    return deadline(REQUEST_BUDGET);
  }

  /** 지금부터 budget 뒤의 마감 시각 — 요청이 아닌 길이 제 한도를 따로 둘 때 쓴다(WP-3595). */
  public static long deadline(Duration budget) {
    return System.nanoTime() + budget.toNanos();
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

  /**
   * {@code Jsoup.parse(new ByteArrayInputStream(html), charset, baseUri)} 와 같은 결과를 낸다 — charset
   * 판단(지정값 → BOM → meta)을 jsoup 에 그대로 맡겨 바깥 페이지의 바이트를 읽는다(WP-3595).
   *
   * @param charset 없으면 null
   * @throws java.io.UncheckedIOException 마감을 넘긴 때
   */
  public static Document parse(byte[] html, String charset, String baseUri, long deadline) {
    try {
      return Jsoup.parse(new DeadlineStream(html, deadline), charset, baseUri);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  /** 마감이 지났으면 오류를 내 jsoup 의 읽기를 끊는다. */
  private static void checkDeadline(long deadline) throws IOException {
    if (isPast(deadline)) throw new IOException("읽는 시간을 넘김");
  }

  /** jsoup 이 바이트를 더 가져갈 때마다 시각을 확인한다. */
  private static final class DeadlineStream extends FilterInputStream {
    private final long deadline;

    DeadlineStream(byte[] bytes, long deadline) {
      super(new ByteArrayInputStream(bytes));
      this.deadline = deadline;
    }

    @Override
    public int read() throws IOException {
      checkDeadline(deadline);
      return super.read();
    }

    @Override
    public int read(byte[] buf, int off, int len) throws IOException {
      checkDeadline(deadline);
      return super.read(buf, off, len);
    }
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
      checkDeadline(deadline);
      return super.read(buf, off, len);
    }
  }
}
