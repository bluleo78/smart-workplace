package com.workplace.approval;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.approval.domain.FieldType;
import com.workplace.approval.dto.DefaultLine;
import com.workplace.approval.dto.FormField;
import com.workplace.approval.repository.ApprovalFormRepository;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3197 AI(AGENT) 신원의 결재 문서 API — MCP 결재 도구가 기대는 동작(임시 저장·상신·회수, 결재선에는 못 듦, 관련 없는 문서는 못 봄)을 고정한다.
 */
@Transactional
class ApprovalDocumentAgentApiTest extends IntegrationTestBase {

  private static final String DOCS = "/api/v1/approval/documents";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ApprovalFormRepository formRepository;

  private long human;
  private long approver;
  private long agent;
  private long formId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    human = member();
    approver = member();
    agent = agentMember();
    formId =
        formRepository
            .insert(
                human,
                "AI 기안 양식",
                "",
                "",
                List.of(new FormField("memo", "메모", FieldType.TEXT, true, List.of(), "")),
                new DefaultLine(true, List.of()),
                true,
                99)
            .id();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void AI_가_임시_저장하고_상신하고_회수한다() throws Exception {
    JsonNode created =
        json(
            call(post(DOCS).content(body(step("APPROVAL", approver))), agent)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.status").value("DRAFT"))
                .andExpect(jsonPath("$.drafterId").value(agent)));
    long id = created.get("id").asLong();

    JsonNode submitted =
        json(
            call(post(DOCS + "/" + id + "/submit").content(version(created)), agent)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("IN_PROGRESS"))
                .andExpect(jsonPath("$.drafterId").value(agent)));

    // MCP 목록 도구가 쓰는 「내 진행 중」 함에 방금 상신한 문서가 보인다.
    JsonNode page = json(call(get(DOCS + "?box=MY_IN_PROGRESS"), agent).andExpect(status().isOk()));
    assertThat(page.get("items")).extracting(item -> item.get("id").asLong()).containsExactly(id);

    call(post(DOCS + "/" + id + "/withdraw").content(version(submitted)), agent)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("WITHDRAWN"));
  }

  @Test
  void AI_를_결재선에_넣은_임시_저장은_400() throws Exception {
    // 멤버십·역할까지 갖춘 AI — 거절 사유가 「소속이 아님」이 아니라 「AI 임」이 되게 한다.
    long lineAgent = agentMember();
    String withAgent = body(step("APPROVAL", lineAgent));
    String message = "결재선에 넣을 수 없는 사용자입니다: " + lineAgent;

    call(post(DOCS).content(withAgent), human)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(message));
    call(post(DOCS).content(withAgent), agent)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(message));
  }

  @Test
  void AI_도_관련_없는_문서는_404() throws Exception {
    long draft = create(human);
    long inProgress = create(human);
    call(post(DOCS + "/" + inProgress + "/submit").content("{\"version\":0}"), human)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("IN_PROGRESS"));
    // 문서는 있고 기안자에게는 보인다 — 아래 404 가 「없는 문서」 때문이 아니다.
    call(get(DOCS + "/" + draft), human).andExpect(status().isOk());
    call(get(DOCS + "/" + inProgress), human).andExpect(status().isOk());

    call(get(DOCS + "/" + draft), agent).andExpect(status().isNotFound());
    call(get(DOCS + "/" + inProgress), agent).andExpect(status().isNotFound());
  }

  private long member() {
    long id = TestFixtures.createHuman(dsl);
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /** 현재 테넌트에 소속되고 AGENT 역할을 가진 AI. */
  private long agentMember() {
    long id = TestFixtures.createAgentNoToken(dsl);
    TestFixtures.activeMemberOfCurrentTenant(dsl, id);
    TestFixtures.grantRole(dsl, id, "AGENT");
    return id;
  }

  /** 결재자 한 명을 둔 임시 저장을 만들고 id 를 돌려준다. */
  private long create(long caller) throws Exception {
    return json(call(post(DOCS).content(body(step("APPROVAL", approver))), caller)
            .andExpect(status().isCreated()))
        .get("id")
        .asLong();
  }

  private String body(Map<String, Object> step) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("formId", formId);
    m.put("title", "제목");
    m.put("body", "본문");
    m.put("fieldValues", Map.of("memo", "메모값"));
    m.put("urgent", false);
    m.put("line", List.of(step));
    return om.writeValueAsString(m);
  }

  private static Map<String, Object> step(String kind, long userId) {
    return Map.of("kind", kind, "userId", userId);
  }

  /** 직전 응답의 version 을 그대로 실은 처리 요청 본문. */
  private String version(JsonNode document) {
    return om.writeValueAsString(Map.of("version", document.get("version").asInt()));
  }

  private ResultActions call(MockHttpServletRequestBuilder req, long caller) throws Exception {
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L))
        .contentType(MediaType.APPLICATION_JSON);
    ResultActions r = mvc.perform(req);
    TenantContext.set(1L);
    return r;
  }

  private JsonNode json(ResultActions r) throws Exception {
    return om.readTree(r.andReturn().getResponse().getContentAsString());
  }
}
