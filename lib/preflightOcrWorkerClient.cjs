const path = require('path');
const { Worker } = require('worker_threads');

function runPreflightOcrWorker(workerData, options = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, '..', 'workers', 'preflight-ocr.worker.cjs'), { workerData });
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      reject(new Error('로컬 OCR 처리 시간이 제한을 초과했습니다.'));
    }, options.timeoutMs ?? 10 * 60 * 1000);
    timeout.unref?.();

    function finish(callback) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      callback();
    }

    worker.on('message', message => {
      if (message?.type === 'progress') {
        options.onProgress?.(message);
        return;
      }
      if (message?.type === 'result') finish(() => resolve(message.result));
      else if (message?.type === 'error') finish(() => reject(new Error(message.error || '로컬 OCR에 실패했습니다.')));
    });
    worker.on('error', error => finish(() => reject(error)));
    worker.on('exit', code => {
      if (code !== 0) finish(() => reject(new Error(`로컬 OCR worker가 종료되었습니다 (${code}).`)));
    });
    options.signal?.addEventListener('abort', () => {
      finish(() => {
        void worker.terminate();
        reject(options.signal.reason ?? new Error('로컬 OCR이 취소되었습니다.'));
      });
    }, { once: true });
  });
}

module.exports = { runPreflightOcrWorker };
