// Content 가 닫기(X) 단추를 그리는지를 Title 에 전하는 context(WP-3306).
// 왜: 닫기 단추는 창 오른쪽 위에 절대 배치라, 단추가 있는 창의 제목만 그 자리를 비워야 한다(showCloseButton={false} 인 창은 여백 없음).
// DialogContent 가 showCloseButton 값을 내리고 DialogTitle 이 읽는다. 기본값 false — Content 밖에서는 비울 자리가 없다.
import { createContext } from "react"

export const DialogCloseButtonContext = createContext<boolean>(false)
