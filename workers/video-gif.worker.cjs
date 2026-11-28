const { parentPort, workerData } = require('worker_threads');
const { encodeVideoGif } = require('../lib/videoGifEncoder.cjs');

const controller = new AbortController();
parentPort.on('message', message => {
  if (message?.type === 'cancel') controller.abort();
});

encodeVideoGif({
  ...workerData,
  signal: controller.signal,
  onProgress: progress => parentPort.postMessage({ type: 'progress', ...progress }),
}).then(outputPath => {
  parentPort.postMessage({ type: 'complete', success: true, outputPath });
}).catch(error => {
  parentPort.postMessage({
    type: 'complete',
    success: false,
    canceled: error?.code === 'ABORT_ERR',
    error: error instanceof Error ? error.message : String(error),
  });
});
