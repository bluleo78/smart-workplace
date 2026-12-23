package com.workplace.contacts.repository;

import java.nio.charset.StandardCharsets;
import java.util.Base64;

/**
 * 통합 디렉토리 키셋 커서: (name, type, id) 튜플(소속순은 앞에 소속 원문)을 base64url 로 인코딩. name 은 임의 텍스트라 Postgres 가 저장
 * 못하는 NUL('\u0000') 을 구분자로 써 충돌을 막는다. SEP 는 반드시 escape 리터럴로 둘 것 — 가시문자로 바꾸면 공백 포함 name 에서 split 이
 * 깨진다.
 */
public final class ContactCursorCodec {
  // NUL(U+0000) 구분자 — Postgres text 가 저장 못하는 문자.
  private static final char SEP = '\u0000';

  private ContactCursorCodec() {}

  /** 이름순 커서. */
  public static String encode(String name, String type, long id) {
    return toBase64(name + SEP + type + SEP + id);
  }

  /** 소속순 커서 — 앞에 소속 원문을 더 담는다(소속 없음은 ''). */
  public static String encodeOrganization(String organization, String name, String type, long id) {
    String org = organization == null ? "" : organization;
    return toBase64(org + SEP + name + SEP + type + SEP + id);
  }

  // 커서 원문을 URL 에 그대로 실을 수 있는 패딩 없는 base64url 로 바꾼다.
  private static String toBase64(String raw) {
    return Base64.getUrlEncoder()
        .withoutPadding()
        .encodeToString(raw.getBytes(StandardCharsets.UTF_8));
  }

  /** 이름순 커서 디코드. 실패/공백/형식오류(소속순 커서 포함) 시 null. */
  public static Decoded decode(String cursor) {
    String[] parts = split(cursor, 3);
    if (parts == null) return null;
    Long id = parseId(parts[2]);
    return id == null ? null : new Decoded(parts[0], parts[1], id);
  }

  /** 소속순 커서 디코드. 실패/공백/형식오류(이름순 커서 포함) 시 null. */
  public static Decoded decodeOrganization(String cursor) {
    String[] parts = split(cursor, 4);
    if (parts == null) return null;
    Long id = parseId(parts[3]);
    return id == null ? null : new Decoded(parts[0], parts[1], parts[2], id);
  }

  /** base64url 을 풀어 SEP 로 나눈다. 조각 수가 다르면 null. */
  private static String[] split(String cursor, int size) {
    if (cursor == null || cursor.isBlank()) return null;
    try {
      String raw = new String(Base64.getUrlDecoder().decode(cursor), StandardCharsets.UTF_8);
      String[] parts = raw.split(String.valueOf(SEP), -1);
      return parts.length == size ? parts : null;
    } catch (IllegalArgumentException e) {
      return null;
    }
  }

  // id 조각이 숫자가 아니면 예외 대신 null — 호출부가 커서를 무시하고 첫 페이지를 준다.
  private static Long parseId(String s) {
    try {
      return Long.parseLong(s);
    } catch (NumberFormatException e) {
      return null;
    }
  }

  /** 디코드한 커서. organization 은 소속순 커서에만 있다(이름순은 null). */
  public record Decoded(String organization, String name, String type, long id) {
    public Decoded(String name, String type, long id) {
      this(null, name, type, id);
    }
  }
}
