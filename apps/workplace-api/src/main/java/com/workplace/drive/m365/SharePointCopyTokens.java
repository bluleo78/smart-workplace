package com.workplace.drive.m365;

import com.workplace.drive.m365.exception.SharePointEditException;
import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.LabeledTokenCrypto;
import java.time.OffsetDateTime;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * 접수한 복사를 봉인한 토큰으로 주고받는다(WP-3357). DB 표 없이 서버 여러 대에서 동작하고, 확인 주소는 봉인을 여는 서버만 본다. 키는 {@link
 * LabeledTokenCrypto} 로 라벨을 갈라 파생해 업로드 토큰 등 다른 종류의 토큰은 열리지 않는다.
 */
@Component
class SharePointCopyTokens {

  /** 키 파생 라벨 — 다른 토큰 종류와 달라야 한다. */
  private static final String KEY_LABEL = "swp-sharepoint-copy-v1";

  private final LabeledTokenCrypto crypto;
  private final JsonMapper json;

  SharePointCopyTokens(JwtProperties jwt, JsonMapper json) {
    this.crypto = LabeledTokenCrypto.derive(jwt.secret(), KEY_LABEL);
    this.json = json;
  }

  /**
   * 토큰에 담는 복사 한 건.
   *
   * @param targetItemId 복사할 곳 폴더의 실제 id
   * @param monitorUrl 인증 없이 열리는 확인 주소 — 비밀
   */
  record Copy(
      long userId,
      long accountId,
      String driveId,
      String itemId,
      String itemName,
      String targetDriveId,
      String targetItemId,
      String monitorUrl,
      OffsetDateTime expiresAt) {
    /** 객체를 통째로 로그에 남겨도 확인 주소가 새지 않게 가린다. */
    @Override
    public String toString() {
      return "Copy[userId=" + userId + ", accountId=" + accountId + "]";
    }
  }

  /** 복사 → 토큰. */
  String encode(Copy copy) {
    return crypto.seal(json.writeValueAsString(copy));
  }

  /** 토큰 → 복사. 없음·변조·해석 불가·다른 종류·남의 것·만료는 구분하지 않고 만료(404)로 답한다. 원인 예외는 평문 일부가 섞일 수 있어 잇지 않는다. */
  Copy decode(String token, long userId) {
    Copy copy =
        crypto.open(token).map(this::parse).orElseThrow(SharePointEditException::copyExpired);
    if (copy.userId() != userId || !copy.expiresAt().isAfter(OffsetDateTime.now())) {
      throw SharePointEditException.copyExpired();
    }
    return copy;
  }

  private Copy parse(String plain) {
    try {
      return json.readValue(plain, Copy.class);
    } catch (RuntimeException e) {
      // 못 읽는 토큰은 만료로 답하고 원인은 잇지 않는다 — 파싱 예외 문구에 토큰 평문 일부가 섞일 수 있다.
      throw SharePointEditException.copyExpired();
    }
  }
}
