package com.workplace.drive.m365;

import com.workplace.drive.m365.dto.UploadConflict;
import com.workplace.drive.m365.exception.SharePointUploadException;
import com.workplace.global.security.EncryptionService;
import java.time.OffsetDateTime;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/** 업로드 상태를 암호화한 토큰으로 주고받는다(WP-3310). DB 표 없이 서버 여러 대에서 동작하고, 업로드 주소는 복호화할 수 있는 서버만 본다. */
@Component
@RequiredArgsConstructor
class SharePointUploadTokens {

  private final EncryptionService encryption;
  private final JsonMapper json;

  /**
   * 토큰에 담는 업로드 한 건.
   *
   * @param parentItemId 올리는 폴더(루트면 null)
   * @param uploadUrl 사전 인증 주소 — 비밀
   */
  record Upload(
      long userId,
      long accountId,
      String driveId,
      String parentItemId,
      String fileName,
      long size,
      UploadConflict conflict,
      String uploadUrl,
      OffsetDateTime expiresAt) {
    /** 객체를 통째로 로그에 남겨도 업로드 주소가 새지 않게 가린다. */
    @Override
    public String toString() {
      return "Upload[userId=" + userId + ", accountId=" + accountId + "]";
    }
  }

  /** 업로드 상태 → 토큰. */
  String encode(Upload upload) {
    return encryption.encrypt(json.writeValueAsString(upload));
  }

  /** 토큰 → 업로드 상태. 없음·변조·해석 불가·남의 것·만료는 구분하지 않고 만료(404)로 답한다. 원인 예외는 평문 일부가 섞일 수 있어 잇지 않는다. */
  Upload decode(String token, long userId) {
    if (token == null || token.isBlank()) {
      throw SharePointUploadException.expired();
    }
    Upload upload;
    try {
      upload = json.readValue(encryption.decrypt(token), Upload.class);
    } catch (RuntimeException e) {
      throw SharePointUploadException.expired();
    }
    if (upload.userId() != userId || !upload.expiresAt().isAfter(OffsetDateTime.now())) {
      throw SharePointUploadException.expired();
    }
    return upload;
  }
}
