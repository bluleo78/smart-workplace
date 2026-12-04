package com.workplace.issue.workflow.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * 멈춤 이벤트 종류 → 멈춘 까닭(rule) 매핑({@link WorkflowRunRepository#SUSPEND_RULES})이 Writer 의 멈춤 이벤트 목록과 어긋나지
 * 않는지 확인한다(WP-2362). 왜: Writer 만 고쳐 이벤트 종류가 빠지거나 rule 이 달라지면 목록 「조치 필요」와 상세 배너의 까닭이 서로 달라진다.
 */
class SuspendRulesConsistencyTest {

  @Test
  @DisplayName("매핑 키가 Writer 의 SUSPEND_EVENTS 와 같다")
  void keysMatchWriterEvents() {
    assertThat(WorkflowRunRepository.SUSPEND_RULES.keySet())
        .containsExactlyInAnyOrderElementsOf(WorkflowRunWriter.SUSPEND_EVENTS);
  }

  @Test
  @DisplayName("매핑 값이 UNRESPONSIVE·BLOCKED·FAILED 로 일관되다")
  void rulesMatch() {
    assertThat(WorkflowRunRepository.SUSPEND_RULES)
        .isEqualTo(
            Map.of(
                WorkflowRunWriter.NODE_UNRESPONSIVE, "UNRESPONSIVE",
                WorkflowRunWriter.NODE_BLOCKED, "BLOCKED",
                WorkflowRunWriter.NODE_FAILED, "FAILED"));
  }
}
