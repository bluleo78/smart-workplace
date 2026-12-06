package com.workplace.global.security;

import com.workplace.auth.repository.AgentApiKeyRepository;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.tenant.TenantStatusChecker;
import com.workplace.global.util.CapabilityTokens;
import com.workplace.permission.service.PermissionService;
import com.workplace.tenant.repository.MembershipRepository;
import com.workplace.user.dto.AgentUsernames;
import com.workplace.user.dto.UserKind;
import com.workplace.user.repository.UserRepository;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.annotation.Lazy;
import org.springframework.lang.NonNull;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Phase 5a — AGENT API 키 (`Bearer ak_...`) 인증 필터. SHA-256 해시로 매칭하고 활성 키만 통과시킨다. 인증 성공 시 AGENT 유저의
 * 권한도 함께 로딩하며 last_used_at 을 동기 갱신한다. JWT 필터보다 먼저 등록된다.
 */
@Component
@Slf4j
public class ApiKeyAuthenticationFilter extends OncePerRequestFilter {

  /**
   * AI 키 인증({@code ak_})에만 붙는 권한 — {@link RequireAgent} 판정(PermissionInterceptor)이 같은 값을
   * 본다(WP-1286).
   */
  public static final String ROLE_AGENT = "ROLE_AGENT";

  private static final String AK_PREFIX = "ak_";

  private final AgentApiKeyRepository agentApiKeyRepository;
  private final UserRepository userRepository;
  private final PermissionService permissionService;
  private final MembershipRepository membershipRepository;
  // 정지·삭제된 테넌트로는 키/토큰이 유효해도 인증하지 않는다(WP-341) — JwtAuthenticationFilter 와 같은 기준.
  private final TenantStatusChecker tenantStatusChecker;

  public ApiKeyAuthenticationFilter(
      AgentApiKeyRepository agentApiKeyRepository,
      UserRepository userRepository,
      @Lazy PermissionService permissionService,
      MembershipRepository membershipRepository,
      TenantStatusChecker tenantStatusChecker) {
    this.agentApiKeyRepository = agentApiKeyRepository;
    this.userRepository = userRepository;
    this.permissionService = permissionService;
    this.membershipRepository = membershipRepository;
    this.tenantStatusChecker = tenantStatusChecker;
  }

