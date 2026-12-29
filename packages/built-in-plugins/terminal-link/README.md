# Terminal

**Terminal** is built in and on by default. You can turn it off under **Settings → Plugins**. Promi's host must be able to find `hc` and Python 3 with Unix PTY support on its PATH. The terminal program must already be running in the local hc server.

Ask an ordinary chat to list panes with `terminal_panes` and link the one you choose. The tool returns handles, not terminal contents, command lines or directories. Use `hc ls` locally if you need to identify a pane. Confirm the link to add it to Chats. Linking the same pane again reuses that chat.

Open the chat and check the original target before choosing **Allow once**. You are controlling the program directly, including control keys and paste. Commands can change files or run with the program's permissions. One viewer can connect at a time. **Disconnect**, leaving the chat, or archiving ends that view. It does not stop the program. Reconnect by opening the link and approving again. If input was interrupted, check what arrived before typing again.

No terminal transcript is stored in Promi or sent to its assistant by this plugin. The terminal manager and underlying program can have their own history. Other tools keep their separate permissions.

If a program exits or its identity changes, link the new pane rather than reusing its address. A changed plugin cannot claim an old link. Review the change, then remove the old link and link again if needed. Removing a link deletes its chat metadata, not the terminal.
