package com.workplace.global.security;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.MalformedJwtException;
import io.jsonwebtoken.security.Keys;
import java.util.Base64;
import java.util.Date;
import java.util.UUID;
import javax.crypto.SecretKey;
import org.springframework.stereotype.Component;

@Component
public class JwtTokenProvider {

  private final SecretKey key;
  private final long accessExpiration;
  private final long refreshExpiration;

  private static final Base64.Decoder URL_DECODER = Base64.getUrlDecoder();
  private static final Base64.Encoder URL_ENCODER = Base64.getUrlEncoder().withoutPadding();

  public JwtTokenProvider(JwtProperties jwtProperties) {
    byte[] keyBytes = Base64.getDecoder().decode(jwtProperties.secret());
    if (keyBytes.length < 32) {
      throw new IllegalStateException("JWT secret must be at least 256 bits (32 bytes)");
    }
    this.key = Keys.hmacShaKeyFor(keyBytes);
    this.accessExpiration = jwtProperties.accessExpiration();
    this.refreshExpiration = jwtProperties.refreshExpiration();
  }

  /** tenant 가 null 이면 pre-auth(테넌트 미선택) 토큰. */
  public String generateAccessToken(Long userId, String username, Long tenantId) {
    return generateAccessToken(userId, username, tenantId, null);
  }

  /** tenant 가 null 이면 pre-auth(테넌트 미선택) 토큰. amr 이 있으면 인증 수단(예: "sso")을 싣는다(WP-48). */
  public String generateAccessToken(Long userId, String username, Long tenantId, String amr) {
    return generateAccessToken(userId, username, tenantId, amr, null);
  }

  /**
   * sessionId(refresh family id)가 있으면 {@code sid} 로 싣는다 — 로그아웃으로 끝난 세션의 늦은 요청을 가려내는 표식이다(WP-3461).
   */
  public String generateAccessToken(
      Long userId, String username, Long tenantId, String amr, UUID sessionId) {
    Date now = new Date();
    var builder =
        Jwts.builder()
            .id(UUID.randomUUID().toString()) // jti — 같은 초 내 재발급이어도 토큰 바이트가 항상 달라지도록 함(#686)
            .subject(userId.toString())
            .claim("username", username)
            .claim("type", "access")
            .issuedAt(now)
            .expiration(new Date(now.getTime() + accessExpiration));
    if (tenantId != null) {
      builder.claim("tenant", tenantId);
    }
    if (amr != null) {
      builder.claim("amr", amr);
    }
    if (sessionId != null) {
      builder.claim("sid", sessionId.toString());
    }
    return builder.signWith(key).compact();
  }

  /** 하위호환 — pre-auth(테넌트 미선택) 토큰. */
  public String generateAccessToken(Long userId, String username) {
    return generateAccessToken(userId, username, null);
  }

  public String generateRefreshToken(Long userId, Long tenantId) {
    return generateRefreshToken(userId, tenantId, null);
  }

  /** amr 은 회전(refresh) 시에도 유지돼야 SSO 세션 제약이 계속 적용된다(WP-48). */
  public String generateRefreshToken(Long userId, Long tenantId, String amr) {
    Date now = new Date();
    var builder =
        Jwts.builder()
            .id(
                UUID.randomUUID()
                    .toString()) // jti — 같은 초 내 재로그인 시 refresh_token.token_hash 유니크 충돌 방지(#686)
            .subject(userId.toString())
            .claim("type", "refresh")
            .issuedAt(now)
            .expiration(new Date(now.getTime() + refreshExpiration));
    if (tenantId != null) {
      builder.claim("tenant", tenantId);
    }
    if (amr != null) {
      builder.claim("amr", amr);
    }
    return builder.signWith(key).compact();
  }

  /** 하위호환. */
  public String generateRefreshToken(Long userId) {
    return generateRefreshToken(userId, null);
  }

  /** 플랫폼(운영자) access 토큰 — tenant 없음, platform=true 클레임. */
  public String generatePlatformAccessToken(Long userId, String username) {
    Date now = new Date();
    return Jwts.builder()
        .id(UUID.randomUUID().toString()) // jti — 동일 초 재발급 시 토큰 충돌 방지(#686)
        .subject(userId.toString())
        .claim("username", username)
        .claim("type", "access")
        .claim("platform", true)
        .issuedAt(now)
        .expiration(new Date(now.getTime() + accessExpiration))
        .signWith(key)
        .compact();
  }