  @Override
  protected void doFilterInternal(
      @NonNull HttpServletRequest request,
      @NonNull HttpServletResponse response,
      @NonNull FilterChain chain)
      throws ServletException, IOException {
    // active-tenant ThreadLocal 이 풀링 스레드로 새지 않도록, 인증 + 다운스트림 처리 전체를 try 로 감싸고
    // finally 에서 항상 정리한다(키 미일치 시에도 안전 — clear 는 멱등). JwtAuthenticationFilter 패턴 미러.
    try {
      // Bearer scheme 은 대소문자 무관으로 판정한다(RFC 7235, WP-1431). ak_ 로 시작하는 토큰만 이 필터가 맡는다.
      String plaintext = BearerTokens.extract(request.getHeader("Authorization"));
      if (plaintext != null && plaintext.startsWith(AK_PREFIX)) {
        String hash = CapabilityTokens.sha256Hex(plaintext);
        agentApiKeyRepository
            .findActiveByHash(hash)
            .ifPresent(
                key ->
                    userRepository
                        .findById(key.userId())
                        .filter(u -> UserKind.isAgent(u.kind()))
                        // WP-1153: 개인 비서는 주인의 위임(내부 토큰)으로만 움직인다 — 관리자가 발급해 둔 키로 그 신원을 얻으면 주인의
                        // 개인 작업을 읽을 수 있어, 발급을 막기 전에 나간 키도 여기서 인증하지 않는다(401).
                        .filter(
                            u -> {
                              if (!AgentUsernames.isPersonalAssistant(u.username())) return true;
                              // WP-1162: 거절한 시도를 경고 로그로 남긴다 — 남은 키가 아직 쓰이고 있는지 운영에서 볼 수 있게. 요청마다
                              // 오는 길이라 감사 로그(DB 쓰기)가 아니라 로그로, 평문 키는 적지 않고 키 id 만 적는다.
                              log.warn("개인 비서 AI 키 인증 거절 keyId={} userId={}", key.id(), u.id());
                              return false;
                            })
                        .ifPresent(
                            user -> {
                              // AGENT 경로도 active-tenant 를 요청 스코프에 설정해야 RLS GUC 가 주입되어
                              // user_role/role_permission 조회(getUserPermissions)가 권한을 반환한다. API 키에는
                              // tenant 가 없으므로 X-On-Behalf-Of-Tenant 헤더(멤버십 검증) 또는 단일 멤버십으로 해석한다
                              // (3상태 의미는 AgentTenantResolver.Resolution). 반드시 getUserPermissions 호출
                              // 전에 설정.
                              var memberships = membershipRepository.findActiveByUser(user.id());
                              // WP-1253: Works 가 자동 발급한 키는 발급한 워크스페이스에 묶인다 — 헤더 없이도 그 워크스페이스로
                              // 들어가고, 다른 워크스페이스를 밝히면(형식 오류 포함) 인증하지 않는다(401). 멤버십은 그대로 확인한다.
                              switch (AgentTenantResolver.resolve(
                                  memberships,
                                  request.getHeader(AgentTenantResolver.TENANT_HEADER),
                                  key.tenantId())) {
                                case AgentTenantResolver.Rejected() -> {
                                  return; // 명시 테넌트 미해석 → 401
                                }
                                case AgentTenantResolver.NoTenant() -> {}
                                case AgentTenantResolver.Resolved(long tenantId) -> {
                                  // 해석된 테넌트가 비활성(정지·삭제·영구 삭제 중)이면 인증하지 않는다 — fail-closed(401).
                                  if (!tenantStatusChecker.isActive(tenantId)) return;
                                  TenantContext.set(tenantId);
                                }
                              }

                              // AGENT 의 명시적 권한 + ROLE_AGENT 마커
                              List<SimpleGrantedAuthority> authorities = new ArrayList<>();
                              permissionService
                                  .getUserPermissions(user.id())
                                  .forEach(p -> authorities.add(new SimpleGrantedAuthority(p)));
                              authorities.add(new SimpleGrantedAuthority(ROLE_AGENT));
                              UsernamePasswordAuthenticationToken token =
                                  new UsernamePasswordAuthenticationToken(
                                      user.id(), null, authorities);
                              // WP-2008: 어떤 키로 들어왔는지 남긴다 — 키 폐기 시 그 키의 SSE 스트림만 닫는 데 쓴다.
                              token.setDetails(new AgentKeyAuthDetails(key.id()));
                              SecurityContextHolder.getContext().setAuthentication(token);
                              // WP-2454: 토큰(AI 키) 인증 요청임을 표시한다.
                              AgentToolContext.markTokenAuth();
                              // WP-377: MCP 가 실은 수행 도구 — PAT·AI 키 요청에서만 채택(브라우저·Internal 은 무시).
                              AgentToolContext.set(
                                  AgentToolContext.normalize(
                                      request.getHeader(AgentToolContext.HEADER)));
                              // WP-1707: 플러그인이 실은 버전을 마지막 접속과 같은 UPDATE 로 적는다(형식이 아니면 버린다).
                              agentApiKeyRepository.touchLastUsed(
                                  key.id(),
                                  AgentPluginVersionHeader.normalize(
                                      request.getHeader(AgentPluginVersionHeader.HEADER)));
                            }));
      }
      chain.doFilter(request, response);
    } finally {
      // 풀링된 스레드로 active-tenant ThreadLocal 이 새지 않도록 요청 종료 시 항상 정리한다.
      TenantContext.clear();
      AgentToolContext.clear();
    }
  }
}
