package com.workplace.calendar.dto;

import com.workplace.global.time.SupportedDateTime;
import com.workplace.global.util.SingleLineTitles;
import com.workplace.global.validation.ShowAs;
import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.OffsetDateTime;
import java.util.List;
import tools.jackson.databind.annotation.JsonDeserialize;

/**
 * 일정 생성/수정 요청. endsAt 은 startsAt 보다 뒤여야 한다.
 *
 * @param description 설명(선택). 10000자 이하 — 목록 응답에도 실리므로 상한을 둔다.
 * @param reminderMinutes 시작 N분 전 리마인더(예: 10·60·1440). null 이면 리마인더 없음(수정 시 기존 리마인더 제거).
 * @param recurrenceRule RFC5545 RRULE 문자열(예: FREQ=WEEKLY). null 이면 「안 보냄」 — 수정 때 기존 반복을 이어 쓰고, 생성
 *     때는 단일(비반복) 일정. 빈 문자열(JSON null 도 여기로 바뀐다, {@link ClearableTextDeserializer})이면 반복 없음(수정 때 반복
 *     끄기, WP-3351).
 * @param attendeeUserIds 초대할 참석자 user_id 목록(주최자 제외). null 허용 — 빈 리스트로 정규화.
 * @param calendarId 소속 캘린더 id. null 이면 서버가 기본 캘린더로 resolve.
 * @param tagIds 이 일정에 붙일 내 태그 id(WP-801) — null 이면 태그를 건드리지 않는다(MCP·AI 등 태그를 모르는 호출자). baseTagIds
 *     없이 빈 목록이면 내 태그를 모두 뗀다. 태그는 시리즈 단위라 반복 일정은 범위와 상관없이 그 시리즈 마스터에 붙는다(「이후 모든 일정」이면 새로 나뉜 시리즈).
 *     상한·판정은 {@code PUT /events/{id}/tags}(EventTagsRequest)와 같다 — 남의 태그 404, 범주를 써 넣을 수 없는 M365 일정
 *     409(일정을 쓰기 전에 확인해 일정도 바뀌지 않는다). M365 일정은 일정을 쓴 뒤 Outlook 범주로 써 넣는다.
 *     <p>수정 때 {@code baseTagIds} 를 함께 보내면 전체 교체가 아니라 그 차이만 반영한다.
 * @param showAs 표시 형식(WP-2928) — free·workingElsewhere·tentative·busy·oof. null 이면 수정 때 기존 값을 유지하고,
 *     생성 때는 NULL(읽을 때 busy)로 저장한다.
 * @param baseTagIds 화면이 고르기를 시작할 때 본 내 태그 id(WP-3527) — 있으면 (tagIds − base) 만 더하고 (base − tagIds) 만
 *     뗀다. 반복 일정은 태그가 시리즈에 하나라, 낡은 폼의 전체 목록으로 바꾸면 그 사이 다른 회차에서 더한 태그가 빠지기 때문이다. null 이면 tagIds 로 전체
 *     교체. 새 일정 생성에서는 보지 않는다.
 */