  /** 플랫폼 refresh 토큰 — platform=true 클레임. */
  public String generatePlatformRefreshToken(Long userId) {
    Date now = new Date();
    return Jwts.builder()
        .id(UUID.randomUUID().toString()) // jti — 동일 초 재발급 시 refresh_token 충돌 방지(#686)
        .subject(userId.toString())
        .claim("type", "refresh")
        .claim("platform", true)
        .issuedAt(now)
        .expiration(new Date(now.getTime() + refreshExpiration))
        .signWith(key)
        .compact();
  }

  /** platform 클레임이 true 인 토큰인지. 일반 테넌트 토큰/파싱 실패는 false. */
  public boolean isPlatformToken(String token) {
    try {
      Object p = parseClaims(token).get("platform");
      return Boolean.TRUE.equals(p);
    } catch (JwtException | IllegalArgumentException e) {
      return false;
    }
  }

  /** active-tenant. pre-auth 토큰이면 null. */
  public Long getTenantIdFromToken(String token) {
    Object t = parseClaims(token).get("tenant");
    return t == null ? null : ((Number) t).longValue();
  }

  /** 인증 수단(amr). 비밀번호 로그인 토큰이면 null. */
  public String getAuthMethodFromToken(String token) {
    Object amr = parseClaims(token).get("amr");
    return amr == null ? null : amr.toString();
  }

  /** 로그인 세션 표식(sid). 클레임이 없는 토큰(배포 전 발급 등)이면 null(WP-3461). */
  public UUID getSessionIdFromToken(String token) {
    Object sid = parseClaims(token).get("sid");
    return sid == null ? null : UUID.fromString(sid.toString());
  }

  /**
   * 서명 검증되는 access JWT 의 만료 시각(exp, epoch 초) — 그 밖(검증 실패·refresh 토큰·PAT 등)이면 null. 노트 동기화 서버가 연결을
   * 토큰 만료에 맞춰 끊도록 collab-access 응답에 실어 보낸다(WP-286). 검증과 exp 추출을 한 번의 파싱으로 한다.
   */
  public Long accessTokenExpEpochSeconds(String token) {
    try {
      Claims claims = parseClaims(token);
      return "access".equals(claims.get("type", String.class))
          ? claims.getExpiration().toInstant().getEpochSecond()
          : null;
    } catch (JwtException | IllegalArgumentException e) {
      return null;
    }
  }

  public Long getUserIdFromToken(String token) {
    String subject = parseClaims(token).getSubject();
    return Long.parseLong(subject);
  }

  public boolean validateToken(String token) {
    try {
      parseClaims(token);
      return true;
    } catch (JwtException | IllegalArgumentException e) {
      return false;
    }
  }

  public boolean validateAccessToken(String token) {
    try {
      Claims claims = parseClaims(token);
      return "access".equals(claims.get("type", String.class));
    } catch (JwtException | IllegalArgumentException e) {
      return false;
    }
  }

  public boolean validateRefreshToken(String token) {
    try {
      Claims claims = parseClaims(token);
      return "refresh".equals(claims.get("type", String.class));
    } catch (JwtException | IllegalArgumentException e) {
      return false;
    }
  }

  private Claims parseClaims(String token) {
    requireCanonicalBase64Url(token);
    return Jwts.parser().verifyWith(key).build().parseSignedClaims(token).getPayload();
  }

  /**
   * 세 조각(헤더·본문·서명)이 모두 정규 base64url(패딩 없음)인지 확인한다(WP-825). jjwt 디코더는 끝에 남는 한 글자를 버려, HS384 서명(64자)에
   * 글자 1개를 더 붙인 65자도 같은 48바이트로 읽고 서명 검증을 통과시켰다 — 같은 토큰이 서로 다른 문자열 여러 개로 인증됐다(RFC 7515 위반, 위조는 아님).
   * 디코딩한 바이트를 다시 인코딩해 원래 문자열과 같을 때만 받는다 — 남는 글자·패딩·쓰지 않는 비트가 있는 표기는 모두 걸러진다.
   */
  private static void requireCanonicalBase64Url(String token) {
    String[] parts = token == null ? new String[0] : token.split("\\.", -1);
    if (parts.length != 3) throw new MalformedJwtException("JWT 는 세 조각이어야 합니다");
    for (String part : parts) {
      byte[] bytes;
      try {
        bytes = URL_DECODER.decode(part);
      } catch (IllegalArgumentException e) {
        throw new MalformedJwtException("JWT 조각이 base64url 이 아닙니다", e);
      }
      if (!URL_ENCODER.encodeToString(bytes).equals(part)) {
        throw new MalformedJwtException("JWT 조각이 정규 base64url 이 아닙니다");
      }
    }
  }
}
