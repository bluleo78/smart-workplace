package com.workplace.issue.dto;

import com.workplace.issue.exception.InvalidCursorException;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collection;
import java.util.List;
import java.util.TreeSet;

/**
 * AI 위임 작업 목록의 페이지 커서(WP-3363) — 정렬 키 커서({@link AiTaskCursor})에 지금까지 준 이슈 id 를 덧붙인다. 순위는 요청마다 살아 있는
 * 작업 상태로 다시 계산되므로, "마지막 행의 정렬 키보다 뒤" 만 주면 이어 받는 중 급해진 행이 커서 앞으로 넘어가 빠진다. 그래서 다음 페이지는 지금 정렬에서 이미 준
 * id 만 뺀 앞쪽 size 개를 준다.
 *
 * <p>직렬화는 {@code <정렬 키 커서>[.<id 목록>]}. id 목록은 오름차순 차이값(첫 값은 0 과의 차이)을 LEB128 varint 로 이은 바이트의
 * base64url(패딩 없음)이다. id 목록이 {@value #MAX_SEEN_CHARS}자를 넘으면 요청 머리 크기 상한 때문에 버리고, 그 뒤로는 정렬 키로만 잇는다.
 *
 * <p>롤링 배포 동안 id 목록이 붙은 커서가 이전 버전 서버로 가면 400 이다 — 새 버전으로 다시 시도하면 이어진다.
 *
 * @param position 마지막 행의 정렬 키
 * @param seenIds 이미 준 이슈 id(오름차순·중복 없음), null 이면 정렬 키로만 잇는다
 */
public record AiTaskPageCursor(AiTaskCursor position, List<Long> seenIds) {

  /** id 목록 글자 수 상한 — Tomcat 요청 머리 8KB 안에 들게 한다. */
  static final int MAX_SEEN_CHARS = 4000;

  /** 정렬 키 커서와 id 목록의 구분자 — base64url 에 없는 글자다. */
  private static final char SEP = '.';

  /** 커서 문자열로 직렬화한다. */
  public String encode() {
    return seenIds == null ? position.encode() : position.encode() + SEP + encodeIds(seenIds);
  }

  /**
   * 커서 문자열을 해석한다. 구분자가 없으면(배포 전·상한을 넘은 커서) seenIds 는 null. 형식이 틀리면 {@link InvalidCursorException}.
   */
  public static AiTaskPageCursor decode(String cursor) {
    int dot = cursor.indexOf(SEP);
    if (dot < 0) return new AiTaskPageCursor(AiTaskCursor.decode(cursor), null);
    return new AiTaskPageCursor(
        AiTaskCursor.decode(cursor.substring(0, dot)), decodeIds(cursor.substring(dot + 1)));
  }

  /**
   * 다음 페이지 커서를 만든다.
   *
   * @param previous 이번 요청의 커서, 첫 페이지면 null
   * @param last 이번 페이지 마지막 행의 정렬 키
   * @param pageIds 이번 페이지에서 준 이슈 id
   * @return previous 가 id 목록 없이 왔거나 합친 목록이 상한을 넘으면 seenIds 가 null 인 커서 — 이미 준 것을 다 알 수 없으므로
   */
  public static AiTaskPageCursor next(
      AiTaskPageCursor previous, AiTaskCursor last, List<Long> pageIds) {
    if (previous != null && previous.seenIds() == null) return new AiTaskPageCursor(last, null);
    Collection<Long> merged = new TreeSet<>(pageIds);
    if (previous != null) merged.addAll(previous.seenIds());
    List<Long> ids = List.copyOf(merged);
    return new AiTaskPageCursor(last, encodeIds(ids).length() > MAX_SEEN_CHARS ? null : ids);
  }

  /** 오름차순 id 를 차이값 varint 바이트의 base64url 로 — 가까운 id 는 1~2바이트면 된다. */
  private static String encodeIds(List<Long> ids) {
    var out = new ByteArrayOutputStream();
    long previous = 0;
    for (long id : ids) {
      long delta = id - previous;
      // 7비트씩 낮은 자리부터, 뒤에 더 있으면 최상위 비트를 켠다(LEB128).
      while (delta >= 0x80) {
        out.write((int) (delta & 0x7F) | 0x80);
        delta >>>= 7;
      }
      out.write((int) delta);
      previous = id;
    }
    return Base64.getUrlEncoder().withoutPadding().encodeToString(out.toByteArray());
  }

  /** {@link #encodeIds} 의 역 — 빈 목록·상한 초과·끊긴 varint·0 이하 차이·long 넘침은 모두 잘못된 커서다. */
  private static List<Long> decodeIds(String encoded) {
    if (encoded.isEmpty() || encoded.length() > MAX_SEEN_CHARS) {
      throw new InvalidCursorException("cursor id 목록 길이 오류");
    }
    byte[] bytes;
    try {
      // 두 번째 구분자('.')도 base64url 글자가 아니라 여기서 걸린다.
      bytes = Base64.getUrlDecoder().decode(encoded);
    } catch (IllegalArgumentException e) {
      throw new InvalidCursorException("cursor id 목록 디코딩 실패");
    }
    List<Long> ids = new ArrayList<>();
    long id = 0;
    long delta = 0;
    int shift = 0;
    for (byte b : bytes) {
      // long 양수는 63비트(7비트 9바이트)까지 — 그보다 긴 varint 는 넘침이다.
      if (shift > 56) throw new InvalidCursorException("cursor id 넘침");
      delta |= (long) (b & 0x7F) << shift;
      if ((b & 0x80) != 0) {
        shift += 7;
        continue;
      }
      // 차이값 0(중복)과 합이 long 을 넘는 경우(음수가 됨)를 거른다.
      if (delta <= 0 || id + delta <= 0) throw new InvalidCursorException("cursor id 값 오류");
      id += delta;
      ids.add(id);
      delta = 0;
      shift = 0;
    }
    if (shift != 0) throw new InvalidCursorException("cursor id 목록 끊김");
    return List.copyOf(ids);
  }
}
