package com.workplace.issue.dto;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.issue.exception.InvalidCursorException;
import java.time.Instant;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.stream.LongStream;
import org.junit.jupiter.api.Test;

/** AI 위임 작업 페이지 커서(WP-3363) — 이미 준 id 목록의 왕복·누적·상한과 망가진 값 거절. */
class AiTaskPageCursorTest {

  private static final Instant AT = Instant.parse("2026-10-14T01:02:03.123456Z");

  private static final AiTaskCursor POS =
      new AiTaskCursor(0, AT, 1, 0, AT, 2, 1, 0, AT, 3, 0, 0, AT, 3);

  @Test
  void 준_id_는_왕복해도_같다() {
    AiTaskPageCursor cursor = AiTaskPageCursor.next(null, POS, List.of(900L, 3L, 1_000_000_007L));

    AiTaskPageCursor decoded = AiTaskPageCursor.decode(cursor.encode());

    assertThat(decoded.seenIds()).containsExactly(3L, 900L, 1_000_000_007L);
    assertThat(decoded.position()).isEqualTo(POS);
  }

  @Test
  void long_최댓값_id_도_왕복한다() {
    AiTaskPageCursor cursor = AiTaskPageCursor.next(null, POS, List.of(Long.MAX_VALUE));

    assertThat(AiTaskPageCursor.decode(cursor.encode()).seenIds()).containsExactly(Long.MAX_VALUE);
  }

  @Test
  void 이전_id_에_이번_페이지를_더한다() {
    AiTaskPageCursor first = AiTaskPageCursor.next(null, POS, List.of(5L, 1L));

    assertThat(AiTaskPageCursor.next(first, POS, List.of(3L, 5L)).seenIds())
        .containsExactly(1L, 3L, 5L);
  }

  @Test
  void 점_없는_커서는_정렬_키로만() {
    AiTaskPageCursor old = AiTaskPageCursor.decode(POS.encode());

    assertThat(old.seenIds()).isNull();
    AiTaskPageCursor next = AiTaskPageCursor.next(old, POS, List.of(1L));
    assertThat(next.seenIds()).isNull();
    assertThat(next.encode()).doesNotContain(".");
  }

  @Test
  void 상한을_넘으면_id_목록을_버린다() {
    List<Long> wide = LongStream.rangeClosed(1, 2000).map(i -> i * 1_000_000).boxed().toList();
    List<Long> few = wide.subList(0, 30);

    assertThat(AiTaskPageCursor.next(null, POS, wide).seenIds()).isNull();
    assertThat(AiTaskPageCursor.next(null, POS, few).seenIds()).isNotNull();
  }

  @Test
  void 망가진_id_목록은_거절() {
    byte[] overflow = new byte[11];
    Arrays.fill(overflow, (byte) 0xFF);
    overflow[10] = 0x01;
    // 차이값 1 을 3001개 — 값은 모두 맞지만 글자 수가 상한(4000)을 넘는다.
    byte[] tooLong = new byte[3001];
    Arrays.fill(tooLong, (byte) 0x01);

    for (String ids :
        new String[] {
          "",
          "!!",
          b64((byte) 0x80),
          b64((byte) 0x00),
          b64((byte) 0x01, (byte) 0x00),
          b64(overflow),
          "AQ.AQ",
          b64(tooLong)
        }) {
      String cursor = POS.encode() + "." + ids;
      assertThatThrownBy(() -> AiTaskPageCursor.decode(cursor))
          .as(ids)
          .isInstanceOf(InvalidCursorException.class);
    }
  }

  private static String b64(byte... bytes) {
    return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
  }
}
