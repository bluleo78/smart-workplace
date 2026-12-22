package com.workplace.approval.domain;

import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
import com.workplace.global.util.InvisibleChars;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 결재 양식 입력의 정리·검증(WP-3189) — 이름·설명·칸·기본 결재선을 앞뒤 보이지 않는 글자까지 다듬고 규칙을 어기면
 * IllegalArgumentException(한국어 메시지)을 던진다. DB 가 필요한 검사(사용자 존재·AI 여부)는 서비스가 맡는다.
 */
public final class ApprovalFormValidator {

  private static final Pattern KEY_PATTERN = Pattern.compile("^[a-z][a-z0-9_]{0,39}$");
  private static final int MAX_FIELDS = 50;
  private static final int MAX_OPTIONS = 30;
  private static final int MAX_STEPS = 10;
  private static final int MAX_BODY = 20000;

  /** 정렬 순서 상한 — 저장소의 자동 정렬값(맨 뒤)도 이 값을 넘지 않게 자른다. */
  public static final int MAX_SORT_ORDER = 10000;

  private ApprovalFormValidator() {}

  /** 코드 포인트 수 — 이모지 같은 보충 문자도 한 글자로 센다. */
  private static int length(String s) {
    return s.codePointCount(0, s.length());
  }

  /** null 은 빈 문자열로, strip 이면 앞뒤 보이지 않는 글자를 다듬은 뒤 글자 수가 min~max 인지 확인한다. 어기면 msg 로 던진다. */
  private static String text(String raw, boolean strip, int min, int max, String msg) {
    String v = raw == null ? "" : strip ? InvisibleChars.stripEdges(raw) : raw;
    int len = length(v);
    if (len < min || len > max) {
      throw new IllegalArgumentException(msg);
    }
    return v;
  }

  /** 양식 이름 — 앞뒤를 다듬어 1~100자. */
  public static String normalizeName(String name) {
    return text(name, true, 1, 100, "이름은 1~100자로 입력해 주세요");
  }

  /** 양식 설명 — null 은 빈 문자열, 앞뒤를 다듬어 0~500자. */
  public static String normalizeDescription(String description) {
    return text(description, true, 0, 500, "설명은 500자 이내로 입력해 주세요");
  }

  /** 본문 기본 글 — null 은 빈 문자열, 20000자 이하(구성원 목록 응답마다 실리므로 상한을 둔다). */
  public static String normalizeBody(String bodyTemplate) {
    return text(bodyTemplate, false, 0, MAX_BODY, "본문 기본 글은 20000자 이하로 입력해 주세요");
  }

  /** 정렬 순서 — null 은 그대로(서비스가 기본값을 정한다), 값이 있으면 0~10000. 음수·극단값이 목록 순서를 어지럽히지 않게 한다. */
  public static Integer normalizeSortOrder(Integer sortOrder) {
    if (sortOrder != null && (sortOrder < 0 || sortOrder > MAX_SORT_ORDER)) {
      throw new IllegalArgumentException("정렬 순서는 0~" + MAX_SORT_ORDER + " 사이로 입력해 주세요");
    }
    return sortOrder;
  }

  /** 칸 목록 — 0~50개, key 유일·형식, label·help·options 길이와 SELECT 선택지 규칙을 확인하고 정리한 새 목록을 돌려준다. */
  public static List<FormField> normalizeFields(List<FormField> fields) {
    if (fields == null) {
      return List.of();
    }
    if (fields.size() > MAX_FIELDS) {
      throw new IllegalArgumentException("칸은 최대 50개까지 둘 수 있습니다");
    }
    List<FormField> result = new ArrayList<>();
    Set<String> keys = new HashSet<>();
    for (FormField f : fields) {
      if (f == null) {
        throw new IllegalArgumentException("칸 정보가 비어 있습니다");
      }
      if (f.key() == null || !KEY_PATTERN.matcher(f.key()).matches()) {
        throw new IllegalArgumentException("칸 키는 영문 소문자로 시작하는 소문자·숫자·밑줄 40자 이내여야 합니다");
      }
      if (!keys.add(f.key())) {
        throw new IllegalArgumentException("칸 키가 중복되었습니다: " + f.key());
      }
      if (f.type() == null) {
        throw new IllegalArgumentException("칸 종류를 선택해 주세요");
      }
      String label = text(f.label(), true, 1, 50, "칸 이름은 1~50자로 입력해 주세요");
      String help = text(f.help(), true, 0, 200, "칸 도움말은 200자 이내로 입력해 주세요");
      // SELECT 가 아닌 칸에 선택지를 보내면 말없이 버리지 않고 거절한다 — 보낸 값이 사라지면 관리자가 알 수 없다.
      if (f.type() != FieldType.SELECT && !f.options().isEmpty()) {
        throw new IllegalArgumentException("선택지는 선택 목록(SELECT) 칸에만 둘 수 있습니다: " + f.key());
      }
      List<String> options =
          f.type() == FieldType.SELECT ? normalizeOptions(f.options()) : List.of();
      result.add(new FormField(f.key(), label, f.type(), f.required(), options, help));
    }
    return List.copyOf(result);
  }

  /** SELECT 칸의 선택지 — 1~30개, 각 1~50자, 중복 없음. */
  private static List<String> normalizeOptions(List<String> options) {
    if (options == null || options.isEmpty() || options.size() > MAX_OPTIONS) {
      throw new IllegalArgumentException("선택지는 1~30개로 입력해 주세요");
    }
    List<String> result = new ArrayList<>();
    Set<String> seen = new HashSet<>();
    for (String o : options) {
      String v = text(o, true, 1, 50, "선택지는 1~50자로 입력해 주세요");
      if (!seen.add(v)) {
        throw new IllegalArgumentException("선택지가 중복되었습니다: " + v);
      }
      result.add(v);
    }
    return List.copyOf(result);
  }

  /** 기본 결재선 — null 은 조직도 기본, 단계는 0~10개이며 종류가 있고 같은 사용자를 두 번 넣을 수 없다. */
  public static DefaultLine normalizeLine(DefaultLine line) {
    if (line == null) {
      return new DefaultLine(true, List.of());
    }
    List<DefaultLine.Step> steps = line.steps() == null ? List.of() : line.steps();
    if (steps.size() > MAX_STEPS) {
      throw new IllegalArgumentException("결재선 단계는 최대 10개까지 둘 수 있습니다");
    }
    Set<Long> users = new HashSet<>();
    for (DefaultLine.Step s : steps) {
      if (s == null || s.kind() == null) {
        throw new IllegalArgumentException("결재선 단계 종류를 선택해 주세요");
      }
      if (s.userId() == null) {
        throw new IllegalArgumentException("결재선 단계의 사용자를 선택해 주세요");
      }
      if (!users.add(s.userId())) {
        throw new IllegalArgumentException("같은 사용자를 결재선에 두 번 넣을 수 없습니다");
      }
    }
    return new DefaultLine(line.orgApprovers(), List.copyOf(steps));
  }
}
