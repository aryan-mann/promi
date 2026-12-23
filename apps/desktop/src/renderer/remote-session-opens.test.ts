import { describe, expect, it, vi } from "vitest";

import {
  RemoteSessionOpenCoordinator,
  SupersededRemoteOpenError,
} from "./remote-session-opens.js";

interface Remote {
  id: number;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("RemoteSessionOpenCoordinator", () => {
  it("shares one pending open across duplicate rapid requests", async () => {
    const client = {};
    const coordinator = new RemoteSessionOpenCoordinator<object, Remote>(() => true);
    const opened = deferred<Remote>();
    const create = vi.fn(() => opened.promise);
    const dispose = vi.fn(async () => {});

    const first = coordinator.open(client, "a", create, dispose);
    const latest = coordinator.open(client, "a", create, dispose);
    opened.resolve({ id: 1 });

    await expect(first).resolves.toEqual({ id: 1 });
    await expect(latest).resolves.toEqual({ id: 1 });
    expect(create).toHaveBeenCalledOnce();
    expect(dispose).not.toHaveBeenCalled();
  });

  it("disposes a retired pending open before allowing a replacement", async () => {
    const client = {};
    const coordinator = new RemoteSessionOpenCoordinator<object, Remote>(() => true);
    const opened = deferred<Remote>();
    const dispose = vi.fn(async () => {});
    const stale = coordinator.open(client, "a", () => opened.promise, dispose);
    const retired = coordinator.retire("a");

    opened.resolve({ id: 1 });
    await retired;
    await expect(stale).rejects.toBeInstanceOf(SupersededRemoteOpenError);
    expect(dispose).toHaveBeenCalledWith({ id: 1 });

    await expect(coordinator.open(
      client,
      "a",
      async () => ({ id: 2 }),
      dispose,
    )).resolves.toEqual({ id: 2 });
  });

  it("does not reuse a superseded A selection after navigating A to B to A", async () => {
    const client = {};
    const coordinator = new RemoteSessionOpenCoordinator<object, Remote>(() => true);
    const firstOpen = deferred<Remote>();
    let firstCurrent = true;
    const dispose = vi.fn(async () => {});
    const first = coordinator.open(client, "a", () => firstOpen.promise, dispose, () => firstCurrent);
    const rejected = expect(first).rejects.toBeInstanceOf(SupersededRemoteOpenError);
    firstCurrent = false;
    await expect(coordinator.open(client, "b", async () => ({ id: 2 }), dispose)).resolves.toEqual({ id: 2 });
    await expect(coordinator.open(client, "a", async () => ({ id: 3 }), dispose)).resolves.toEqual({ id: 3 });
    firstOpen.resolve({ id: 1 });
    await rejected;
    expect(dispose).toHaveBeenCalledWith({ id: 1 });
  });

  it("fences each duplicate caller and disposes opens invalidated by clear on the same client", async () => {
    const client = {};
    const coordinator = new RemoteSessionOpenCoordinator<object, Remote>(() => true);
    const opened = deferred<Remote>();
    const dispose = vi.fn(async () => {});
    const original = coordinator.open(client, "a", () => opened.promise, dispose);
    const rejected = expect(original).rejects.toBeInstanceOf(SupersededRemoteOpenError);
    await expect(coordinator.open(client, "a", () => opened.promise, dispose, () => false))
      .rejects.toBeInstanceOf(SupersededRemoteOpenError);
    coordinator.clear();
    const replacement = await coordinator.open(client, "a", async () => ({ id: 2 }), dispose);
    opened.resolve({ id: 1 });
    await rejected;
    expect(replacement.id).toBe(2);
    expect(dispose).toHaveBeenCalledExactlyOnceWith({ id: 1 });
  });

  it("never returns an open from a replaced client", async () => {
    const oldClient = {};
    const newClient = {};
    let currentClient = oldClient;
    const coordinator = new RemoteSessionOpenCoordinator<object, Remote>(
      (client) => client === currentClient,
    );
    const opened = deferred<Remote>();
    const dispose = vi.fn(async () => {});
    const stale = coordinator.open(oldClient, "a", () => opened.promise, dispose);

    currentClient = newClient;
    coordinator.clear();
    opened.resolve({ id: 1 });

    await expect(stale).rejects.toBeInstanceOf(SupersededRemoteOpenError);
    expect(dispose).toHaveBeenCalledWith({ id: 1 });
    await expect(coordinator.open(
      newClient,
      "a",
      async () => ({ id: 2 }),
      dispose,
    )).resolves.toEqual({ id: 2 });
  });
});
