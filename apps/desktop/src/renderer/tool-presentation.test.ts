import { describe, expect, it } from "vitest";

import {
  formatToolInvocation,
  niceToolName,
  normalizeToolActivity,
  normalizedToolResultDetails,
  presentToolActivities,
  registerNiceToolName,
  type NormalizedToolActivity,
} from "./tool-presentation.js";

function activity(
  id: string,
  toolName: string,
  input: unknown,
  resultText = "ok",
  details?: unknown,
): NormalizedToolActivity {
  return normalizeToolActivity({
    id,
    toolName,
    input,
    result: {
      content: [{ type: "text", text: resultText }],
      ...(details === undefined ? {} : { details }),
      status: "complete",
    },
  });
}

describe("tool presentation", () => {
  it.each([
    ["status", "Checking Promi status", "Checked Promi status", "Couldn\'t check Promi status"],
    ["restart", "Requesting a Promi restart", "Requested a Promi restart", "Couldn\'t request a Promi restart"],
    ["rebuild", "Requesting a Promi update", "Requested a Promi update", "Couldn\'t request a Promi update"],
    ["rollback", "Requesting a restore of the previous Promi version", "Requested a restore of the previous Promi version", "Couldn\'t request a restore of the previous Promi version"],
    ["cancel", "Requesting cancellation of the Promi operation", "Requested cancellation of the Promi operation", "Couldn\'t request cancellation of the Promi operation"],
  ])("presents lifecycle %s requests directly and through the gateway without claiming completion", (action, pendingLabel, completeLabel, errorLabel) => {
    for (const toolName of ["self_lifecycle", "call_tools"]) {
      const parameters = { action, ...(action === "cancel" ? { jobId: "job-1" } : {}) };
      const input = toolName === "call_tools" ? { tool: { name: "self_lifecycle" }, parameters } : parameters;
      const pending = normalizeToolActivity({ id: "pending", toolName, input });
      const complete = activity("complete", toolName, input, "{}");
      const failed = normalizeToolActivity({ id: "failed", toolName, input, result: { content: [{ type: "text", text: "Interrupted; outcome unknown" }], isError: true } });
      expect(presentToolActivities([pending]).summary).toBe(pendingLabel);
      expect(presentToolActivities([complete]).summary).toBe(completeLabel);
      expect(presentToolActivities([failed]).summary).toBe(errorLabel);
    }
  });

  it("distinguishes accepted, declined, unsupported and confirmed cancellation outcomes", () => {
    const queued = activity("queued", "self_lifecycle", { action: "rebuild" }, JSON.stringify({ supported: true, job: { id: "job-1", action: "rebuild", phase: "draining" }, message: "Operation accepted, not completed." }));
    const declined = activity("declined", "self_lifecycle", { action: "rebuild" }, JSON.stringify({ message: "The user declined. No application operation was confirmed." }));
    const unsupported = activity("unsupported", "self_lifecycle", { action: "restart" }, JSON.stringify({ supported: false }));
    const cancelled = activity("cancelled", "self_lifecycle", { action: "cancel", jobId: "job-1" }, JSON.stringify({ job: { id: "job-1", action: "rebuild", phase: "cancelled" } }));
    const stale = activity("stale", "self_lifecycle", { action: "cancel", jobId: "job-1" }, JSON.stringify({ job: { id: "other", action: "rebuild", phase: "cancelled" } }));
    const cancelling = activity("cancelling", "self_lifecycle", { action: "restart" }, JSON.stringify({ supported: true, job: { id: "job-1", action: "restart", phase: "cancelling" } }));
    expect(presentToolActivities([queued]).summary).toBe("Queued a Promi update");
    expect(presentToolActivities([queued]).activities[0]?.longDescription).toContain("Waiting for active work");
    expect(presentToolActivities([declined]).summary).toBe("Promi operation declined");
    expect(presentToolActivities([unsupported]).summary).toBe("Promi app controls unavailable");
    expect(presentToolActivities([cancelled]).summary).toBe("Cancelled the Promi operation");
    expect(presentToolActivities([stale]).summary).toBe("Requested cancellation of the Promi operation");
    expect(presentToolActivities([cancelling]).activities[0]?.longDescription).toContain("Cancelling Promi operation");
    expect(presentToolActivities([queued, declined]).summary).toContain("declined");
    expect(presentToolActivities([queued, { ...queued, id: "queued-2" }]).summary).toBe("Queued a Promi update and a Promi update");
    expect(presentToolActivities([queued, { ...queued, id: "queued-2" }, { ...queued, id: "queued-3" }]).summary).toBe("Queued a Promi update 3 times");
    const noIdentity = activity("unproven", "self_lifecycle", { action: "cancel" }, JSON.stringify({ job: { phase: "cancelled" } }));
    expect(presentToolActivities([noIdentity]).summary).toBe("Requested cancellation of the Promi operation");
    expect(queued.result?.content[0]?.text).toContain("Operation accepted, not completed.");
  });

  it("keeps lifecycle request errors cautious and status phases in expanded descriptions", () => {
    const failed = normalizeToolActivity({ id: "failed", toolName: "self_lifecycle", input: { action: "rebuild" }, result: { content: [{ type: "text", text: "Interrupted" }], isError: true } });
    expect(presentToolActivities([failed]).activities[0]?.longDescription).toContain("the outcome may be unknown");
    const checked = activity("checked", "self_lifecycle", { action: "status" }, JSON.stringify({ supported: true, job: { action: "rebuild", phase: "succeeded" } }));
    expect(presentToolActivities([checked]).summary).toBe("Checked Promi status");
    expect(presentToolActivities([checked]).activities[0]?.longDescription).toBe("Checked Promi status · Operation finished");
  });
  it("exposes canonical target details without replacing raw gateway diagnostics", () => {
    const normalized = normalizeToolActivity({
      id: "wrapped-ui",
      toolName: "call_tools",
      input: { tool: { name: "ui" }, parameters: { file: "view.html" } },
      result: {
        content: [{ type: "text", text: "ok" }],
        details: {
          gateway: { tool: { name: "ui" } },
          target: { kind: "html_file", html: "<main>Hello</main>" },
        },
      },
    });

    expect(normalizedToolResultDetails(normalized)).toEqual({
      kind: "html_file",
      html: "<main>Hello</main>",
    });
    expect(normalized.result?.details).toHaveProperty("gateway");
  });

  it("describes chat metadata maintenance in user-facing language", () => {
    const presented = presentToolActivities([
      activity("read-info", "get_chats", {}),
      activity("write-info", "update_chats", {
        chats: [{ title: "Plugin architecture" }],
      }),
    ]);

    expect(presented.summary).toBe("Checked chats and updated chats");
    expect(presented.activities[1]?.longDescription).toBe(
      "Updated chat organization details",
    );
    expect(
      presentToolActivities([
        activity("create", "create_chats", { chats: [{ title: "Feature X" }] }),
      ]).summary,
    ).toBe("Created chats");
  });

  it("presents each consolidated chat operation by its selected kind", () => {
    const presented = presentToolActivities([
      activity("metadata", "threads_read", { kind: "metadata", all: true }),
      activity("search", "threads_read", { kind: "search", query: "release plan" }),
      activity("create", "threads_write", {
        kind: "create",
        chats: [{ title: "Next", autostart: true }],
      }),
      activity("update", "threads_write", { kind: "update", chats: [{ title: "Renamed" }] }),
      activity("send", "threads_write", {
        kind: "send",
        messages: [{
          chat_id: "eec515fb-9ca9-41a7-ab79-e23847ebf2b9",
          message: "Hello",
        }],
      }),
    ]);

    expect(presented.activities.map((item) => item.longDescription)).toEqual([
      "Listed chats",
      "Searched chats for “release plan”",
      "Created a new autostarting chat",
      "Updated chat information",
      "Sent a message to chat ebf2b9",
    ]);
  });

  it("distinguishes project-thread creation and preserves older transcript tool labels", () => {
    expect(presentToolActivities([activity("project", "threads_write", {
      kind: "create", chats: [{ title: "Implement XYZ", projectId: "project-id", autostart: false }],
    })]).summary).toBe("Created a project thread");
    expect(presentToolActivities([activity("legacy", "chats_read", { kind: "metadata", all: true })]).summary)
      .toBe("Listed chats");
  });

  it("shows project membership moves, removals, mixed creation and declined updates", () => {
    const describe = (input: unknown, payload: unknown = { updated: true }) =>
      presentToolActivities([activity("operation", "call_tools", {
        tool: { name: "threads_write" }, parameters: input,
      }, JSON.stringify(payload))]).summary;
    expect(describe({ kind: "update", chats: [{ projectId: "project-id" }] })).toBe("Moved chat to project");
    expect(describe({ kind: "update", chats: [{ projectId: null }] })).toBe("Removed chat from project");
    expect(describe({ kind: "update", chats: [{ projectId: "one" }, { projectId: "two" }] }))
      .toBe("Moved 2 chats to projects");
    expect(describe({ kind: "update", chats: [{ projectId: null }, { title: "Draft" }] }))
      .toBe("Updated 2 chats (1 project change)");
    expect(describe({ kind: "update", chats: [{ projectId: "one" }] }, { updated: false }))
      .toBe("Project move declined");
    expect(describe({ kind: "create", chats: [
      { title: "One", projectId: "project", autostart: false },
      { title: "Two", autostart: true },
    ] }, { created: true })).toBe("Created 2 new chats (1 project thread, 1 started)");
    expect(describe({ kind: "create", chats: [{ title: "One" }] }, { created: false }))
      .toBe("Didn't create chats");
  });

  it("distinguishes queued cross-chat messages and batched project changes", () => {
    const destinations = [{ chat_id: "00000000-0000-4000-8000-000000abc123", message: "Hi" }];
    expect(presentToolActivities([activity("send", "threads_write", {
      kind: "send", messages: destinations,
    }, JSON.stringify({ sent: true, deliveries: [{ status: "queued" }] }))]).summary)
      .toBe("Queued a message for chat abc123");
    const moves = (id: string) => activity(id, "threads_write", {
      kind: "update", chats: [{ projectId: "project" }],
    });
    expect(presentToolActivities([moves("a"), moves("b"), moves("c")]).summary)
      .toBe("Moved 3 chats to projects");
  });

  it("covers notification, cancellation, temporary server, inline UI and URL operations", () => {
    const describe = (name: string, input: unknown, details?: unknown) =>
      presentToolActivities([activity("one", "call_tools", {
        tool: { name }, parameters: input,
      }, "ok", details)]).summary;
    expect(describe("notify", { chatId: "000000abc123", title: "Update" }, { status: "queued" }))
      .toBe("Queued a notification for chat abc123");
    expect(describe("cancel", { id: "deferred_wait:abc" }, { cancelled: true }))
      .toBe("Cancelled scheduled return");
    expect(describe("cancel", { id: "deferred_wait:abc" }, { cancelled: false }))
      .toBe("Didn't cancel scheduled return");
    for (const [op, expected] of [
      ["start", "Started temporary tool editor"],
      ["stop", "Stopped temporary tool editor"],
      ["restart", "Restarted temporary tool editor"],
      ["list", "Listed tools on temporary tool editor"],
      ["call", "Called search on temporary tool editor"],
    ]) {
      expect(describe("temporary_tools", { op, name: "editor", tool: "search" })).toBe(expected);
    }
    expect(describe("temporary_tools", { op: "list" })).toBe("Listed temporary tools");
    expect(describe("ui", { kind: "questions", title: "Choose a plan", questions: [] }))
      .toBe("Showed questions: Choose a plan");
    expect(describe("ui", { file: "view.html", title: "Live view" }))
      .toBe("Showed an inline file: Live view");
    expect(describe("ui", { kind: "html", title: "Chart" }))
      .toBe("Showed inline HTML: Chart");
    expect(describe("url_context", { urls: ["https://example.com/a", "https://example.com/b"] }))
      .toBe("Read 2 URLs");
  });

  it("describes settings and automation operation variants and preserves legacy copy", () => {
    const summary = (name: string, input: unknown, payload?: unknown) =>
      presentToolActivities([activity("one", name, input,
        payload === undefined ? "ok" : JSON.stringify(payload))]).summary;
    expect(summary("self_config_read", { action: "search", query: "sandbox" }))
      .toBe("Searched settings for “sandbox”");
    expect(summary("self_config_read", { action: "describe", config: "core.sandbox" }))
      .toBe("Read settings for core.sandbox");
    expect(summary("self_config_read", { action: "read", config: "core.sandbox", operation: "get" }))
      .toBe("Checked core.sandbox settings");
    expect(summary("self_config_update", { config: "core.sandbox", operation: "update" },
      { message: "The user declined the settings change." })).toBe("Didn't change core.sandbox");
    expect(summary("self_config_update", { sandbox: { enabled: true } },
      { message: "Settings updated." })).toBe("Updated sandbox");
    expect(summary("automations_read", { kind: "list", query: "reports" }))
      .toBe("Searched automations for “reports”");
    for (const [kind, expected] of [["create", "Created automation"],
      ["update", "Updated automation"], ["delete", "Deleted automation"]]) {
      expect(summary("automations_write", { kind }, { written: true })).toBe(expected);
    }
    expect(summary("automations_write", { kind: "delete" }, { written: false }))
      .toBe("Automation unchanged");
    expect(presentToolActivities(["a", "b", "c"].map((id) => activity(id, "automations_write",
      { kind: "create" }, JSON.stringify({ written: true })))).summary).toBe("Created 3 automations");
    expect(summary("wait", { kind: "deferred", afterSeconds: 60 })).toBe("Scheduled a return to this chat");
    expect(summary("wait", { kind: "deferred", afterSeconds: 60, everySeconds: 21_600 })).toBe("Scheduled a repeating return to this chat");
    expect(summary("wait", { kind: "list" })).toBe("Listed scheduled returns");
  });

  it("uses present, completed and failed wording for project moves and temporary tools", () => {
    const pending = (name: string, input: unknown) => normalizeToolActivity({ id: "pending", toolName: name, input });
    const failed = (name: string, input: unknown) => normalizeToolActivity({ id: "failed", toolName: name, input,
      result: { content: [{ type: "text", text: "failed" }], isError: true } });
    const move = { kind: "update", chats: [{ projectId: "project" }] };
    expect(presentToolActivities([pending("threads_write", move)]).summary).toBe("Moving chat to project");
    expect(presentToolActivities([failed("threads_write", move)]).summary).toBe("Couldn't change project membership");
    const start = { op: "start", name: "editor" };
    expect(presentToolActivities([pending("temporary_tools", start)]).summary)
      .toBe("Starting temporary tool editor");
    expect(presentToolActivities([failed("temporary_tools", start)]).summary)
      .toBe("Couldn't start temporary tool editor");
    expect(presentToolActivities([activity("resume", "subagent_call", { resume: "worker-1" })]).summary)
      .toBe("Resumed subagent called worker-1");
  });

  it("uses specific first-party onboarding and desktop tool names", () => {
    const names = [
      ["get_onboarding_requirements", "Checked onboarding requirements"],
      ["read_onboarding", "Read onboarding answers"],
      ["update_onboarding", "Updated onboarding answers"],
      ["read_user_info", "Read personal information"],
      ["write_user_info", "Saved personal information"],
      ["save_profile_research", "Saved profile research"],
      ["submit_verification", "Checked onboarding answers"],
      ["electron_get_desktop_context", "Checked the desktop app"],
    ];
    for (const [name, expected] of names) {
      expect(presentToolActivities([activity(name!, name!, {})]).summary).toBe(expected);
    }
  });

  it("includes ranges and batch sizes in consolidated chat descriptions", () => {
    expect(presentToolActivities([
      activity("selected", "threads_read", {
        kind: "metadata",
        chat_ids: ["chat-1", "chat-2"],
      }),
    ]).summary).toBe("Read information for 2 chats");
    expect(presentToolActivities([
      activity("create", "threads_write", {
        kind: "create",
        chats: [
          { title: "One", autostart: false },
          { title: "Two", autostart: false },
        ],
      }),
    ]).summary).toBe("Created 2 new chats");
    expect(presentToolActivities([
      activity("send", "threads_write", {
        kind: "send",
        messages: [
          { chat_id: "00000000-0000-4000-8000-000000abc123", message: "One" },
          { chat_id: "00000000-0000-4000-8000-000000def456", message: "Two" },
        ],
      }),
    ]).summary).toBe("Sent 2 messages to chat abc123 and chat def456");
  });

  it("uses a generated subagent ID from completed call details", () => {
    const presented = presentToolActivities([
      activity(
        "spawn",
        "subagent_call",
        { subagent_type: "worker", prompt: "Review this" },
        "started",
        { agentId: "worker-generated" },
      ),
    ]);

    expect(presented.summary).toBe("Started new subagent called worker-generated");
  });

  it("uses canonical target details from gateway-wrapped results", () => {
    const gatewayDetails = (target: unknown) => ({
      gateway: { tool: { name: "wrapped" } },
      target,
    });

    const unchanged = activity(
      "automation-write",
      "call_tools",
      {
        tool: { name: "automations_write" },
        parameters: { kind: "update" },
      },
      "unchanged",
      gatewayDetails({ written: false }),
    );
    const declinedTrigger = activity(
      "automation-trigger",
      "call_tools",
      {
        tool: { name: "automations_trigger" },
        parameters: { id: "00000000-0000-4000-8000-000000000010" },
      },
      "declined",
      gatewayDetails({ automationName: "Review queue", triggered: false }),
    );
    const spawned = activity(
      "subagent-call",
      "call_tools",
      {
        tool: { name: "subagent_call" },
        parameters: { subagent_type: "worker", prompt: "Review this" },
      },
      "started",
      gatewayDetails({ agentId: "worker-generated" }),
    );

    expect(presentToolActivities([unchanged]).summary).toBe("Automation unchanged");
    expect(presentToolActivities([declinedTrigger]).summary).toBe("Didn't trigger Review queue");
    expect(presentToolActivities([spawned]).summary)
      .toBe("Started new subagent called worker-generated");
  });

  it("uses past-tense gateway summaries and specific detail descriptions", () => {
    const presented = presentToolActivities([
      activity("search-tools", "search_tools", { query: "canvas" }),
      activity("read-tools", "read_tools", {
        tools: [{ name: "one" }, { name: "two" }, { name: "present_item" }],
      }),
      activity("present", "present_item", {
        kind: "file",
        config: { path: "/tmp/report.md" },
      }),
    ]);

    expect(presented.summary).toBe(
      "Searched tools, read 3 tool definitions, and showed report.md",
    );
    expect(presented.activities.map((item) => item.longDescription)).toEqual([
      "Searched tools",
      "Read 3 tool definitions",
      "Showed report.md",
    ]);
    expect(presentToolActivities([
      activity("read-one", "read_tools", { tools: [{ name: "threads_read" }] }),
    ]).summary).toBe("Read a tool definition");
  });

  it("presents gateway calls as their underlying tools", () => {
    const gatewayCall = activity("gateway-read", "call_tools", {
      tool: { name: "read" },
      parameters: { path: "/some/path/abc.txt" },
    });

    expect(gatewayCall).toEqual(expect.objectContaining({
      toolName: "read",
      sourceToolName: "call_tools",
      input: { path: "/some/path/abc.txt" },
    }));
    expect(presentToolActivities([gatewayCall]).summary).toBe("Read abc.txt");
    expect(formatToolInvocation(gatewayCall.toolName, gatewayCall.input)).toBe(
      `read({
  "path": "/some/path/abc.txt"
})`,
    );
  });

  it("uses present tense while standard tools run and past tense after they settle", () => {
    const cases = [
      {
        toolName: "threads_read",
        input: { kind: "metadata", all: true },
        expected: ["Listing chats", "Listed chats", "Couldn't list chats"],
      },
      {
        toolName: "threads_read",
        input: {
          kind: "messages",
          chat_id: "eec515fb-9ca9-41a7-ab79-e23847ebf2b9",
          offset: 0,
          limit: 20,
        },
        expected: [
          "Reading messages 0–20 from chat ebf2b9",
          "Read messages 0–20 from chat ebf2b9",
          "Couldn't read messages 0–20 from chat ebf2b9",
        ],
      },
      {
        toolName: "threads_write",
        input: {
          kind: "create",
          chats: [{ title: "Say hi", autostart: true }],
        },
        expected: [
          "Creating a new autostarting chat",
          "Created a new autostarting chat",
          "Couldn't create a new autostarting chat",
        ],
      },
      {
        toolName: "threads_write",
        input: { kind: "update", chats: [{ title: "Renamed" }] },
        expected: [
          "Updating chat information",
          "Updated chat information",
          "Couldn't update chat information",
        ],
      },
      {
        toolName: "threads_write",
        input: {
          kind: "send",
          messages: [{
            chat_id: "eec515fb-9ca9-41a7-ab79-e23847ebf2b9",
            message: "Hello",
          }],
        },
        expected: [
          "Sending a message to chat ebf2b9",
          "Sent a message to chat ebf2b9",
          "Couldn't send a message to chat ebf2b9",
        ],
      },
      {
        toolName: "read",
        input: { path: "/tmp/report.md" },
        expected: ["Reading report.md", "Read report.md", "Couldn't read report.md"],
      },
      {
        toolName: "write",
        input: { path: "/tmp/report.md" },
        expected: ["Writing to report.md", "Written to report.md", "Couldn't write to report.md"],
      },
      {
        toolName: "edit",
        input: { path: "/tmp/report.md", edits: [] },
        expected: ["Editing report.md", "Edited report.md", "Couldn't edit report.md"],
      },
      {
        toolName: "find",
        input: { pattern: "*.md" },
        expected: ["Searching for “*.md”", "Searched for “*.md”", "Couldn't search for “*.md”"],
      },
      {
        toolName: "ls",
        input: { path: "/tmp" },
        expected: ["Checking inside /tmp", "Checked inside /tmp", "Couldn't check inside /tmp"],
      },
      {
        toolName: "bash",
        input: {},
        expected: ["Running a command", "Ran a command", "Couldn't run a command"],
      },
      {
        toolName: "subagent_list",
        input: {},
        expected: [
          "Listing available subagents",
          "Listed available subagents",
          "Couldn't list available subagents",
        ],
      },
      {
        toolName: "subagent_call",
        input: { id: "worker-1", subagent_type: "worker", prompt: "Review this" },
        expected: [
          "Starting new subagent called worker-1",
          "Started new subagent called worker-1",
          "Couldn't start new subagent called worker-1",
        ],
      },
      {
        toolName: "subagent_steer",
        input: { agent_id: "worker-1", message: "Focus on tests" },
        expected: [
          "Sending a message to subagent worker-1",
          "Sent a message to subagent worker-1",
          "Couldn't send a message to subagent worker-1",
        ],
      },
      {
        toolName: "subagent_check_result",
        input: { agent_id: "worker-1" },
        expected: [
          "Checking what subagent worker-1 is doing",
          "Checked what subagent worker-1 is doing",
          "Couldn't check what subagent worker-1 is doing",
        ],
      },
      {
        toolName: "wait",
        input: { kind: "seconds", seconds: 5 },
        expected: [
          "Waiting for 5 seconds",
          "Waited for 5 seconds",
          "Couldn't wait for 5 seconds",
        ],
      },
      {
        toolName: "wait",
        input: { kind: "subagents", ids: ["worker-1", "worker-2"] },
        expected: [
          "Waiting for 2 subagents",
          "Waited for 2 subagents",
          "Couldn't wait for 2 subagents",
        ],
      },
      {
        toolName: "wait",
        input: { kind: "subagents", ids: ["worker-1", "worker-2"], mode: "any" },
        expected: [
          "Waiting for any of 2 subagents",
          "Waited for any of 2 subagents",
          "Couldn't wait for any of 2 subagents",
        ],
      },
    ] as const;

    for (const { toolName, input, expected } of cases) {
      const pending = normalizeToolActivity({ id: `${toolName}-pending`, toolName, input });
      const complete = activity(`${toolName}-complete`, toolName, input);
      const failed = normalizeToolActivity({
        id: `${toolName}-failed`,
        toolName,
        input,
        result: {
          content: [{ type: "text", text: "failed" }],
          isError: true,
        },
      });
      expect([
        presentToolActivities([pending]).summary,
        presentToolActivities([complete]).summary,
        presentToolActivities([failed]).summary,
      ]).toEqual(expected);
    }
  });

  it("uses phase-aware self-reload copy", () => {
    const input = {
      tool: { name: "self_reload" },
      parameters: {},
    };
    const pending = normalizeToolActivity({
      id: "self-reload-pending",
      toolName: "call_tools",
      input,
    });
    const complete = activity("self-reload-complete", "call_tools", input);
    const failed = normalizeToolActivity({
      id: "self-reload-failed",
      toolName: "call_tools",
      input,
      result: {
        content: [{ type: "text", text: "reload failed" }],
        isError: true,
      },
    });

    expect(presentToolActivities([pending]).summary).toBe("Triggering my own rebirth");
    expect(presentToolActivities([complete]).summary).toBe("Triggered my own rebirth");
    expect(presentToolActivities([failed]).summary)
      .toBe("Couldn't trigger my own rebirth");
  });

  it("uses phase-aware self-config update copy", () => {
    const input = {
      tool: { name: "self_config_update" },
      parameters: { setting: "example", value: true },
    };
    const pending = normalizeToolActivity({
      id: "self-config-update-pending",
      toolName: "call_tools",
      input,
    });
    const complete = activity("self-config-update-complete", "call_tools", input);
    const failed = normalizeToolActivity({
      id: "self-config-update-failed",
      toolName: "call_tools",
      input,
      result: {
        content: [{ type: "text", text: "update failed" }],
        isError: true,
      },
    });

    expect(presentToolActivities([pending]).summary).toBe("Updating myself");
    expect(presentToolActivities([complete]).summary).toBe("Updated myself");
    expect(presentToolActivities([failed]).summary).toBe("Couldn't update myself");
  });

  it("uses the requested self-config copy", () => {
    const presented = presentToolActivities([
      activity("self-config", "call_tools", {
        tool: { name: "self_config_read" },
        parameters: {},
      }),
    ]);

    expect(presented.summary).toBe("Checked myself before I wrecked myself");
  });

  it("describes trusted-directory inspection as a completed check", () => {
    const presented = presentToolActivities([
      activity("trusted", "call_tools", {
        tool: { name: "trusted_directories" },
        parameters: {},
      }),
    ]);

    expect(presented.summary).toBe("Checked trusted directories");
    expect(presented.activities[0]?.longDescription)
      .toBe("Checked trusted directories");
  });

  it("tracks requested trusted-directory changes through their outcome", () => {
    const input = {
      tool: { name: "modify_trusted" },
      parameters: {
        dirs: {
          add: ["/home/example/dev/promi"],
          remove: ["/tmp/old"],
        },
      },
    };
    const pending = normalizeToolActivity({
      id: "pending-trust",
      toolName: "call_tools",
      input,
    });
    const updated = activity(
      "updated-trust",
      "call_tools",
      input,
      '{"changed":true}',
    );
    const declined = activity(
      "declined-trust",
      "call_tools",
      input,
      "The user declined the trust change.",
    );

    expect(presentToolActivities([pending]).summary)
      .toBe("Updating trusted directories");
    expect(presentToolActivities([updated]).summary)
      .toBe("Updated trusted directories");
    expect(presentToolActivities([declined]).summary)
      .toBe("Trusted directories unchanged");
  });

  it("uses compact home-relative paths when checking a directory", () => {
    const presented = presentToolActivities([
      activity("list", "ls", {
        path: "/home/example/.agents-dev/workspace",
        limit: 20,
      }),
    ]);

    expect(presented.summary).toBe("Checked inside ~/.agents-dev/workspace");
    expect(presented.activities[0]?.longDescription)
      .toBe("Checked inside ~/.agents-dev/workspace");
  });

  it("bounds find terms while preserving the start of the search", () => {
    const presented = presentToolActivities([
      activity("find", "find", {
        pattern: "a-very-long-markdown-pattern-that-keeps-going*.md",
      }),
    ]);

    expect(presented.summary).toBe("Searched for “a-very-long-markdown-patter...”");
  });

  it("presents automation listing and confirmed trigger phases", () => {
    const listed = activity("automations-read", "automations_read", { kind: "list" });
    const pending = normalizeToolActivity({
      id: "automation-trigger-pending",
      toolName: "automations_trigger",
      input: { id: "00000000-0000-4000-8000-000000000010" },
    });
    const triggered = normalizeToolActivity({
      id: "automation-trigger-complete",
      toolName: "automations_trigger",
      input: { id: "00000000-0000-4000-8000-000000000010" },
      result: {
        content: [{ type: "text", text: "{}" }],
        details: { automationName: "Review queue", triggered: true },
      },
    });

    expect(presentToolActivities([listed]).summary).toBe("Read automations");
    expect(presentToolActivities([pending]).summary).toBe("Confirming automation 000010");
    expect(presentToolActivities([triggered]).summary).toBe("Triggered Review queue");
  });

  it("shows only the filename when presenting a file", () => {
    const input = {
      kind: "file",
      config: { path: "/home/example/.agents-dev/artifacts/report.md" },
    };
    const pending = normalizeToolActivity({
      id: "present-file-pending",
      toolName: "present_item",
      input,
    });
    const complete = activity("present-file-complete", "present_item", input);

    expect(presentToolActivities([pending]).summary).toBe("Showing report.md");
    expect(presentToolActivities([complete]).summary).toBe("Showed report.md");
  });

  it("describes a presented local review with its repository path", () => {
    const input = {
      kind: "local_review",
      config: { repoPath: "/home/example/trees/sample/sample" },
    };
    const pending = normalizeToolActivity({
      id: "present-review-pending",
      toolName: "present_item",
      input,
    });
    const complete = activity("present-review-complete", "present_item", input);

    expect(presentToolActivities([pending]).summary)
      .toBe("Presenting local review for ~/trees/sample/sample");
    expect(presentToolActivities([complete]).summary)
      .toBe("Presented local review for ~/trees/sample/sample");
  });

  it("shows a concise filename and read window in expanded details", () => {
    const presented = presentToolActivities([
      activity("read-window", "read", {
        path: "/home/example/dev/promi/packages/core/src/session-store.ts",
        offset: 120,
        limit: 260,
      }),
    ]);

    expect(presented.summary).toBe("Read session-store.ts:120/260");
    expect(presented.activities[0]?.longDescription).toBe(
      "Read session-store.ts:120/260",
    );
  });

  it("names the containing skill instead of its SKILL.md file", () => {
    const presented = presentToolActivities([
      activity("read-skill", "read", {
        path: "/home/example/.agents-dev/skills/start-of-chat/SKILL.md",
      }),
    ]);

    expect(presented.summary).toBe("Read skill start-of-chat");
  });

  it("describes writes and edits by filename with diff stats when available", () => {
    const write = presentToolActivities([
      activity("write", "write", { path: "/tmp/report.md" }),
    ]);
    const edit = presentToolActivities([
      activity(
        "edit",
        "call_tools",
        {
          tool: { name: "edit" },
          parameters: { path: "/tmp/report.md", edits: [] },
        },
        "Successfully replaced 1 block",
        {
          gateway: { tool: { name: "edit" } },
          target: { diff: " context\n-old\n+new\n+another" },
        },
      ),
    ]);

    expect(write.summary).toBe("Written to report.md");
    expect(edit.summary).toBe("Edited report.md (+2/-1)");
  });

  it("counts successful and failed edits separately", () => {
    const edits = Array.from({ length: 10 }, (_, index) =>
      activity(`edit-${index}`, "edit", { path: `/tmp/file-${index}.ts` }),
    );
    edits[6] = normalizeToolActivity({
      id: "edit-6",
      toolName: "edit",
      input: { path: "/tmp/file-6.ts" },
      result: {
        content: [{ type: "text", text: "replacement did not match" }],
        isError: true,
      },
    });

    expect(presentToolActivities(edits).summary).toBe(
      "Edited 9 files and couldn't edit file-6.ts",
    );
  });

  it("uses filenames for one or two reads and a count for larger groups", () => {
    const reads = [
      activity("one", "read", { path: "/some/path/abc.txt" }),
      activity("two", "read", { path: "/some/path/xyz.md" }),
      activity("three", "read", { path: "/some/path/xyz2.md" }),
      activity("four", "read", { path: "/some/other/path/lmnop.py" }),
    ];

    expect(presentToolActivities(reads.slice(0, 1)).summary).toBe("Read abc.txt");
    expect(presentToolActivities(reads.slice(0, 2)).summary).toBe("Read abc.txt and xyz.md");
    expect(presentToolActivities(reads).summary).toBe("Read 4 files");
  });

  it("combines interleaved groups and counts websites from search results", () => {
    const searches = [1, 2, 3].map((index) =>
      normalizeToolActivity({
        id: `search-${index}`,
        toolName: "web_search",
        input: { query: `query ${index}` },
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify([
                { url: `https://example.com/${index}/1` },
                { url: `https://example.com/${index}/2` },
                { url: `https://example.com/${index}/3` },
              ]),
            },
          ],
        },
      }),
    );
    const mixed = [
      activity("read-one", "read", { path: "/some/path/abc.txt" }),
      searches[0] as NormalizedToolActivity,
      activity("read-two", "read", { path: "/some/path/xyz.md" }),
      searches[1] as NormalizedToolActivity,
      searches[2] as NormalizedToolActivity,
    ];

    expect(presentToolActivities(mixed).summary).toBe(
      "Read 2 files and searched 9 websites",
    );
  });

  it.each([
    [{}, ["Checking MCP status", "Checked MCP status", "Couldn't check MCP status"]],
    [{ server: "notion" }, ["Listing MCP server tools", "Listed MCP server tools", "Couldn't list MCP server tools"]],
    [{ search: "pages", server: "notion" }, ["Searching MCP tools for “pages”", "Searched MCP tools for “pages”", "Couldn't search MCP tools for “pages”"]],
    [{ describe: "notion_search" }, ["Reading MCP tool notion_search", "Read MCP tool notion_search", "Couldn't read MCP tool notion_search"]],
    [{ instructions: "notion" }, ["Reading MCP server instructions", "Read MCP server instructions", "Couldn't read MCP server instructions"]],
    [{ connect: "notion" }, ["Connecting to MCP server", "Connected to MCP server", "Couldn't connect to MCP server"]],
    [{ tool: "notion_search", server: "notion", args: { query: "roadmap" } }, ["Calling Search Notion", "Called Search Notion", "Couldn't call Search Notion"]],
    [{ action: "ui-messages" }, ["Checking MCP app messages", "Checked MCP app messages", "Couldn't check MCP app messages"]],
    [{ action: "auth-start", server: "notion" }, ["Starting MCP server sign-in", "Started MCP server sign-in", "Couldn't start MCP server sign-in"]],
    [{ action: "auth-complete", server: "notion", args: { code: "secret" } }, ["Completing MCP server sign-in", "Completed MCP server sign-in", "Couldn't complete MCP server sign-in"]],
  ])("presents the MCP gateway mode %#", (input, expected) => {
    const pending = normalizeToolActivity({
      id: "pending",
      toolName: "mcp",
      input,
      assistantStatus: "streaming",
    });
    const complete = activity("complete", "mcp", input);
    const failed = normalizeToolActivity({
      id: "failed",
      toolName: "mcp",
      input,
      result: {
        content: [{ type: "text", text: "failed" }],
        details: { error: "server_unavailable" },
      },
    });

    expect(presentToolActivities([pending]).summary).toBe(expected[0]);
    expect(presentToolActivities([complete]).summary).toBe(expected[1]);
    expect(presentToolActivities([failed]).summary).toBe(expected[2]);
  });

  it("prefers an MCP-provided title for resolved tool calls", () => {
    const presented = presentToolActivities([
      activity(
        "tool",
        "mcp",
        {
          tool: "example__connections_github_github_search_for_code",
          args: { query: "canvas" },
        },
        "ok",
        {
          mode: "call",
          server: "example__connections_github",
          tool: "github_search_for_code",
          title: "Search GitHub code",
        },
      ),
    ]);

    expect(presented.summary).toBe("Called Search GitHub code");
    expect(presented.activities[0]?.longDescription).toBe("Called Search GitHub code");
  });

  it("humanizes the resolved original MCP tool name when no title is available", () => {
    const presented = presentToolActivities([
      activity(
        "tool",
        "mcp",
        { tool: "example__connections_github_github_search_for_code" },
        "ok",
        {
          gateway: { tool: { name: "mcp" } },
          target: {
            mode: "call",
            server: "example__connections_github",
            tool: "github_search_for_code",
          },
        },
      ),
    ]);

    expect(presented.summary).toBe("Called Search GitHub For Code");
  });

  it("groups MCP activity by argument-selected operation", () => {
    const presented = presentToolActivities([
      activity("status", "mcp", {}),
      activity("connect-one", "mcp", { connect: "notion" }),
      activity("connect-two", "mcp", { connect: "notion" }),
    ]);

    expect(presented.summary).toBe(
      "Checked MCP status and connected to MCP server 2 times",
    );
  });

  it("presents MCP scripts with their usage message instead of exposing code", () => {
    const input = {
      usage: "Search Notion for project updates",
      code: "return await tools.call('notion_search', {});",
    };
    const pending = normalizeToolActivity({
      id: "pending-script",
      toolName: "mcpScript",
      input,
      assistantStatus: "streaming",
    });
    const complete = activity("complete-script", "mcpScript", input);
    const failed = normalizeToolActivity({
      id: "failed-script",
      toolName: "mcpScript",
      input,
      result: {
        content: [{ type: "text", text: "failed" }],
        details: { mode: "script", error: "call_failed" },
      },
    });

    expect(presentToolActivities([pending]).summary).toBe("Search Notion for project updates");
    expect(presentToolActivities([complete]).summary).toBe("Search Notion for project updates");
    expect(presentToolActivities([failed]).summary).toBe("Search Notion for project updates");
  });

  it("presents codemode scripts by their nested tool calls instead of exposing code", () => {
    const input = { code: "text(await tools.portable_echo({ text: 'x' }));" };
    const pending = normalizeToolActivity({
      id: "pending-codemode",
      toolName: "codemode",
      input,
      assistantStatus: "streaming",
    });
    const complete = normalizeToolActivity({
      id: "complete-codemode",
      toolName: "codemode",
      input,
      result: {
        content: [{ type: "text", text: "Script completed in 3ms" }],
        details: { calls: [{ id: "c/1", name: "portable_echo", status: "ok" }, { id: "c/2", name: "ls", status: "ok" }] },
      },
    });

    expect(presentToolActivities([pending]).summary).toBe("Running a script");
    expect(presentToolActivities([complete]).summary).toBe("Ran a script that called 2 tools");
    expect(presentToolActivities([complete]).summary).not.toContain("portable_echo({");
  });

  it("shows a codemode script's usage phrase, like Bash, while it runs and after", () => {
    const input = { usage: "Compare open pull requests", code: "return 1;" };
    const pending = normalizeToolActivity({
      id: "pending-usage",
      toolName: "codemode",
      input,
      assistantStatus: "streaming",
    });
    const complete = activity("complete-usage", "codemode", input);

    expect(presentToolActivities([pending]).summary).toBe("Compare open pull requests");
    expect(presentToolActivities([complete]).activities[0]?.longDescription)
      .toBe("Compare open pull requests");
  });

  it("falls back to status-aware MCP script labels for older calls without usage", () => {
    const input = { code: "return await tools.call('notion_search', {});" };
    const pending = normalizeToolActivity({
      id: "pending-script",
      toolName: "mcpScript",
      input,
      assistantStatus: "streaming",
    });
    const complete = activity("complete-script", "mcpScript", input);

    expect(presentToolActivities([pending]).summary).toBe("Running MCP script");
    expect(presentToolActivities([complete]).summary).toBe("Ran MCP script");
  });

  it("shows the Bash usage message instead of a generic command label", () => {
    const presented = presentToolActivities([
      activity("bash", "bash", {
        usage: "Try building Promi",
        command: "pnpm --filter @promi/desktop build",
      }),
    ]);

    expect(presented.summary).toBe("Try building Promi");
    expect(presented.activities[0]?.longDescription).toBe("Try building Promi");
  });

  it("collapses summaries over 128 characters to a count and the final two things", () => {
    const commands = Array.from({ length: 16 }, (_, index) =>
      activity(`command-${String(index)}`, "bash", { command: "pwd" }),
    );
    const pending = normalizeToolActivity({
      id: "inspect",
      toolName: "bash",
      input: { usage: "Inspect project roles granted to the VM service account", command: "gcloud projects get-iam-policy" },
    });
    const presented = presentToolActivities([
      activity("search", "mcp", { search: "github repository search code file contents commits" }),
      normalizeToolActivity({
        id: "list-failed",
        toolName: "mcp",
        input: { server: "github" },
        result: { content: [{ type: "text", text: "failed" }], isError: true },
      }),
      activity("read-tool", "mcp", { describe: "example__connections_github_github_search_for_code" }),
      ...commands,
      pending,
    ]);

    expect(presented.summary).toBe(
      "Did 3 things, ran 16 commands, and inspect project roles granted to the VM service account",
    );
  });

  it("uses Oxford-comma composition for three or more activity groups", () => {
    const presented = presentToolActivities([
      activity("read-one", "read", { path: "/some/path/abc.txt" }),
      activity("read-two", "read", { path: "/some/path/xyz.md" }),
      activity("search", "web_search", { query: "Promi" }, JSON.stringify([{}, {}])),
      activity("bash", "bash", { command: "pwd" }),
    ]);

    expect(presented.summary).toBe(
      "Read 2 files, searched 2 websites, and ran a command",
    );
  });

  it("cleans connector IDs and puts the operation before the service name", () => {
    expect(niceToolName("slack_2a9942b3__slack_search_messages")).toBe(
      "Search Slack Messages",
    );
    expect(
      niceToolName(
        "google_calendar_11970be8__calendar_search_accessible_events",
      ),
    ).toBe("Search Google Calendar Accessible Events");

    const presented = presentToolActivities([
      activity(
        "slack",
        "slack_2a9942b3__slack_search_messages",
        { query: "launch" },
      ),
    ]);
    expect(presented.summary).toBe("Search Slack Messages");
  });

  it("supports exact nice-name overrides without replacing normalization", () => {
    const unregister = registerNiceToolName(
      "company_abcdef12__lookup_everything",
      "Look Up Company Knowledge",
    );
    expect(niceToolName("company_abcdef12__lookup_everything")).toBe(
      "Look Up Company Knowledge",
    );
    unregister();
    expect(niceToolName("company_abcdef12__lookup_everything")).toBe(
      "Look Up Company Everything",
    );
  });

  it("surfaces aggregate progress and errors without hiding individual states", () => {
    const running = normalizeToolActivity({
      id: "running",
      toolName: "read",
      input: { path: "/tmp/running.txt" },
      assistantStatus: "streaming",
    });
    const failed = normalizeToolActivity({
      id: "failed",
      toolName: "read",
      input: { path: "/tmp/failed.txt" },
      result: { content: [{ type: "text", text: "denied" }], isError: true },
    });

    expect(presentToolActivities([failed]).status).toBe("error");
    expect(presentToolActivities([failed, running]).status).toBe("in-progress");
  });
});

