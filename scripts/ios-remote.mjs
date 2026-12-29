// Talks to the spike-only remote of a debug build of the iOS shell (apps/ios/Casa/SpikeRemote.swift),
// which stands in for the DevTools port that WKWebView does not have.
//
// Start the app with the environment variable CASA_SPIKE_PORT set (<app ID>: apps/app_ids.xcconfig):
//   Simulator: SIMCTL_CHILD_CASA_SPIKE_PORT=9333 xcrun simctl launch booted <app ID>
//              (the simulator shares the Mac's network: use --ios 127.0.0.1:9333)
//   Device:    set the variable in the Xcode scheme, or
//              xcrun devicectl device process launch --device <id> \
//                --environment-variables '{"CASA_SPIKE_PORT":"9333"}' <app ID>
//              (use --ios <device address>:9333)
import { connect } from 'node:net';

/** Resolves to `{ evaluate(expression), close() }`; `evaluate` awaits promises and returns the value. */
export function connectIos(address) {
  const separator = address.lastIndexOf(':');
  if (separator < 0) throw new Error('--ios expects host:port');
  const socket = connect(Number(address.slice(separator + 1)), address.slice(0, separator));
  const waiting = [];
  let buffered = '';
  socket.setEncoding('utf8');
  socket.on('data', (text) => {
    buffered += text;
    for (let end = buffered.indexOf('\n'); end >= 0; end = buffered.indexOf('\n')) {
      const answer = JSON.parse(buffered.slice(0, end));
      buffered = buffered.slice(end + 1);
      const { resolve, reject } = waiting.shift();
      if (answer.error !== undefined) reject(new Error(answer.error));
      else resolve(JSON.parse(answer.value));
    }
  });
  const failAll = (error) => waiting.splice(0).forEach(({ reject }) => reject(error));
  socket.on('close', () => failAll(new Error('the app closed the connection')));
  return new Promise((resolve, reject) => {
    socket.once('error', (error) => {
      reject(error);
      failAll(error);
    });
    socket.once('connect', () =>
      resolve({
        evaluate: (expression) =>
          new Promise((resolveCall, rejectCall) => {
            waiting.push({ resolve: resolveCall, reject: rejectCall });
            // One expression per line.
            socket.write(`${expression.replace(/\s*\n\s*/g, ' ')}\n`);
          }),
        close: () => socket.destroy(),
      }),
    );
  });
}
