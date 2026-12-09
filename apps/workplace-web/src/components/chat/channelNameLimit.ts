/** 채널 이름 최대 길이 — 서버 검증(80자)과 같은 값. 모달이 입력 중 미리 안내하는 데 쓴다(WP-2582). */
export const CHANNEL_NAME_MAX = 80;

/** 채널 이름 길이 — 서버가 trim 한 값으로 검사하므로 앞뒤 공백을 뺀 길이로 센다. */
export function channelNameLength(name: string): number {
  return name.trim().length;
}

/** 한도(80자)를 넘었는지 판정한다. */
export function isChannelNameTooLong(name: string): boolean {
  return channelNameLength(name) > CHANNEL_NAME_MAX;
}
