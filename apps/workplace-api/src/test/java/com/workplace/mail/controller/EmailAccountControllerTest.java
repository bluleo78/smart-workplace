package com.workplace.mail.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.auth.repository.AgentApiKeyRepository;
import com.workplace.auth.repository.UserApiTokenRepository;
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.mail.dto.ConnectionTestResult;
import com.workplace.mail.dto.EmailAccountListItem;
import com.workplace.mail.dto.EmailAccountRequest;
import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.dto.MailProvider;
import com.workplace.mail.dto.MailSecurity;
import com.workplace.mail.exception.EmailAccountNotFoundException;
import com.workplace.mail.exception.MailConnectionException;
import com.workplace.mail.service.EmailAccountService;
import com.workplace.permission.service.PermissionService;
import com.workplace.support.PermissionMocks;
import com.workplace.support.WebMvcSliceTestBase;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.repository.UserRepository;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

/** EmailAccountController 라우팅·인증·연결실패 응답 테스트. 서비스는 Mockito. */
@SuppressWarnings("null")
class EmailAccountControllerTest extends WebMvcSliceTestBase {

  @Autowired MockMvc mockMvc;
  @Autowired ObjectMapper objectMapper;

  @Autowired EmailAccountService service;
  @Autowired JwtTokenProvider jwt;
  @Autowired JwtProperties jwtProps;
  @Autowired PermissionService permissionService;

  /** WP-420: JWT tenant 경로가 기존 getUserPermissions 스텁을 따르게 한다(PermissionMocks 참고). */
  @BeforeEach
  void mirrorActiveMemberPermissions() {
    PermissionMocks.mirrorActiveMember(permissionService);
  }

  @Autowired MembershipRepository membershipRepository;

  @Autowired AgentApiKeyRepository agentApiKeyRepository;
  @Autowired UserApiTokenRepository userApiTokenRepository;
  @Autowired UserRepository userRepository;

