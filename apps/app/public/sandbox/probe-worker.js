// Spike item 1b probe. A plain script, deliberately not bundled: the shells serve everything
// under /sandbox/ with `Content-Security-Policy: connect-src 'none'`, the planned driver sandbox
// (proposal §6.3). This worker reports what it can still do. See probeSandbox in diagnostics.ts.
self.onmessage = async (event) => {
  const { fetchUrl, wsUrl } = event.data;
  const violations = [];
  self.addEventListener('securitypolicyviolation', (e) => {
    violations.push(`${e.violatedDirective} ${e.blockedURI}`);
  });

  let fetchResult;
  try {
    const response = await fetch(fetchUrl);
    fetchResult = `allowed (status ${response.status})`;
  } catch (error) {
    fetchResult = `blocked (${error})`;
  }

  // A blocked WebSocket and a refused one both end in an error event; the violation list tells
  // them apart.
  let webSocket;
  try {
    webSocket = await new Promise((resolve) => {
      const socket = new WebSocket(wsUrl);
      const timer = setTimeout(() => resolve('no answer'), 3000);
      socket.onopen = () => {
        clearTimeout(timer);
        socket.close();
        resolve('allowed (opened)');
      };
      socket.onerror = () => {
        clearTimeout(timer);
        resolve('failed');
      };
    });
  } catch (error) {
    webSocket = `blocked (${error})`;
  }

  let offscreenCanvas2d = false;
  try {
    offscreenCanvas2d = new OffscreenCanvas(2, 2).getContext('2d') !== null;
  } catch {
    // stays false
  }

  // Violation events are dispatched asynchronously.
  await new Promise((resolve) => setTimeout(resolve, 100));

  self.postMessage({
    secureContext: self.isSecureContext === true,
    videoDecoder: typeof self.VideoDecoder === 'function',
    offscreenCanvas: typeof self.OffscreenCanvas === 'function',
    offscreenCanvas2d,
    fetch: fetchResult,
    webSocket,
    violations,
  });
};
