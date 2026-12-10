package com.workplace.airun.dto;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;
import org.junit.jupiter.api.Test;

/** WP-2634: 메일 대상 처리 기록은 저장 전에 제목(label)·모델 원문(detail)을 버린다 — 순수 단위 테스트. */
class AiRunRecordTest {

  private static AiRunRecord record(
      String targetType, String label, String errorReason, String errorDetail) {
    return record("MAIL_ANALYZE", targetType, label, errorReason, errorDetail);
  }

  private static AiRunRecord record(
      String kind, String targetType, String label, String errorReason, String errorDetail) {
    return new AiRunRecord(
        UUID.randomUUID(),
        1L,
        kind,
        targetType,
        "42",
        label,
        "AUTO",
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        "FAILED",
        errorReason,
        errorDetail,
        null);
  }

  @Test
  void truncated_mailTarget_dropsLabel() {
    AiRunRecord r = record("MAIL_MESSAGE", "배포 일정 확인", null, null).truncated();
    assertThat(r.targetLabel()).isNull();
    assertThat(r.targetType()).isEqualTo("MAIL_MESSAGE");
    assertThat(r.targetId()).isEqualTo("42");
  }

  @Test
  void truncated_mailTarget_modelOutputInvalid_replacesDetail() {
    AiRunRecord r =
        record("MAIL_MESSAGE", null, "model_output_invalid", "...원문 배포 일정...").truncated();
    assertThat(r.errorDetail()).isEqualTo(AiRunRecord.MAIL_DETAIL_OMITTED);
  }

  @Test
  void truncated_mailTarget_modelOutputInvalid_nullDetailStaysNull() {
    AiRunRecord r = record("MAIL_MESSAGE", null, "model_output_invalid", null).truncated();
    assertThat(r.errorDetail()).isNull();
  }

  @Test
  void truncated_mailTarget_otherReason_omitsDetail() {
    AiRunRecord r = record("MAIL_MESSAGE", null, "provider_limit", "한도 초과").truncated();
    assertThat(r.errorDetail()).isEqualTo(AiRunRecord.MAIL_DETAIL_OMITTED);
    assertThat(r.errorReason()).isEqualTo("provider_limit");
  }

  @Test
  void truncated_mailKindWithoutTarget_modelOutputInvalid_replacesDetail() {
    AiRunRecord r =
        record("MAIL_REPLY_DRAFT", null, null, "model_output_invalid", "원문 배포 일정").truncated();
    assertThat(r.errorDetail()).isEqualTo(AiRunRecord.MAIL_DETAIL_OMITTED);
  }

  @Test
  void truncated_mailKind_rawMarkerWithOtherReason_replacesDetail() {
    AiRunRecord r =
        record(
                "MAIL_CLASSIFY_BATCH",
                null,
                null,
                "client_closed",
                "연결 종료\n[원문 앞부분 10자 중 10자, 텍스트 조각 1개]\n배포 일정 확인")
            .truncated();
    assertThat(r.errorDetail()).isEqualTo(AiRunRecord.MAIL_DETAIL_OMITTED);
  }

  @Test
  void truncated_mailKind_otherReasonWithoutMarker_omitsDetail() {
    // 예외 메시지에 답장 본문이 섞일 수 있어 사유가 달라도 상세는 남기지 않는다(WP-2634 리뷰).
    AiRunRecord r =
        record("MAIL_REPLY_DRAFT", null, null, "parse_error", "답장 본문: 안녕하세요").truncated();
    assertThat(r.errorDetail()).isEqualTo(AiRunRecord.MAIL_DETAIL_OMITTED);
  }

  @Test
  void truncated_nonMailKind_modelOutputInvalid_keepsDetail() {
    AiRunRecord r =
        record("ISSUE_SUMMARY", null, null, "model_output_invalid", "이슈 원문").truncated();
    assertThat(r.errorDetail()).isEqualTo("이슈 원문");
  }

  @Test
  void truncated_issueTarget_keepsLabelAndDetail() {
    AiRunRecord r =
        record("ISSUE_SUMMARY", "ISSUE", "WP-1 제목", "model_output_invalid", "이슈 원문").truncated();
    assertThat(r.targetLabel()).isEqualTo("WP-1 제목");
    assertThat(r.errorDetail()).isEqualTo("이슈 원문");
  }
}
