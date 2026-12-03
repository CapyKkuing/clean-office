import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIntentGate } from '../src/open-order.js';

// 앱이 다시 켜질 때: 실행 파일 확인(0), 예전 파일 A(1), 새 파일 B(2)가 순서 없이 도착
const run = (order) => {
  const gate = createIntentGate();
  return order.filter((x) => gate(x.seq)).map((x) => x.name);
};

test('새 파일 B가 먼저 오면 늦게 온 예전 파일 A는 버림', () => {
  assert.deepEqual(run([{ name: 'B', seq: 2 }, { name: 'A', seq: 1 }, { name: 'A', seq: 0 }]), ['B']);
});

test('A가 먼저 와도 마지막으로 통과하는 것은 B', () => {
  const opened = run([{ name: 'A', seq: 0 }, { name: 'A', seq: 1 }, { name: 'B', seq: 2 }]);
  assert.equal(opened.at(-1), 'B');
});

test('같은 번호(같은 파일이 두 경로로)는 통과시켜 기존 중복 거르기에 맡김', () => {
  const gate = createIntentGate();
  assert.equal(gate(1), true);
  assert.equal(gate(1), true);
});

test('번호 없는 결과(빈 결과·옛 버전)는 그대로 통과', () => {
  const gate = createIntentGate();
  assert.equal(gate(5), true);
  assert.equal(gate(undefined), true);
});
