# Canvas channel demo

This optional, independently packaged Agent Plugin exercises Promi's canvas channel bridge with
an in-memory echo and a receive-only greeting. It never starts a process, sends network requests,
or saves the text. It uses an ordinary canvas panel and requires a Promi build with channel support.

Prepare this folder as a local plugin, then activate it in Settings or through the plugin lifecycle.
Open **Channel demo** from the canvas **+** menu and review its page permission separately. Use
**Echo message** or **Get greeting**. The panel needs no bound file to exist and doesn't request
file access. Closing the panel ends its channels; the example does not install or enable itself.
