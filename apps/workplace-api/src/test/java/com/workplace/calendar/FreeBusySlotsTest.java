package com.workplace.calendar;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.calendar.dto.FreeBusyResponse.BusySlot;
import com.workplace.calendar.service.FreeBusySlots;
import java.time.OffsetDateTime;
import java.util.List;
import org.junit.jupiter.api.Test;

/** free-busy 구간 투영·합치기 순수 함수 단위 테스트(Spring 없음). */
class FreeBusySlotsTest {

  private static OffsetDateTime t(int hour, int minute) {
    return OffsetDateTime.parse(String.format("2026-12-22T%02d:%02d:00Z", hour, minute));
  }

  private static BusySlot slot(int sh, int sm, int eh, int em, String kind) {
    return new BusySlot(t(sh, sm), t(eh, em), kind);
  }

  private static final OffsetDateTime FROM = t(9, 0);
  private static final OffsetDateTime TO = t(18, 0);

  @Test
  void kindOfMapsShowAs() {
    assertThat(FreeBusySlots.kindOf("busy", null)).isEqualTo("BUSY");
    assertThat(FreeBusySlots.kindOf("oof", null)).isEqualTo("BUSY");
    assertThat(FreeBusySlots.kindOf(null, null)).isEqualTo("BUSY");
    assertThat(FreeBusySlots.kindOf("tentative", null)).isEqualTo("TENTATIVE");
    assertThat(FreeBusySlots.kindOf("free", null)).isNull();
    assertThat(FreeBusySlots.kindOf("workingElsewhere", null)).isNull();
  }

  /** 참석 응답이 바쁨 종류를 바꾼다 — 거절은 제외, 미정은 BUSY 를 TENTATIVE 로, 수락은 그대로. */
  @Test
  void kindOfAppliesRsvp() {
    assertThat(FreeBusySlots.kindOf("busy", "DECLINED")).isNull();
    assertThat(FreeBusySlots.kindOf("busy", "TENTATIVE")).isEqualTo("TENTATIVE");
    assertThat(FreeBusySlots.kindOf("oof", "TENTATIVE")).isEqualTo("TENTATIVE");
    assertThat(FreeBusySlots.kindOf("busy", "ACCEPTED")).isEqualTo("BUSY");
    assertThat(FreeBusySlots.kindOf("free", "TENTATIVE")).isNull();
  }

  @Test
  void mergesOverlappingSameKind() {
    List<BusySlot> r =
        FreeBusySlots.merge(
            List.of(slot(10, 0, 11, 0, "BUSY"), slot(10, 30, 12, 0, "BUSY")), FROM, TO);
    assertThat(r).containsExactly(slot(10, 0, 12, 0, "BUSY"));
  }

  @Test
  void mergesTouching() {
    List<BusySlot> r =
        FreeBusySlots.merge(
            List.of(slot(10, 0, 11, 0, "BUSY"), slot(11, 0, 12, 0, "BUSY")), FROM, TO);
    assertThat(r).containsExactly(slot(10, 0, 12, 0, "BUSY"));
  }

  @Test
  void busyWinsOverTentative() {
    List<BusySlot> r =
        FreeBusySlots.merge(
            List.of(slot(9, 0, 12, 0, "TENTATIVE"), slot(10, 0, 11, 0, "BUSY")), FROM, TO);
    assertThat(r)
        .containsExactly(
            slot(9, 0, 10, 0, "TENTATIVE"),
            slot(10, 0, 11, 0, "BUSY"),
            slot(11, 0, 12, 0, "TENTATIVE"));
  }

  @Test
  void clipsToWindow() {
    assertThat(FreeBusySlots.merge(List.of(slot(8, 0, 10, 0, "BUSY")), FROM, TO))
        .containsExactly(slot(9, 0, 10, 0, "BUSY"));
    assertThat(FreeBusySlots.merge(List.of(slot(17, 0, 19, 0, "BUSY")), FROM, TO))
        .containsExactly(slot(17, 0, 18, 0, "BUSY"));
    assertThat(FreeBusySlots.merge(List.of(slot(19, 0, 20, 0, "BUSY")), FROM, TO)).isEmpty();
  }

  @Test
  void dropsZeroLength() {
    assertThat(FreeBusySlots.merge(List.of(slot(10, 0, 10, 0, "BUSY")), FROM, TO)).isEmpty();
  }

  @Test
  void sortedOutput() {
    List<BusySlot> r =
        FreeBusySlots.merge(
            List.of(
                slot(15, 0, 16, 0, "BUSY"),
                slot(11, 0, 12, 0, "TENTATIVE"),
                slot(9, 30, 10, 0, "BUSY")),
            FROM,
            TO);
    assertThat(r)
        .containsExactly(
            slot(9, 30, 10, 0, "BUSY"),
            slot(11, 0, 12, 0, "TENTATIVE"),
            slot(15, 0, 16, 0, "BUSY"));
  }

  @Test
  void tentativeTouchingBusyKeepsBothSlots() {
    List<BusySlot> r =
        FreeBusySlots.merge(
            List.of(slot(10, 0, 11, 0, "TENTATIVE"), slot(11, 0, 12, 0, "BUSY")), FROM, TO);
    assertThat(r).containsExactly(slot(10, 0, 11, 0, "TENTATIVE"), slot(11, 0, 12, 0, "BUSY"));
  }

  @Test
  void busyFullyCoveringTentativeRemovesIt() {
    List<BusySlot> r =
        FreeBusySlots.merge(
            List.of(slot(10, 0, 11, 0, "TENTATIVE"), slot(9, 30, 11, 30, "BUSY")), FROM, TO);
    assertThat(r).containsExactly(slot(9, 30, 11, 30, "BUSY"));
  }

  @Test
  void multipleBusySplitTentativeIntoThreeOrMorePieces() {
    List<BusySlot> r =
        FreeBusySlots.merge(
            List.of(
                slot(10, 0, 14, 0, "TENTATIVE"),
                slot(11, 0, 11, 30, "BUSY"),
                slot(12, 0, 12, 30, "BUSY")),
            FROM,
            TO);
    assertThat(r)
        .containsExactly(
            slot(10, 0, 11, 0, "TENTATIVE"),
            slot(11, 0, 11, 30, "BUSY"),
            slot(11, 30, 12, 0, "TENTATIVE"),
            slot(12, 0, 12, 30, "BUSY"),
            slot(12, 30, 14, 0, "TENTATIVE"));
  }
}
