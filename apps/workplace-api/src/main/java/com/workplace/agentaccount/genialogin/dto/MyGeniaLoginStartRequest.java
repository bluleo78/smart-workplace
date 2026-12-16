package com.workplace.agentaccount.genialogin.dto;

import com.fasterxml.jackson.annotation.JsonAnySetter;
import tools.jackson.databind.JsonNode;

/**
 * 개인 비서 Gen:iA 로그인 시작 요청(WP-2174) — 본문은 언제나 비어 있다({}). accountId·label 은 개인 비서 시작에 넣을 수 없다: 넣으면 그대로
 * 두면 한 구성원이 자기 시작 요청으로 관리자용 agent_account 를 무권한으로 교체할 수 있어(다시 로그인 흐름이 열려) 모조리 400 으로 막는다.
 *
 * <p>모르는 키는 조용히 버리지 않고 거기서 끊는다 — 앱 공통은 FAIL_ON_UNKNOWN_PROPERTIES 가 꺼져 있어({@code
 * HttpBootDefaultsIntegrationTest}) 아무소리 없이 무시되면 이 방어가 뚫린다. 요청 본문에 들어온 값은 클라이언트 것이므로 메시지에 그대로 써도
 * 된다.
 */
public class MyGeniaLoginStartRequest {

  /** 본문에 필드가 하나라도 있으면 거절한다 — 서비스까지 못 가게(외부 HTTP 호출·DB 변경 없음). */
  @JsonAnySetter
  public void rejectAnyField(String name, JsonNode value) {
    throw new IllegalArgumentException("시작 요청 본문은 비어 있어야 합니다");
  }
}
