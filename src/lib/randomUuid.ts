type BrowserCrypto = {
  randomUUID?: () => string;
  getRandomValues?: (array: Uint8Array) => Uint8Array;
};

function fallbackUuid(cryptoApi?: BrowserCrypto) {
  const bytes = new Uint8Array(16);
  if (cryptoApi?.getRandomValues) {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function installRandomUuidFallback() {
  const globalScope = globalThis as typeof globalThis & { crypto?: BrowserCrypto };
  const cryptoApi = globalScope.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return;

  const randomUUID = () => fallbackUuid(cryptoApi);
  if (cryptoApi) {
    try {
      Object.defineProperty(cryptoApi, 'randomUUID', {
        configurable: true,
        value: randomUUID,
      });
      return;
    } catch {
      // 일부 브라우저는 crypto 객체를 확장할 수 없으므로 전역 대체 객체를 시도한다.
    }
  }
  try {
    Object.defineProperty(globalScope, 'crypto', {
      configurable: true,
      value: { randomUUID },
    });
  } catch {
    // ID는 호출 시점의 별도 fallback으로 처리할 수 있도록 오류를 삼킨다.
  }
}
