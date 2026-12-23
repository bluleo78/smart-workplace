package com.workplace.global.util;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** KoreanParticles.direction — 방향 조사 「로/으로」. 웹 lib/utils.ts directionParticle 과 같은 규칙(WP-869). */
class KoreanParticlesTest {

  @Test
  void 받침없음과_ㄹ받침은_로() {
    assertThat(KoreanParticles.direction("완료")).isEqualTo("로");
    assertThat(KoreanParticles.direction("할 일")).isEqualTo("로");
  }

  @Test
  void 그밖의_받침은_으로() {
    assertThat(KoreanParticles.direction("진행 중")).isEqualTo("으로");
    assertThat(KoreanParticles.direction("검토 대기 중")).isEqualTo("으로");
  }

  @Test
  void 한글로_끝나지_않으면_폴백() {
    assertThat(KoreanParticles.direction("QA")).isEqualTo("(으)로");
    assertThat(KoreanParticles.direction("v2")).isEqualTo("(으)로");
    assertThat(KoreanParticles.direction("")).isEqualTo("(으)로");
  }

  /** subject — 주격 조사 「이/가」. 받침으로 고르고 한글로 끝나지 않으면 「이(가)」(WP-3243). */
  @Test
  void 주격조사는_받침으로_이가() {
    assertThat(KoreanParticles.subject("개발팀장")).isEqualTo("이");
    assertThat(KoreanParticles.subject("코디")).isEqualTo("가");
    assertThat(KoreanParticles.subject("AI 개발자03")).isEqualTo("이(가)");
    assertThat(KoreanParticles.subject("")).isEqualTo("이(가)");
  }

  /** topic — 주제 조사 「은/는」. 받침으로 고르고 한글로 끝나지 않으면 「은(는)」(WP-2179). */
  @Test
  void 주제조사는_받침으로_은는() {
    assertThat(KoreanParticles.topic("기획봇")).isEqualTo("은");
    assertThat(KoreanParticles.topic("코디")).isEqualTo("는");
    assertThat(KoreanParticles.topic("AI 개발자03")).isEqualTo("은(는)");
    assertThat(KoreanParticles.topic("")).isEqualTo("은(는)");
  }
}
