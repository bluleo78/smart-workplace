package com.workplace.issue.workflow;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.workflow.domain.WorkflowModel.ScheduledIssueTemplate;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/** 일정 제목 틀 → 정규식 변환(WP-2514) 단위 테스트 — DB 없이 Java Pattern 으로 뜻을 확인한다. */
class ScheduledIssueTemplateTitlePatternTest {

  /** 틀을 정규식으로 바꿔 Pattern 으로 컴파일한다(자리 표시가 없으면 실패). */
  private static Pattern compile(String template) {
    Optional<String> p = ScheduledIssueTemplate.titlePattern(template);
    assertThat(p).isPresent();
    return Pattern.compile(p.get());
  }

  @Test
  void placeholdersBecomeDigitPatterns() {
    Pattern p = compile("점검 #번호 (날짜)");
    Matcher m = p.matcher("점검 #5 (2026-12-01)");
    assertThat(m.matches()).isTrue();
    assertThat(m.group(1)).isEqualTo("5");
    assertThat(p.matcher("점검 #5 (2026-12-01) 재시도").matches()).isFalse();
    assertThat(p.matcher("점검 #x (2026-12-01)").matches()).isFalse();
    assertThat(p.matcher("점검 #5 (날짜)").matches()).isFalse();
  }

  @Test
  void nfdTemplateMatchesNfcTitle() {
    String nfdTemplate =
        java.text.Normalizer.normalize("점검 #번호 (날짜)", java.text.Normalizer.Form.NFD);
    assertThat(nfdTemplate).isNotEqualTo("점검 #번호 (날짜)");
    Matcher m = compile(nfdTemplate).matcher("점검 #5 (2026-12-01)");
    assertThat(m.matches()).isTrue();
    assertThat(m.group(1)).isEqualTo("5");
  }

  @Test
  void metaCharactersAreLiteral() {
    Pattern p = compile("a.b [#번호]+");
    assertThat(p.matcher("a.b [#7]+").matches()).isTrue();
    assertThat(p.matcher("aXb [#7]+").matches()).isFalse();
  }

  @Test
  void parenthesesAreLiteral() {
    Pattern p = compile("점검 (#번호)");
    assertThat(p.matcher("점검 (#4)").matches()).isTrue();
    assertThat(p.matcher("점검 #4").matches()).isFalse();
  }

  @Test
  void onlyFirstSeqCaptured() {
    Matcher m = compile("#번호 / #번호").matcher("#3 / #9");
    assertThat(m.matches()).isTrue();
    assertThat(m.group(1)).isEqualTo("3");
  }

  @Test
  void noSeqPlaceholderIsEmpty() {
    assertThat(ScheduledIssueTemplate.titlePattern("정기 작업 (날짜)")).isEmpty();
    assertThat(ScheduledIssueTemplate.titlePattern("")).isEmpty();
    assertThat(ScheduledIssueTemplate.titlePattern(null)).isEmpty();
  }

  @Test
  void trimsTemplate() {
    assertThat(compile("  점검 #번호  ").matcher("점검 #1").matches()).isTrue();
  }
}
