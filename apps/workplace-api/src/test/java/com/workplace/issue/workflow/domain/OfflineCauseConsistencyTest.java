package com.workplace.issue.workflow.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeUnresponsive;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * 반응 없음 이벤트의 오프라인 까닭 상수가 판정 규칙 상수와 같은 값인지 지킨다(WP-3035). 왜: 이벤트(WorkflowRunEvents)는 알림 모듈이 읽는 공개
 * 계약이라 규칙 클래스를 가져다 쓰지 못하고 같은 문자열을 따로 들고 있다 — 한쪽만 바뀌면 멈춘 까닭 표시·알림 문구가 조용히 어긋난다.
 */
class OfflineCauseConsistencyTest {

  @Test
  @DisplayName("이벤트의 CAUSE_OFFLINE 은 UnresponsiveRules.OFFLINE 과 같다")
  void causeOfflineMatchesRule() {
    assertThat(WorkflowNodeUnresponsive.CAUSE_OFFLINE).isEqualTo(UnresponsiveRules.OFFLINE);
  }
}
