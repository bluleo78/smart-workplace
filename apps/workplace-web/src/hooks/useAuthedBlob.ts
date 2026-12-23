import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useState } from 'react';

/** 마지막으로 쓰인 뒤 받은 원본을 남겨 두는 시간. */
const BLOB_GC_MS = 5 * 60_000;

/**
 * 인증(Bearer)이 필요한 첨부 원본을 blob 으로 받아 objectURL 을 돌려준다 — img src 로 직접 요청할 수 없어서다. 언마운트·대상 변경 시 revoke.
 * 팀 채팅·이슈 챗·메인 AI 채팅 첨부 이미지 훅(useAttachmentBlob·useChatAttachmentBlob·useHomeAttachmentBlob)과 링크 미리보기 썸네일의 공용 본체.
 *
 * 받은 blob 은 쿼리 캐시에 잠시 둔다(WP-3282) — 채널 목록이 먼 행을 언마운트했다 다시 그려도 원본을 다시 받지 않고, 첫 칠하기 전에
 * url 이 있다. 로그아웃의 queryClient.clear() 로 함께 비워진다.
 *
 * @param key 대상 식별 키 — 훅끼리 겹치지 않게 이름공간을 앞에 붙인다. 바뀌면 다시 받는다. null 이면 요청하지 않는다(낙관적 메시지·세션 없음 등).
 * @param fetchBlob 원본 요청 — 캐시에 없을 때만 부른다.
 */
export function useAuthedBlob(key: string | null, fetchBlob: () => Promise<Blob>) {
  const { data: blob, isError } = useQuery({
    queryKey: ['authedBlob', key],
    queryFn: fetchBlob,
    enabled: key != null,
    staleTime: Infinity,
    gcTime: BLOB_GC_MS,
    // 실패는 바로 알리고(재시도 없음), 오프라인에서도 요청을 미루지 않는다.
    retry: false,
    networkMode: 'always',
  });
  const [object, setObject] = useState<{ blob: Blob; url: string } | null>(null);

  // 레이아웃 효과 — 캐시된 blob 으로 다시 마운트할 때 자리표시자가 화면에 칠해지기 전에 url 을 넣는다.
  useLayoutEffect(() => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    // objectURL 은 효과가 만들고 거둬야 새지 않는다(렌더 중 생성은 버려진 렌더에서 샌다).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setObject({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  // 대상이 바뀌면 이전 blob 의 url 은 쓰지 않는다 — 이전 이미지가 남아 깜빡이지 않게.
  const url = blob && object?.blob === blob ? object.url : null;
  return { url, blob, error: isError };
}
