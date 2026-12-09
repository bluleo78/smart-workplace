import { normalizeSingleLine } from '@/lib/visibleText';

/** 채널 이름 최대 길이 — 서버 검증(80자)과 같은 값. 모달이 입력 중 미리 안내하는 데 쓴다(WP-2582). */
export const CHANNEL_NAME_MAX = 80;

/**
 * 채널 이름 길이 — 서버가 저장하는 값(SingleLineTitles.normalize: NFC·양방향 제어 지움·줄바꿈 공백화·앞뒤 보이지 않는 글자 지움) 기준으로 센다.
 * 정규화 없이 세면 NFD 한글(macOS 붙여넣기)처럼 서버에서는 80자 이내가 되는 이름을 화면이 잘못 막는다.
 */
export function channelNameLength(name: string): number {
  return normalizeSingleLine(name).length;
}

/** 한도(80자)를 넘었는지 판정한다. */
export function isChannelNameTooLong(name: string): boolean {
  return channelNameLength(name) > CHANNEL_NAME_MAX;
}
