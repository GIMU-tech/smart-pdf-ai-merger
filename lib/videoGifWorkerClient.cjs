const { Worker } = require('worker_threads');

function runVideoGifWorker(workerPath, workerData, { onProgress } = {}) {
  const worker = new Worker(workerPath, { workerData });
  let settled = false;
  const promise = new Promise((resolve, reject) => {
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };
    worker.on('message', message => {
      if (message?.type === 'progress') {
        onProgress?.(message);
        return;
      }
      if (message?.type !== 'complete') return;
      if (message.success) finish(resolve, message.outputPath);
      else {
        const error = new Error(message.error || '영상 GIF Worker 변환에 실패했습니다.');
        if (message.canceled) error.code = 'ABORT_ERR';
        finish(reject, error);
      }
    });
    worker.once('error', error => finish(reject, error));
    worker.once('exit', code => {
      if (code !== 0) finish(reject, new Error(`영상 GIF Worker가 종료 코드 ${code}로 종료되었습니다.`));
      else if (!settled) finish(reject, new Error('영상 GIF Worker가 결과 없이 종료되었습니다.'));
    });
  }).finally(() => worker.terminate().catch(() => {}));
  return {
    promise,
    cancel() {
      if (!settled) worker.postMessage({ type: 'cancel' });
    },
  };
}

module.exports = { runVideoGifWorker };
