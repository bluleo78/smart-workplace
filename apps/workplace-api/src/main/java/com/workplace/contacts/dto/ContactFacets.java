package com.workplace.contacts.dto;

import java.util.List;

/** 외부 연락처 조직·직책 distinct 목록(필터 옵션)과 소속별 인원 수. organizations·organizationCounts 는 소속순 목록과 같은 순서다. */
public record ContactFacets(
    List<String> organizations, List<String> titles, List<OrganizationCount> organizationCounts) {

  /** 소속 하나의 인원 수. 소속 없음(null·공백)은 organization=null 한 항목으로 맨 끝에 온다. */
  public record OrganizationCount(String organization, int count) {}
}
