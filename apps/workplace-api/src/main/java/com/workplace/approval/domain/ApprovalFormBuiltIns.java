package com.workplace.approval.domain;

import java.util.List;

/**
 * 결재 기본 양식(WP-3189) — 모든 워크스페이스가 같은 5개를 코드 키로 가진다. 칸 정의 JSON 의 원본이다.
 *
 * <p>이 목록은 두 곳이 같은 값으로 쓴다 — V416 마이그레이션(기존 워크스페이스)과 {@code
 * PlatformTenantRepository.insertBuiltInApprovalForms}(새 워크스페이스). 한쪽만 바꾸면 기존·신규 워크스페이스가 어긋나므로
 * {@code ApprovalFormSeedTest} 가 둘을 대조한다.
 */
public final class ApprovalFormBuiltIns {

  private ApprovalFormBuiltIns() {}

  /**
   * 기본 양식 한 줄.
   *
   * @param code 코드 키(워크스페이스 안 유일, approval_form.built_in_code)
   * @param name 양식 이름
   * @param description 양식 설명
   * @param bodyTemplate 본문 기본 글
   * @param fieldsJson 칸 정의 JSON 배열 — {@code [{key,label,type,required,options}]}
   * @param sortOrder 정렬값
   */
  public record BuiltIn(
      String code,
      String name,
      String description,
      String bodyTemplate,
      String fieldsJson,
      int sortOrder) {}

  // V416 마이그레이션 시드와 값이 항상 같아야 한다(ApprovalFormSeedTest 가 대조).
  /** 기본 양식 전체 — 정렬값 순. */
  public static final List<BuiltIn> ALL =
      List.of(
          new BuiltIn("DRAFT", "기안서", "일반 업무 기안", "1. 목적\n\n2. 내용\n\n3. 기타\n", "[]", 1),
          new BuiltIn(
              "LEAVE",
              "휴가 신청서",
              "휴가·반차·경조사 신청",
              "",
              "[{\"key\":\"leave_type\",\"label\":\"휴가 종류\",\"type\":\"SELECT\",\"required\":true,\"options\":[\"연차\",\"반차(오전)\",\"반차(오후)\",\"병가\",\"경조사\",\"기타\"]},{\"key\":\"period\",\"label\":\"기간\",\"type\":\"DATE_RANGE\",\"required\":true},{\"key\":\"reason\",\"label\":\"사유\",\"type\":\"TEXTAREA\",\"required\":true},{\"key\":\"contact\",\"label\":\"비상 연락처\",\"type\":\"TEXT\",\"required\":false}]",
              2),
          new BuiltIn(
              "EXPENSE",
              "지출 결의서",
              "업무 지출 결의",
              "",
              "[{\"key\":\"spent_on\",\"label\":\"지출일\",\"type\":\"DATE\",\"required\":true},{\"key\":\"amount\",\"label\":\"금액\",\"type\":\"MONEY\",\"required\":true},{\"key\":\"category\",\"label\":\"항목\",\"type\":\"SELECT\",\"required\":true,\"options\":[\"식대\",\"교통비\",\"소모품\",\"접대비\",\"교육비\",\"기타\"]},{\"key\":\"purpose\",\"label\":\"용도\",\"type\":\"TEXTAREA\",\"required\":true}]",
              3),
          new BuiltIn(
              "PURCHASE",
              "구매 요청서",
              "물품·서비스 구매 요청",
              "",
              "[{\"key\":\"item\",\"label\":\"품목\",\"type\":\"TEXT\",\"required\":true},{\"key\":\"quantity\",\"label\":\"수량\",\"type\":\"NUMBER\",\"required\":true},{\"key\":\"amount\",\"label\":\"금액\",\"type\":\"MONEY\",\"required\":true},{\"key\":\"needed_by\",\"label\":\"필요한 날\",\"type\":\"DATE\",\"required\":false},{\"key\":\"reason\",\"label\":\"사유\",\"type\":\"TEXTAREA\",\"required\":true}]",
              4),
          new BuiltIn(
              "TRIP",
              "출장 신청서",
              "출장 신청",
              "",
              "[{\"key\":\"destination\",\"label\":\"출장지\",\"type\":\"TEXT\",\"required\":true},{\"key\":\"period\",\"label\":\"기간\",\"type\":\"DATE_RANGE\",\"required\":true},{\"key\":\"purpose\",\"label\":\"목적\",\"type\":\"TEXTAREA\",\"required\":true},{\"key\":\"companions\",\"label\":\"동행자\",\"type\":\"USER\",\"required\":false},{\"key\":\"budget\",\"label\":\"예상 경비\",\"type\":\"MONEY\",\"required\":false}]",
              5));
}