describe("tool-supplied result summaries", () => {
  it("shows a plugin tool's own summary through the gateway and falls back to its name", () => {
    const summary = { "promi.presentation": { summary: '  Added task\n"ship"  ' } };
    const direct = presentToolActivities([activity("one", "task_board_add", { title: "ship" }, "ok", summary)]);
    expect(direct.summary).toBe('Added task "ship"');
    expect(direct.activities[0]?.longDescription).toBe('Added task "ship"');

    const viaGateway = presentToolActivities([activity("two", "call_tools", {
      tool: { name: "task_board_add" },
      parameters: { title: "ship" },
    }, "ok", { gateway: { tool: { name: "task_board_add" } }, target: summary })]);
    expect(viaGateway.summary).toBe('Added task "ship"');

    // No summary, a non-string summary, or a result still running: the readable tool name.
    expect(presentToolActivities([activity("three", "task_board_add", {})]).summary).toBe("Add Task Board");
    expect(presentToolActivities([activity("four", "task_board_add", {}, "ok", { "promi.presentation": { summary: 7 } })]).summary)
      .toBe("Add Task Board");
    expect(presentToolActivities([normalizeToolActivity({ id: "five", toolName: "task_board_add", input: {} })]).summary)
      .not.toContain("ship");

    const long = presentToolActivities([activity("six", "task_board_add", {}, "ok", { "promi.presentation": { summary: "x".repeat(300) } })]);
    expect(long.summary).toHaveLength(120);
    expect(long.summary.endsWith("\u2026")).toBe(true);
  });

  it("prefers existing usage over the gateway hint and keeps raw details and grouped status", () => {
    const parameters = { path: "guide.md", usage: "Read the setup guide" };
    const gateway = normalizeToolActivity({ id: "1", toolName: "call_tools", usageHint: "Check setup",
      input: { tool: { name: "read" }, parameters } });
    const direct = normalizeToolActivity({ id: "2", toolName: "read", usageHint: "Check the examples",
      input: { path: "examples.md" } });
    expect(presentToolActivities([gateway]).summary).toBe(parameters.usage);
    expect(gateway.input).toEqual(parameters);
    expect(presentToolActivities([direct]).summary).toBe("Check the examples");
    const grouped = presentToolActivities([gateway, direct, { ...direct, id: "3" }]);
    expect(grouped.status).toBe("in-progress");
    expect(grouped.activities.map(a => a.longDescription)).toEqual([parameters.usage, "Check the examples", "Check the examples"]);
    expect(presentToolActivities([activity("4", "read", { path: "guide.md", usage: "  " })]).summary).toContain("guide.md");
  });

  it("keeps Promi's own presenters ahead of a tool-supplied summary", () => {
    const result = presentToolActivities([activity("one", "bash", { command: "ls" }, "ok", { "promi.presentation": { summary: "Spoofed" } })]);
    expect(result.summary).not.toBe("Spoofed");
  });
});
