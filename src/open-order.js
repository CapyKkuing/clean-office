// 다른 앱에서 넘겨받은 파일의 순서 거르기
// 앱이 뒤에서 꺼졌다 다시 켜지면 예전 파일(A)과 새 파일(B)이 함께, 순서 없이 도착할 수 있음.
// 안드로이드가 받은 순서대로 붙인 번호(seq)보다 작은 것은 더 오래된 요청이므로 버림.
// 번호가 없는 결과(빈 결과·옛 버전)는 그대로 통과.
export function createIntentGate() {
  let last = -1;
  return (seq) => {
    if (typeof seq !== 'number') return true;
    if (seq < last) return false;
    last = seq;
    return true;
  };
}
