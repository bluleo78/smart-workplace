package com.workplace.wiki.recording.dto;

import java.time.OffsetDateTime;

/**
 * 녹음 재생·내려받기 주소 발급 응답(WP-3232). url 은 인증 없이 Range 로 받을 수 있는 봉인 주소라 이 응답에서만 볼 수 있다.
 *
 * @param url 같은 출처 상대 경로({@code /api/v1/public/wiki/recordings/playback/{token}}) — 웹이 {@code
 *     <audio src>} 나 내려받기 링크에 그대로 넣는다
 * @param expiresAt 만료 시각(발급 후 4시간). 만료 전이라도 볼 권한을 잃거나 소리가 지워지면 404
 */
public record RecordingPlaybackUrlResponse(String url, OffsetDateTime expiresAt) {}
