// Both callers check identity and origin before giving this viewer access.
export function attachPane(wss, lab, id, req, socket, head) {
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on("error", () => ws.terminate());
    let count = 0;
    const meter = setInterval(() => {
      count = 0;
    }, 1000);
    ws.on("close", () => clearInterval(meter));
    try {
      lab.attach(id, {
        onClose: (fn) => ws.once("close", fn),
        close: () => ws.close(),
        send: (msg) => {
          if (ws.bufferedAmount > 2e6) ws.terminate();
          else if (ws.readyState === 1) ws.send(msg);
        },
        onMessage: (fn) =>
          ws.on("message", (data, binary) => {
            if (binary || ++count > 240) return ws.terminate();
            try {
              fn(data.toString());
            } catch {
              ws.terminate();
            }
          }),
      });
    } catch {
      ws.terminate();
    }
  });
}
