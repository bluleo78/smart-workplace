package com.workplace.mail.util;

import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.jooq.Field;
import org.jooq.impl.DSL;

/**
 * Message-ID 꺾쇠 처리 한곳 — 같은 Message-ID 가 꺾쇠 없이(IMAP 파서·앱이 저장한 보낸 사본) 또는 꺾쇠를 붙여(Graph 동기화 사본) 저장되므로
 * 비교할 때 앞뒤 꺾쇠를 뗀다.
 */
public final class MessageIds {

  private MessageIds() {}

  /** 앞쪽 꺾쇠들·뒤쪽 꺾쇠들 — {@link #bare(String)} 가 부를 때마다 정규식을 다시 컴파일하지 않게 한 번만 만든다. */
  private static final Pattern EDGE_ANGLES = Pattern.compile("^<+|>+$");

  /**
   * SQL 비교식 {@code btrim(message_id, '<>')}. 인덱스 idx_email_message_account_msgid(V217) ·
   * idx_email_content_genia_sent_msgid(V287) 의 식과 글자 그대로 같아야 인덱스를 탄다 — 바꾸면 두 인덱스도 함께 바꾼다.
   */
  public static Field<String> bare(Field<String> messageId) {
    return DSL.field("btrim({0}, '<>')", String.class, messageId);
  }

  /**
   * 서버에서 돌려받은 Message-ID 와 DB 값을 맞춰 볼 때의 정규화(WP-2625 4회차) — {@link #bare(String)} 뒤 소문자. 서버가
   * 대소문자·앞뒤 공백만 다르게 돌려줘도 같은 메일로 본다. null 은 null.
   */
  public static String normalized(String messageId) {
    String bare = bare(messageId);
    return bare == null ? null : bare.toLowerCase(Locale.ROOT);
  }

  /** Java 쪽 같은 규칙 — 앞뒤 공백과 꺾쇠를 뗀다. null 은 null. */
  public static String bare(String messageId) {
    return messageId == null ? null : EDGE_ANGLES.matcher(messageId.strip()).replaceAll("");
  }

  /**
   * 서버에 찾아 볼 Message-ID 들을 {@link #normalized(String)} 값으로 묶는다(WP-2625) — 서버가 돌려준 값을 {@link
   * #matching(Map, String)} 로 요청한 값 그대로 되찾기 위함. IMAP·Graph 찾기가 같은 정규화 규칙을 쓰도록 한곳에 둔다.
   */
  public static Map<String, List<String>> byNormalized(Collection<String> messageIds) {
    return messageIds.stream().collect(Collectors.groupingBy(MessageIds::normalized));
  }

  /** 서버가 돌려준 Message-ID 하나에 해당하는 요청 값들({@link #byNormalized(Collection)} 로 묶은 것). 없으면 빈 목록. */
  public static List<String> matching(
      Map<String, List<String>> byNormalized, String serverMessageId) {
    return byNormalized.getOrDefault(normalized(serverMessageId), List.of());
  }
}
