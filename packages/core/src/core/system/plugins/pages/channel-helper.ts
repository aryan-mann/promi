import { PLUGIN_PAGE_CHANNEL_MAX_BYTES, PLUGIN_PAGE_CHANNEL_TIMEOUT_MS } from "@promi/protocol";

// The iframe receives only a per-open port, never the page token or application connection.
export const pluginPageChannelsHelper = (nonce: string): string => `<script>(() => {
  const documentNonce = ${JSON.stringify(nonce)};
  const limit = ${PLUGIN_PAGE_CHANNEL_MAX_BYTES}, timeout = ${PLUGIN_PAGE_CHANNEL_TIMEOUT_MS};
  function open(name, args = null) {
    if (typeof name !== 'string' || name.length > 64 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name)) {
      return Promise.reject(new Error('Invalid channel name'));
    }
    return new Promise((resolve, reject) => {
      const { port1, port2 } = new MessageChannel();
      const closedError = () => new Error('Channel closed');
      let closed = false, reading = false, opened = false, duplex = false;
      let incoming, wake, outgoing;
      const timer = setTimeout(() => finish(true), timeout);
      function finish(notify) {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        if (notify) port1.postMessage({ type: 'close' });
        port1.close();
        if (!opened) reject(closedError());
        if (outgoing) {
          clearTimeout(outgoing.timer);
          outgoing.reject(closedError());
          outgoing = undefined;
        }
        wake?.();
      }
      async function* messages() {
        if (reading) throw new Error('Only one channel reader is allowed');
        reading = true;
        try {
          while (!closed) {
            if (!incoming) {
              await new Promise(resolve => { wake = resolve; });
              wake = undefined;
              continue;
            }
            yield incoming;
            incoming = undefined;
            if (!closed) port1.postMessage({ type: 'consumed' });
          }
        } finally { finish(true); }
      }
      function send(bytes) {
        if (closed || !duplex) return Promise.reject(new Error('Channel cannot send'));
        if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > limit) return Promise.reject(new Error('Invalid channel frame'));
        if (outgoing) return Promise.reject(new Error('Wait for the previous channel frame'));
        return new Promise((resolve, reject) => {
          outgoing = { resolve, reject, timer: setTimeout(() => finish(true), timeout) };
          const buffer = new Uint8Array(bytes).buffer;
          port1.postMessage({ type: 'data', bytes: buffer }, [buffer]);
        });
      }
      port1.onmessageerror = () => finish(true);
      port1.onmessage = ({ data }) => {
        if (closed) return;
        if (data?.type === 'opened' && !opened) {
          clearTimeout(timer);
          opened = true;
          duplex = data.duplex === true;
          resolve(Object.freeze({ send, messages: messages(), close: () => finish(true) }));
        } else if (data?.type === 'data' && !incoming && data.bytes instanceof ArrayBuffer && data.bytes.byteLength > 0 && data.bytes.byteLength <= limit) {
          incoming = new Uint8Array(data.bytes);
          wake?.();
        } else if (data?.type === 'sent' && outgoing) {
          const pending = outgoing;
          outgoing = undefined;
          clearTimeout(pending.timer);
          if (data.ok === true) pending.resolve(); else pending.reject(closedError());
        } else finish(false);
      };
      try { window.parent.postMessage({ type: 'promi:channels.open', documentNonce, name, args }, '*', [port2]); }
      catch { port2.close(); finish(false); }
    });
  }
  Object.defineProperty(window, 'promiChannels', { value: Object.freeze({ open }), enumerable: true });
})();</script>`;
