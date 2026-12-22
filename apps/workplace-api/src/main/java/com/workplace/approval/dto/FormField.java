package com.workplace.approval.dto;

import com.workplace.approval.domain.FieldType;
import java.util.List;

/**
 * 결재 양식의 칸 하나(WP-3189) — approval_form.fields JSONB 배열의 원소 모양. 기본 양식 시드 JSON 과 속성 이름이 같아야 한다.
 *
 * @param key 칸 키(양식 안 유일, 소문자로 시작하는 영문·숫자·밑줄)
 * @param label 화면에 보일 이름
 * @param type 칸 종류
 * @param required 필수 여부
 * @param options SELECT 칸의 선택지(그 밖의 종류는 빈 목록)
 * @param help 도움말(없으면 빈 문자열)
 */
public record FormField(
    String key, String label, FieldType type, boolean required, List<String> options, String help) {

  /** 시드·옛 행·요청에서 빠진 값을 문서화된 모양(options [], help "")으로 맞춘다. */
  public FormField {
    options = options == null ? List.of() : options;
    help = help == null ? "" : help;
  }
}
