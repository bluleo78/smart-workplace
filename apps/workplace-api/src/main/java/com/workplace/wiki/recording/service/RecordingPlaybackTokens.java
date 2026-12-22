package com.workplace.wiki.recording.service;

import com.workplace.global.security.JwtProperties;
import com.workplace.global.security.LabeledTokenCrypto;
import java.time.Clock;
import java.time.Instant;
import java.util.Optional;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * 노트 녹음 재생 토큰(WP-3232) — 녹음 소리를 {@code <audio src>} 에 바로 넣어 Range 로 재생·내려받게 하는 짧은 봉인 값.
 *
 * <p>드라이브 재생 토큰과 같은 규칙이지만 모듈 규칙(wiki → drive import 금지) 때문에 따로 둔다. 봉인·키 파생은 공용 {@link
 * LabeledTokenCrypto} 가 하고, 여기는 payload 만 정한다: {@code
 * tenantId|userId|recordingId|fileId|download(0/1)|expEpochSec}. 서명이 아니라 봉인인 이유는 주소가 브라우저 기록·프록시
 * 로그에 남아도 내부 id 가 보이지 않게 하려는 것이다.
 *
 * <ul>
 *   <li>tenantId·recordingId — 다른 워크스페이스·다른 녹음 주소로 바꿔 쓸 수 없게 묶는다.
 *   <li>fileId — 발급 때 소리 조각의 file.id. 다시 변환해 조각이 바뀌거나 소리가 지워지면 이전 토큰은 저절로 쓸 수 없다.
 *   <li>userId — 매 요청 그 사용자가 아직 볼 수 있는지 다시 확인한다.
 *   <li>download — 내려받기(attachment)로 발급한 주소인지. 재생 주소를 내려받기로 바꿔 쓸 수 없다(감사는 내려받기 발급에만 남는다).
 *   <li>키 — JWT 시크릿에서 라벨({@value #KEY_LABEL})로 파생한다. 드라이브 재생·공유 열람 토큰과 키가 달라 서로의 값을 받지 않는다.
 * </ul>
 */
@Component
public class RecordingPlaybackTokens {

  /** 키 파생 라벨 — 드라이브 재생({@code swp-drive-playback-v1})·공유 열람 토큰과 다른 값이어야 한다. */
  static final String KEY_LABEL = "swp-wiki-recording-playback-v1";

  private final LabeledTokenCrypto crypto;
  private final Clock clock;

  @Autowired
  public RecordingPlaybackTokens(JwtProperties jwt) {
    this(jwt, Clock.systemUTC());
  }

  /** 테스트용 — 시계를 고정해 만료 판정을 본다. */
  RecordingPlaybackTokens(JwtProperties jwt, Clock clock) {
    this.crypto = LabeledTokenCrypto.derive(jwt.secret(), KEY_LABEL);
    this.clock = clock;
  }

  /** 토큰이 묶는 값. expiresAt 은 초 단위로 잘라 쓴다. */
  public record Claims(
      long tenantId,
      long userId,
      long recordingId,
      long fileId,
      boolean download,
      Instant expiresAt) {}

  /** 주어진 값을 봉인한 토큰(만료 시각은 호출부가 정한다 — 테스트가 이미 지난 시각으로도 만든다). */
  public String seal(Claims c) {
    return crypto.seal(
        c.tenantId()
            + "|"
            + c.userId()
            + "|"
            + c.recordingId()
            + "|"
            + c.fileId()
            + "|"
            + (c.download() ? "1" : "0")
            + "|"
            + c.expiresAt().getEpochSecond());
  }

  /** 봉인이 열리고(변조·다른 키 아님) 만료 전이면 묶인 값. 형식 오류를 포함한 모든 실패는 빈 값(호출부가 404 로 다룬다). */
  public Optional<Claims> verify(String token) {
    return crypto.open(token).flatMap(this::parse);
  }

  private Optional<Claims> parse(String plain) {
    try {
      String[] p = plain.split("\\|", -1);
      if (p.length != 6) return Optional.empty();
      boolean download;
      if ("1".equals(p[4])) {
        download = true;
      } else if ("0".equals(p[4])) {
        download = false;
      } else {
        return Optional.empty();
      }
      Instant exp = Instant.ofEpochSecond(Long.parseLong(p[5]));
      if (!exp.isAfter(clock.instant())) return Optional.empty();
      return Optional.of(
          new Claims(
              Long.parseLong(p[0]),
              Long.parseLong(p[1]),
              Long.parseLong(p[2]),
              Long.parseLong(p[3]),
              download,
              exp));
    } catch (RuntimeException e) {
      return Optional.empty();
    }
  }
}
