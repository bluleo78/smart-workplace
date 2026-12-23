package com.workplace.mail.config;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.util.StringUtils;

/**
 * Microsoft 365 Graph API / Azure AD OAuth2 설정.
 *
 * <p>prefix = "workplace.mail.m365". WorkplaceApplication 에 {@code @ConfigurationPropertiesScan} 이
 * 선언돼 있으므로 별도 @EnableConfigurationProperties 불필요.
 *
 * <p>clientSecret 은 반드시 환경변수({@code M365_CLIENT_SECRET})로만 주입 — 평문 커밋 금지.
 */
@ConfigurationProperties("workplace.mail.m365")
public record M365GraphProperties(
    /** Azure AD 앱 등록 클라이언트 ID. */
    String clientId,

    /** Azure AD 테넌트 ID(디렉터리 ID). */
    String tenantId,

    /** Azure AD 앱 클라이언트 시크릿 — 환경변수 M365_CLIENT_SECRET 으로만 주입. */
    String clientSecret,

    /** OAuth2 인증코드 흐름의 리다이렉트 URI(= 프론트 콜백 라우트). */
    String redirectUri) {

  /**
   * 권한 단일 출처. Mail.ReadWrite/Send(메일) + Calendars.ReadWrite(일정 #501).
   *
   * <ul>
   *   <li>{@code openid profile email} — id_token/계정 이메일 추출.
   *   <li>{@code offline_access} — refresh_token 발급.
   *   <li>{@code Mail.ReadWrite} — 메일 조회·읽음표시(PATCH isRead). 관리자 동의 완료.
   *   <li>{@code Mail.Send} — 메일 발송(POST /me/sendMail). Mail.ReadWrite로는 발송 불가라 별도 필요. 에픽 #498에서
   *       관리자 동의 완료 → 추가 동의 불필요. (#500에서 추가)
   *   <li>{@code Calendars.ReadWrite} — 일정 조회(GET /me/calendars, /calendarView). 이번 슬라이스(#501)는 읽기
   *       전용이나, 후속 양방향 쓰기(#502) 재동의를 한 번으로 끝내기 위해 ReadWrite 로 동의. (#501에서 추가)
   * </ul>
   *
   * <p>⚠️ 변경 시 기존 연결 계정 재동의(관리자 동의) 필요 — 배포 게이트.
   */
  public static final String SCOPE =
      "Mail.ReadWrite Mail.Send Calendars.ReadWrite offline_access openid profile email";

  /**
   * SharePoint 문서 라이브러리 읽기용 범위(WP-2991). 메일·캘린더 {@link #SCOPE} 와 따로 같은 갱신 토큰으로 받아 메모리에만 쓴다 — 이 값
   * 때문에 기존 연결 계정의 저장 토큰·동의가 바뀌지 않는다.
   */
  public static final String SHAREPOINT_SCOPE = "Sites.Read.All Files.Read.All Team.ReadBasic.All";

  /**
   * SharePoint 문서 라이브러리 업로드용 범위(WP-3310). 읽기 {@link #SHAREPOINT_SCOPE} 와도 따로 받는다 — 쓰기 동의가 없는 테넌트에서도
   * 탐색은 계속 되어야 해서다.
   */
  public static final String SHAREPOINT_WRITE_SCOPE = "Files.ReadWrite.All";

  /** Outlook 연결에 필요한 앱 값(client-id·secret·디렉터리 ID)이 모두 있는지(WP-879). 하나라도 비면 인가·토큰 교환이 실패한다. */
  public boolean isConfigured() {
    return StringUtils.hasText(clientId)
        && StringUtils.hasText(clientSecret)
        && StringUtils.hasText(tenantId);
  }
}