public record CalendarEventRequest(
    @NotBlank(message = "일정 제목을 입력해 주세요") @Size(max = 200) String title,
    // 상한이 없어 2MB 설명이 저장되고 그 달 목록 응답이 2MB 가 됐다 — 10000자로 둔다(WP-543, 이슈 본문 상한과는 별개).
    @Size(max = 10000, message = "설명은 10000자 이하여야 합니다") String description,
    // 시각은 1900~9999년만 — 0년·확장 연도가 저장돼 되돌아오던 것을 막는다(WP-744).
    @NotNull @SupportedDateTime OffsetDateTime startsAt,
    @NotNull @SupportedDateTime OffsetDateTime endsAt,
    boolean allDay,
    @Size(max = 200) String location,
    @Size(max = 32) String color,
    // 상한 4주(40320분, 구글 캘린더와 같은 한도) — 없으면 몇 년 앞선 리마인더가 저장돼 일정 등록 직후 알림이 나갔다(WP-799).
    @Min(0) @Max(value = 40320, message = "리마인더는 일정 4주 전까지만 설정할 수 있습니다") Integer reminderMinutes,
    // 키 없음(null)과 JSON null("")을 가른다 — 빼고 보낸 수정이 남은 회차를 지우지 않게(WP-3351)
    @Size(max = 500) @JsonDeserialize(using = ClearableTextDeserializer.class)
        String recurrenceRule,
    // 같은 id 를 수만 번 넣으면 요청 하나가 수 초 걸렸다(WP-794).
    @Size(max = 500, message = "참석자는 한 번에 500명까지 초대할 수 있습니다") List<Long> attendeeUserIds,
    Long calendarId,
    @Size(max = 50) List<Long> tagIds,
    // 표시 형식(WP-2928) — 다섯 값만. null 은 「바꾸지 않음」이라 허용한다.
    @Pattern(regexp = ShowAs.PATTERN, message = ShowAs.MESSAGE) String showAs,
    // 고르기 시작할 때 본 태그(WP-3527) — null 은 전체 교체. 여기 있는 태그는 새로 붙지 않으므로 주인 확인을 하지 않는다(tagIds 도 여기 없는 것만
    // 본다).
    // 상한이 tagIds 보다 큰 것은 병합 결과가 50 을 넘으면 다음 저장의 base 가 400 이 되기 때문이다.
    @Size(max = 100) List<Long> baseTagIds) {
  public CalendarEventRequest {
    // 제목은 한 줄로 다듬는다 — 제로폭 문자만 있는 제목이 그대로 저장돼 빈 일정처럼 보였다(WP-671, WP-628 후속). 다듬어 비면 위 검증이 한국어로 거절한다
    title = SingleLineTitles.normalize(title);
    // 반복 규칙 앞뒤 공백은 저장·비교가 어긋나는 원인 — 검증에 넘기기 전에 정리한다(WP-2960)
    recurrenceRule = recurrenceRule == null ? null : recurrenceRule.trim();
  }

  /**
   * 태그 없이 만드는 생성자 — 태그를 보내지 않는 서버 내부 호출자(테스트·AI 확인 카드 등)용. tagIds=null 이라 태그를 건드리지 않는다. JSON 역직렬화는
   * 레코드의 표준 생성자를 쓴다.
   */
  public CalendarEventRequest(
      String title,
      String description,
      OffsetDateTime startsAt,
      OffsetDateTime endsAt,
      boolean allDay,
      String location,
      String color,
      Integer reminderMinutes,
      String recurrenceRule,
      List<Long> attendeeUserIds,
      Long calendarId) {
    this(
        title,
        description,
        startsAt,
        endsAt,
        allDay,
        location,
        color,
        reminderMinutes,
        recurrenceRule,
        attendeeUserIds,
        calendarId,
        null,
        null,
        null);
  }

  /**
   * 표시 형식 없이 만드는 생성자(WP-2928) — 태그는 보내되 showAs 를 모르는 서버 내부 호출자(테스트 등)용. showAs=null 이라 수정 때 표시 형식을
   * 건드리지 않는다.
   */
  public CalendarEventRequest(
      String title,
      String description,
      OffsetDateTime startsAt,
      OffsetDateTime endsAt,
      boolean allDay,
      String location,
      String color,
      Integer reminderMinutes,
      String recurrenceRule,
      List<Long> attendeeUserIds,
      Long calendarId,
      List<Long> tagIds) {
    this(
        title,
        description,
        startsAt,
        endsAt,
        allDay,
        location,
        color,
        reminderMinutes,
        recurrenceRule,
        attendeeUserIds,
        calendarId,
        tagIds,
        null,
        null);
  }

  /** 표시 형식만 바꾼 사본(WP-2928) — 서비스가 반복 일정을 갈라 새 행을 만들 때, 요청에 값이 없으면 원본(마스터)의 표시 형식을 이어 받게 하려고 쓴다. */
  public CalendarEventRequest withShowAs(String newShowAs) {
    return new CalendarEventRequest(
        title,
        description,
        startsAt,
        endsAt,
        allDay,
        location,
        color,
        reminderMinutes,
        recurrenceRule,
        attendeeUserIds,
        calendarId,
        tagIds,
        newShowAs,
        baseTagIds);
  }

  /** 반복 규칙만 바꾼 사본(WP-3351) — 서비스가 대상 일정을 읽은 뒤 「안 보냄」·「끄기」를 실제 규칙으로 풀 때 쓴다. */
  public CalendarEventRequest withRecurrenceRule(String newRule) {
    return new CalendarEventRequest(
        title,
        description,
        startsAt,
        endsAt,
        allDay,
        location,
        color,
        reminderMinutes,
        newRule,
        attendeeUserIds,
        calendarId,
        tagIds,
        showAs,
        baseTagIds);
  }

  /**
   * 표시 형식이 없을 때만 {@code fallback} 으로 채운 값(WP-2928) — 요청에 값이 있으면 this 를 그대로 돌려준다. 새 행을 만드는 쪽(반복 회차
   * 분리·시리즈 분할·로컬→Outlook 전환)이 「안 보낸 요청은 원본의 표시 형식을 이어 받는다」는 규칙을 같은 모양으로 쓰게 한다.
   */
  public CalendarEventRequest withShowAsIfAbsent(String fallback) {
    return showAs != null ? this : withShowAs(fallback);
  }

  /**
   * 태그만 뺀 사본(WP-2155) — tagIds·baseTagIds=null 이라 태그를 건드리지 않는다. 로컬→Outlook 전환에서 태그를 Graph 연결 뒤 따로
   * 쓰려고 쓴다.
   */
  public CalendarEventRequest withoutTags() {
    return new CalendarEventRequest(
        title,
        description,
        startsAt,
        endsAt,
        allDay,
        location,
        color,
        reminderMinutes,
        recurrenceRule,
        attendeeUserIds,
        calendarId,
        null,
        showAs,
        null);
  }

  /** 종료가 시작보다 뒤인지 교차 검증 — 위반 시 400. */
  @AssertTrue(message = "종료 시각은 시작 시각보다 뒤여야 합니다")
  public boolean isValidRange() {
    return startsAt == null || endsAt == null || endsAt.isAfter(startsAt);
  }

  /** null 을 빈 리스트로 정규화 — 서비스 레이어에서 null-safe 순회에 사용. */
  public List<Long> attendeeUserIdsOrEmpty() {
    return attendeeUserIds == null ? List.of() : attendeeUserIds;
  }
}
