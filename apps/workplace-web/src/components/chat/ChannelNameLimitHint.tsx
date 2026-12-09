import { FieldError } from '@/components/ui/form-field';

import { CHANNEL_NAME_MAX, channelNameLength, isChannelNameTooLong } from './channelNameLimit';

/**
 * 채널 이름 길이 안내 묶음 — 카운터(n/80)와 초과 안내(FieldError)를 함께 그린다.
 * FieldError 는 항상 렌더하고 비면 sr-only 가 되어, 초과하는 순간 스크린리더가 polite 로 읽는다.
 * id 는 입력칸의 aria-describedby 연결용이다.
 */
export function ChannelNameLimitHint({
  name,
  id,
  testIdPrefix,
}: {
  name: string;
  id: string;
  testIdPrefix: string;
}) {
  const tooLong = isChannelNameTooLong(name);
  return (
    <>
      <p
        className={`text-xs text-right ${tooLong ? 'text-destructive' : 'text-muted-foreground'}`}
        data-testid={testIdPrefix + '-count'}
        aria-hidden="true"
      >
        {channelNameLength(name)}/{CHANNEL_NAME_MAX}
      </p>
      <FieldError id={id} data-testid={testIdPrefix + '-limit-error'}>
        {tooLong ? `채널 이름은 ${CHANNEL_NAME_MAX}자 이하로 입력하세요` : null}
      </FieldError>
    </>
  );
}
