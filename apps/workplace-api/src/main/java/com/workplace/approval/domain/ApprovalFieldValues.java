package com.workplace.approval.domain;

import com.workplace.approval.dto.FormField;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 결재 문서 칸 값의 정리·검증(WP-3190) — 양식 칸 정의대로 값의 모양을 보고, 정의에 없는 키는 버린다. 어기면 IllegalArgumentException(한국어
 * 메시지, 400). DB 가 필요한 검사(USER 칸의 실재 여부)는 서비스가 맡는다 — 여기서는 숫자 id 모양만 본다.
 */
public final class ApprovalFieldValues {

  private static final int MAX_TEXT = 200;
  private static final int MAX_TEXTAREA = 5000;

  private ApprovalFieldValues() {}

  /**
   * 칸 값을 정리한다. 빈 값(null·공백 문자열·빈 DATE_RANGE)은 담지 않는다.
   *
   * @param strict true 면(상신) 필수 칸이 비었을 때 400 「필수 칸을 입력해 주세요: &lt;label&gt;」, false 면(임시 저장) 필수는 보지
   *     않고 모양만 본다
   */
  public static Map<String, Object> normalize(
      List<FormField> fields, Map<String, Object> values, boolean strict) {
    Map<String, Object> out = new LinkedHashMap<>();
    for (FormField f : fields) {
      Object raw = values == null ? null : values.get(f.key());
      if (isEmpty(raw)) {
        if (strict && f.required()) {
          throw new IllegalArgumentException("필수 칸을 입력해 주세요: " + f.label());
        }
        continue;
      }
      out.put(f.key(), shape(f, raw));
    }
    return out;
  }

  /** 비었는지 — null, 공백뿐인 문자열, 값이 모두 빈 맵(DATE_RANGE). */
  private static boolean isEmpty(Object raw) {
    if (raw == null) {
      return true;
    }
    if (raw instanceof String s) {
      return s.isBlank();
    }
    if (raw instanceof Map<?, ?> m) {
      return m.values().stream().allMatch(ApprovalFieldValues::isEmpty);
    }
    return false;
  }

  /** 칸 종류별 모양 확인 — 통과한 값을 저장 모양으로 돌려준다. */
  private static Object shape(FormField f, Object raw) {
    return switch (f.type()) {
      case TEXT -> text(f, raw, MAX_TEXT);
      case TEXTAREA -> text(f, raw, MAX_TEXTAREA);
      case NUMBER -> number(f, raw);
      case MONEY -> {
        long v = wholeNumber(f, raw);
        if (v < 0) {
          throw invalid(f);
        }
        yield v;
      }
      case DATE -> date(f, raw).toString();
      case DATE_RANGE -> dateRange(f, raw);
      case SELECT -> {
        String s = text(f, raw, MAX_TEXT);
        if (!f.options().contains(s)) {
          throw invalid(f);
        }
        yield s;
      }
      case USER -> {
        long id = wholeNumber(f, raw);
        if (id <= 0) {
          throw invalid(f);
        }
        yield id;
      }
    };
  }

  private static IllegalArgumentException invalid(FormField f) {
    return new IllegalArgumentException("칸 값이 올바르지 않습니다: " + f.label());
  }

  private static String text(FormField f, Object raw, int max) {
    if (!(raw instanceof String s) || s.codePointCount(0, s.length()) > max) {
      throw invalid(f);
    }
    return s;
  }

  /** NUMBER 의 정수부 자릿수 상한 — "1e1000000000" 같은 값이 jsonb 저장에서 numeric 넘침(500)이 되지 않게 400 으로 막는다. */
  private static final int MAX_INTEGER_DIGITS = 30;

  /** NUMBER 의 소수부 자릿수 상한 — 같은 까닭(아주 작은 지수도 저장에서 넘친다). */
  private static final int MAX_FRACTION_DIGITS = 10;

  /** NUMBER — 숫자 또는 숫자 모양 문자열. 숫자로 저장한다. 자릿수가 상한을 넘으면 400. */
  private static Object number(FormField f, Object raw) {
    if (raw instanceof Number n) {
      if (n instanceof Double d && !Double.isFinite(d)
          || n instanceof Float fl && !Float.isFinite(fl)) {
        throw invalid(f);
      }
      checkDigits(f, new BigDecimal(n.toString()));
      return n;
    }
    if (raw instanceof String s) {
      BigDecimal d;
      try {
        d = new BigDecimal(s.trim());
      } catch (NumberFormatException e) {
        throw invalid(f);
      }
      checkDigits(f, d);
      return d;
    }
    throw invalid(f);
  }

  /** 정수부·소수부 자릿수가 상한 안인지 — 넘으면 칸 값 400. */
  private static void checkDigits(FormField f, BigDecimal d) {
    BigDecimal s = d.stripTrailingZeros();
    if (s.precision() - s.scale() > MAX_INTEGER_DIGITS || s.scale() > MAX_FRACTION_DIGITS) {
      throw invalid(f);
    }
  }

  /** 정수 — MONEY·USER 가 쓴다. 소수 부분이 있거나 long 을 넘으면 400. */
  private static long wholeNumber(FormField f, Object raw) {
    try {
      BigDecimal d =
          raw instanceof Number n
              ? new BigDecimal(n.toString())
              : raw instanceof String s ? new BigDecimal(s.trim()) : null;
      if (d == null) {
        throw invalid(f);
      }
      return d.longValueExact();
    } catch (NumberFormatException | ArithmeticException e) {
      throw invalid(f);
    }
  }

  private static LocalDate date(FormField f, Object raw) {
    if (!(raw instanceof String s)) {
      throw invalid(f);
    }
    try {
      return LocalDate.parse(s.trim());
    } catch (DateTimeParseException e) {
      throw invalid(f);
    }
  }

  /** DATE_RANGE — {start, end} 둘 다 날짜이고 start ≤ end. */
  private static Object dateRange(FormField f, Object raw) {
    if (!(raw instanceof Map<?, ?> m)) {
      throw invalid(f);
    }
    LocalDate start = date(f, m.get("start"));
    LocalDate end = date(f, m.get("end"));
    if (start.isAfter(end)) {
      throw invalid(f);
    }
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("start", start.toString());
    out.put("end", end.toString());
    return out;
  }
}
