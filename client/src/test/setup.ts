import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// Node 25부터 Node 자체에 localStorage가 생겼는데(저장 파일 경로 없이는 제대로 동작하지 않음),
// 이게 jsdom의 localStorage를 가려서 localStorage.clear 등이 없다는 에러로 모든 테스트가 실패했다.
// Node 버전과 상관없이 브라우저와 같은 jsdom의 저장소를 쓰게 맞춘다.
const jsdomWindow = (globalThis as { jsdom?: { window: Window } }).jsdom?.window;
if (jsdomWindow) {
  for (const key of ['localStorage', 'sessionStorage'] as const) {
    Object.defineProperty(globalThis, key, { value: jsdomWindow[key], configurable: true, writable: true });
  }
}

// 테스트마다 그린 컴포넌트와 localStorage를 지워서, 앞 테스트의 상태가 다음 테스트에 새지 않게 한다.
afterEach(() => {
  cleanup();
  localStorage.clear();
});

// jsdom에는 matchMedia가 없다. "동작 줄이기"(prefers-reduced-motion) 확인 등에 쓰여서 기본값(꺼짐)으로 흉내 낸다.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

// jsdom의 Blob/File에는 실제 브라우저에 있는 arrayBuffer()가 없다 (카드 내역 파일 읽기 테스트에 필요).
if (!Blob.prototype.arrayBuffer) {
  Blob.prototype.arrayBuffer = function (this: Blob) {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
    });
  };
}
