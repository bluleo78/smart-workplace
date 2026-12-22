package com.workplace.calendar.service;

import com.workplace.calendar.dto.FreeBusyResponse.BusySlot;
import com.workplace.global.validation.ShowAs;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * 일정 구간을 free-busy 응답용 바쁜 구간으로 투영·합치는 순수 함수 모음.
 *
 * <p>같은 미팅이 Outlook 사본·Works 초대 사본으로 겹쳐 있어도 구간이 한 번만 나오게 겹침을 합치고, 확정(BUSY)과 미정(TENTATIVE)이 겹치면 BUSY
 * 만 남긴다.
 */
public final class FreeBusySlots {

  public static final String BUSY = "BUSY";
  public static final String TENTATIVE = "TENTATIVE";

  /** 참석 응답 「거절」 — 그 사람에게는 바쁨이 아니다. */
  private static final String RSVP_DECLINED = "DECLINED";

  /** 참석 응답 「미정」 — BUSY 를 TENTATIVE 로 낮춘다. */
  private static final String RSVP_TENTATIVE = "TENTATIVE";

  private FreeBusySlots() {}

  /**
   * 일정 한 건이 그 사람에게 어떤 바쁨인지 정한다 — 바쁨 규칙을 이 한 곳에 모은다.
   *
   * <ul>
   *   <li>그 사람이 거절(DECLINED)했으면 null(제외).
   *   <li>표시 형식: busy·oof·null → BUSY, tentative → TENTATIVE, 그 밖(free·workingElsewhere)은 null.
   *       null 을 busy 로 읽는 것은 저장 NULL 호환 규칙({@link ShowAs#orDefault})과 같다.
   *   <li>그 사람이 「미정」으로 답했으면 주최자의 표시 형식이 바쁨이어도 TENTATIVE — 본인의 답이 본인의 바쁨을 더 정확히 말한다.
   * </ul>
   *
   * @param rsvpStatus 그 사람의 참석 응답(주인이면 null 일 수 있다)
   */
  public static String kindOf(String showAs, String rsvpStatus) {
    if (RSVP_DECLINED.equals(rsvpStatus)) {
      return null;
    }
    String kind =
        switch (ShowAs.orDefault(showAs)) {
          case ShowAs.BUSY, ShowAs.OOF -> BUSY;
          case ShowAs.TENTATIVE -> TENTATIVE;
          default -> null;
        };
    return BUSY.equals(kind) && RSVP_TENTATIVE.equals(rsvpStatus) ? TENTATIVE : kind;
  }

  /**
   * 원시 구간을 [from,to) 로 자르고 시작순·비겹침으로 합친다. 같은 kind 의 겹침·맞닿음은 하나로, BUSY 와 겹친 TENTATIVE 부분은 잘라 낸다. 길이
   * 0 구간은 버린다.
   */
  public static List<BusySlot> merge(List<BusySlot> raw, OffsetDateTime from, OffsetDateTime to) {
    List<BusySlot> busy = mergeKind(raw, BUSY, from, to);
    List<BusySlot> tentative = new ArrayList<>();
    for (BusySlot t : mergeKind(raw, TENTATIVE, from, to)) {
      tentative.addAll(subtract(t, busy));
    }
    List<BusySlot> result = new ArrayList<>(busy);
    result.addAll(tentative);
    result.sort(Comparator.comparing(BusySlot::start));
    return result;
  }

  /** 한 kind 의 구간만 골라 창으로 자르고 정렬한 뒤 겹침·맞닿음을 합친다. */
  private static List<BusySlot> mergeKind(
      List<BusySlot> raw, String kind, OffsetDateTime from, OffsetDateTime to) {
    List<BusySlot> clipped = new ArrayList<>();
    for (BusySlot s : raw) {
      if (!kind.equals(s.kind())) {
        continue;
      }
      OffsetDateTime start = s.start().isBefore(from) ? from : s.start();
      OffsetDateTime end = s.end().isAfter(to) ? to : s.end();
      if (start.isBefore(end)) {
        clipped.add(new BusySlot(start, end, kind));
      }
    }
    clipped.sort(Comparator.comparing(BusySlot::start));
    List<BusySlot> merged = new ArrayList<>();
    for (BusySlot s : clipped) {
      int last = merged.size() - 1;
      if (last >= 0 && !s.start().isAfter(merged.get(last).end())) {
        BusySlot prev = merged.get(last);
        OffsetDateTime end = s.end().isAfter(prev.end()) ? s.end() : prev.end();
        merged.set(last, new BusySlot(prev.start(), end, kind));
      } else {
        merged.add(s);
      }
    }
    return merged;
  }

  /** TENTATIVE 구간에서 (정렬·비겹침인) BUSY 구간들을 빼고 남은 조각을 돌려준다. */
  private static List<BusySlot> subtract(BusySlot t, List<BusySlot> busy) {
    List<BusySlot> pieces = new ArrayList<>();
    OffsetDateTime cursor = t.start();
    for (BusySlot b : busy) {
      if (!b.end().isAfter(cursor)) {
        continue;
      }
      if (!b.start().isBefore(t.end())) {
        break;
      }
      if (b.start().isAfter(cursor)) {
        pieces.add(new BusySlot(cursor, b.start(), TENTATIVE));
      }
      cursor = b.end();
    }
    if (cursor.isBefore(t.end())) {
      pieces.add(new BusySlot(cursor, t.end(), TENTATIVE));
    }
    return pieces;
  }
}