  @BeforeEach
  void auth() {
    when(jwt.validateAccessToken("v")).thenReturn(true);
    when(jwt.getUserIdFromToken("v")).thenReturn(1L);
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of("project:read"));
  }

  private EmailAccountResponse sampleResponse() {
    return new EmailAccountResponse(
        10L,
        "box@test.local",
        "박스",
        "imap.x.com",
        993,
        MailSecurity.SSL_TLS,
        "box@test.local",
        "smtp.x.com",
        587,
        MailSecurity.STARTTLS,
        "box@test.local",
        Instant.now(),
        Instant.now(),
        Instant.now(),
        false,
        null,
        MailProvider.IMAP,
        "WORK");
  }

  private EmailAccountRequest sampleRequest() {
    return new EmailAccountRequest(
        "box@test.local",
        "박스",
        "imap.x.com",
        993,
        MailSecurity.SSL_TLS,
        "box@test.local",
        "smtp.x.com",
        587,
        MailSecurity.STARTTLS,
        "box@test.local",
        "pw",
        false);
  }

  @Test
  void list_returnsCallerScoped() throws Exception {
    when(service.list(1L)).thenReturn(List.of(new EmailAccountListItem(sampleResponse(), false)));
    mockMvc
        .perform(get("/api/v1/mail/accounts").header("Authorization", "Bearer v"))
        .andExpect(status().isOk())
        // WP-1674: 계정 필드는 펼친 그대로, 분류 활성 여부만 늘어난다.
        .andExpect(jsonPath("$[0].id").value(10))
        .andExpect(jsonPath("$[0].emailAddress").value("box@test.local"))
        .andExpect(jsonPath("$[0].classificationActive").value(false))
        // WP-1740: 새 메일 알림 범위가 목록 JSON 에 실린다.
        .andExpect(jsonPath("$[0].notifyMode").value("WORK"))
        .andExpect(jsonPath("$[0].account").doesNotExist())
        .andExpect(jsonPath("$[0].password").doesNotExist())
        .andExpect(jsonPath("$[0].encryptedPassword").doesNotExist());
    verify(service).list(1L);
  }

  @Test
  void create_returns201() throws Exception {
    when(service.create(eq(1L), any())).thenReturn(sampleResponse());
    mockMvc
        .perform(
            post("/api/v1/mail/accounts")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(sampleRequest())))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.id").value(10));
  }

  @Test
  void create_validationError_returns400() throws Exception {
    EmailAccountRequest invalid =
        new EmailAccountRequest(
            "",
            "박스",
            "imap.x.com",
            993,
            MailSecurity.SSL_TLS,
            "box@test.local",
            "smtp.x.com",
            587,
            MailSecurity.STARTTLS,
            "box@test.local",
            "pw",
            false);
    mockMvc
        .perform(
            post("/api/v1/mail/accounts")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(invalid)))
        .andExpect(status().isBadRequest());
  }

  @Test
  void create_connectionFailure_returns400WithResult() throws Exception {
    when(service.create(eq(1L), any()))
        .thenThrow(
            new MailConnectionException(
                new ConnectionTestResult(false, "인증 실패 — 사용자명 또는 비밀번호를 확인하세요", true, null)));
    mockMvc
        .perform(
            post("/api/v1/mail/accounts")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(sampleRequest())))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.imapOk").value(false))
        .andExpect(jsonPath("$.imapError").value("인증 실패 — 사용자명 또는 비밀번호를 확인하세요"))
        .andExpect(jsonPath("$.smtpOk").value(true));
  }

  @Test
  void test_returnsConnectionResult() throws Exception {
    when(service.test(any())).thenReturn(new ConnectionTestResult(true, null, true, null));
    mockMvc
        .perform(
            post("/api/v1/mail/accounts/test")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(sampleRequest())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.imapOk").value(true))
        .andExpect(jsonPath("$.smtpOk").value(true));
  }

  /** 수정 창은 aiEnabled 를 보내지 않는다 — 키가 없어도 400 이 아니라 null 로 서비스에 넘어가야 한다(WP-3372). */
  @Test
  void update_withoutAiEnabled_passesNull() throws Exception {
    when(service.update(eq(1L), eq(10L), any())).thenReturn(sampleResponse());
    String body =
        """
        {"emailAddress":"box@test.local","displayName":"박스",
         "imapHost":"imap.x.com","imapPort":993,"imapSecurity":"SSL_TLS",
         "imapUsername":"box@test.local",
         "smtpHost":"smtp.x.com","smtpPort":587,"smtpSecurity":"STARTTLS",
         "smtpUsername":"box@test.local","password":""}
        """;
    mockMvc
        .perform(
            put("/api/v1/mail/accounts/10")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isOk());
    ArgumentCaptor<EmailAccountRequest> captor = ArgumentCaptor.forClass(EmailAccountRequest.class);
    verify(service).update(eq(1L), eq(10L), captor.capture());
    assertThat(captor.getValue().aiEnabled()).isNull();
  }

  @Test
  void testExisting_returnsConnectionResult() throws Exception {
    when(service.test(eq(1L), eq(10L), any()))
        .thenReturn(new ConnectionTestResult(true, null, true, null));
    mockMvc
        .perform(
            post("/api/v1/mail/accounts/10/test")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(sampleRequest())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.imapOk").value(true))
        .andExpect(jsonPath("$.smtpOk").value(true));
    verify(service).test(eq(1L), eq(10L), any());
  }

  @Test
  void testExisting_blankPassword_passesValidationAndReturns200() throws Exception {
    // #448 실제 시나리오: 수정 폼은 비밀번호를 비워 보낸다. @Valid 가 빈 비밀번호를 거부하지 않고
    // 서비스(저장값 폴백)로 위임되어야 200 이어야 한다.
    EmailAccountRequest blankPw =
        new EmailAccountRequest(
            "box@test.local",
            "박스",
            "imap.x.com",
            993,
            MailSecurity.SSL_TLS,
            "box@test.local",
            "smtp.x.com",
            587,
            MailSecurity.STARTTLS,
            "box@test.local",
            "",
            false);
    when(service.test(eq(1L), eq(10L), any()))
        .thenReturn(new ConnectionTestResult(true, null, true, null));
    mockMvc
        .perform(
            post("/api/v1/mail/accounts/10/test")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(blankPw)))
        .andExpect(status().isOk());
  }

  @Test
  void testExisting_notFound_returns404() throws Exception {
    when(service.test(eq(1L), eq(999L), any())).thenThrow(new EmailAccountNotFoundException(999L));
    mockMvc
        .perform(
            post("/api/v1/mail/accounts/999/test")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(sampleRequest())))
        .andExpect(status().isNotFound());
  }

  @Test
  void delete_returns204() throws Exception {
    mockMvc
        .perform(delete("/api/v1/mail/accounts/10").header("Authorization", "Bearer v"))
        .andExpect(status().isNoContent());
    verify(service).delete(eq(1L), eq(10L));
  }

  /**
   * #119 — @ResponseStatus(404) 만 선언한 EmailAccountNotFoundException 이 GlobalExceptionHandler 의
   * catch-all 에 삼켜져 500 으로 응답되던 회귀를 막는다. 존재하지 않거나 본인 소유가 아닌 계정 삭제 시 404 여야 한다.
   */
  @Test
  void delete_notFound_returns404() throws Exception {
    doThrow(new EmailAccountNotFoundException(999L)).when(service).delete(eq(1L), eq(999L));
    mockMvc
        .perform(delete("/api/v1/mail/accounts/999").header("Authorization", "Bearer v"))
        .andExpect(status().isNotFound());
  }

  /** WP-1740 — 유효한 범위 값이면 204 로 응답하고 서비스에 (본인, 계정 id, 값)을 넘긴다. */
  @Test
  void patchNotifyMode_returns204AndDelegates() throws Exception {
    mockMvc
        .perform(
            patch("/api/v1/mail/accounts/10/notify-mode")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"notifyMode\":\"OFF\"}"))
        .andExpect(status().isNoContent());
    verify(service).setNotifyMode(eq(1L), eq(10L), eq("OFF"));
  }

  /** WP-1740 — 본인 활성 계정이 아니면(서비스가 not-found 를 던지면) 404 여야 한다. */
  @Test
  void patchNotifyMode_notFound_returns404() throws Exception {
    doThrow(new EmailAccountNotFoundException(999L))
        .when(service)
        .setNotifyMode(eq(1L), eq(999L), eq("ALL"));
    mockMvc
        .perform(
            patch("/api/v1/mail/accounts/999/notify-mode")
                .header("Authorization", "Bearer v")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"notifyMode\":\"ALL\"}"))
        .andExpect(status().isNotFound());
  }

  /** WP-1740 — ALL|WORK|OFF 이외 값(소문자·빈 문자열·모르는 값·누락)은 400 이고 서비스는 호출되지 않는다. */
  @Test
  void patchNotifyMode_invalidValue_returns400() throws Exception {
    for (String body :
        List.of(
            "{\"notifyMode\":\"all\"}",
            "{\"notifyMode\":\"\"}",
            "{\"notifyMode\":\"NONE\"}",
            "{}")) {
      mockMvc
          .perform(
              patch("/api/v1/mail/accounts/10/notify-mode")
                  .header("Authorization", "Bearer v")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(body))
          .andExpect(status().isBadRequest());
    }
    verify(service, never()).setNotifyMode(any(Long.class), any(Long.class), any());
  }
}
