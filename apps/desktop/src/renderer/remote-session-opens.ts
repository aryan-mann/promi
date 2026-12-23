export class SupersededRemoteOpenError extends Error {
  constructor() {
    super("Conversation open was superseded");
    this.name = "SupersededRemoteOpenError";
  }
}

interface PendingOpen<Client, Remote> {
  client: Client;
  generation: number;
  lifetime: { retired: boolean };
  isCurrent: () => boolean;
  promise: Promise<Remote>;
}

/** Deduplicates same-intent opens while fencing retired selections and replaced clients. */
export class RemoteSessionOpenCoordinator<Client, Remote> {
  private readonly pending = new Map<string, PendingOpen<Client, Remote>>();
  private generation = 0;

  constructor(private readonly isCurrentClient: (client: Client) => boolean) {}

  async open(
    client: Client,
    sessionId: string,
    create: () => Promise<Remote>,
    dispose: (remote: Remote) => Promise<void>,
    isCurrent: () => boolean = () => true,
  ): Promise<Remote> {
    if (!isCurrent()) throw new SupersededRemoteOpenError();
    const generation = this.generation;
    let pending = this.pending.get(sessionId);
    // A -> B -> A is a new selection, not a duplicate of the superseded first A. An explicit
    // retirement still waits for its old owner; never race deletion against retained acquisition.
    if (pending && !pending.lifetime.retired && !pending.isCurrent()) pending = undefined;
    while (pending && (pending.client !== client || pending.generation !== generation || pending.lifetime.retired)) {
      await pending.promise.catch(() => undefined);
      if (!isCurrent() || this.generation !== generation) throw new SupersededRemoteOpenError();
      pending = this.pending.get(sessionId);
    }
    if (!pending) {
      const lifetime = { retired: false };
      const promise = create().then(async (remote) => {
        if (!this.isCurrentClient(client) || !isCurrent() || lifetime.retired || this.generation !== generation) {
          await dispose(remote).catch(() => {});
          throw new SupersededRemoteOpenError();
        }
        return remote;
      });
      const created: PendingOpen<Client, Remote> = { client, generation, lifetime, isCurrent, promise };
      pending = created;
      this.pending.set(sessionId, created);
      const clear = (): void => {
        if (this.pending.get(sessionId) === created) this.pending.delete(sessionId);
      };
      void promise.then(clear, clear);
    }
    const remote = await pending.promise;
    if (!isCurrent() || this.generation !== generation) throw new SupersededRemoteOpenError();
    return remote;
  }

  async retire(sessionId: string): Promise<void> {
    const pending = this.pending.get(sessionId);
    if (pending) pending.lifetime.retired = true;
    await pending?.promise.catch(() => undefined);
  }

  clear(): void {
    this.generation += 1;
    this.pending.clear();
  }
}
