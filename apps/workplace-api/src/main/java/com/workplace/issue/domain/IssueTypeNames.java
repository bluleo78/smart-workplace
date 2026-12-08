package com.workplace.issue.domain;

import java.util.List;
import java.util.Map;

/**
 * 시스템 이슈 유형의 이름 표(WP-2182 코드 리뷰 수정) — 저장 코드(BUG)와 화면 이름(버그)의 대응과, 유형 하나가 불리는 이름들.
 *
 * <p>왜 따로 두나: 유형 서비스(이름 겹침 검사·필터 키)와 워크플로우 도메인(시작 겹침 판정·어휘 읽기)이 같은 별칭 규칙을 써야 한다. 표를 Spring
 * 서비스({@code IssueTypeService}) 안에 두면 DB 없는 순수 도메인 함수({@code StartOverlap})가 서비스를 import 해야 해서, 상태
 * 없는 이 작은 유틸로 꺼냈다. 동작은 옮기기 전과 같다.
 */
public final class IssueTypeNames {

  private IssueTypeNames() {}

  /**
   * 시스템 유형 코드 → 화면 이름(웹 {@code lib/issueTypeLabels.ts} 와 같은 표). 유형 고르기·필터는 시스템 유형을 이 이름으로 그리므로, 새
   * 유형 이름이 코드나 이 이름과 겹치면 같은 「버그」가 두 번 보였다(WP-614).
   */
  public static final Map<String, String> SYSTEM_TYPE_LABELS =
      Map.of(
          "TASK", "태스크",
          "BUG", "버그",
          "STORY", "스토리",
          "CHORE", "기타",
          "SUBTASK", "하위 태스크",
          "EPIC", "에픽",
          "INITIATIVE", "이니셔티브");

  /**
   * 유형 하나가 불리는 이름들 — 저장 이름, 시스템 유형이면 화면 이름(「버그」)까지(WP-2182). 워크플로우 YAML 은 사람이 화면에서 본 이름으로 적으므로 시작
   * 단계 유형 조건·트리거 어휘 검사가 저장 코드(BUG)와 화면 이름 둘 다로 비교하게 한다.
   *
   * @param storedName 유형 테이블의 이름(시스템 유형은 코드)
   */
  public static List<String> namesOf(String storedName) {
    String label = SYSTEM_TYPE_LABELS.get(storedName);
    return label == null ? List.of(storedName) : List.of(storedName, label);
  }
}
