import type { TransitLeg } from './transit.ts';

// Only the middle leg uses this framing. The first signed reservation is a
// normal TCP record, so an unauthenticated connection cannot allocate slots.
// Thereafter each header contains a 32-bit slot and a 32-bit payload size.
// The high bit of the slot marks a reservation or its signed response.
const CONTROL = 0x80000000;
const CHUNK = 65536;
const LIMIT = 4194304;
const FIN = 0;
const PAUSE = 0xffffffff;
const RESUME = 0xfffffffe;

export interface RawLeg extends TransitLeg {
  raw(onData: (bytes: Uint8Array) => void, onDrain: () => void, onClose: () => void): void;
  writeRaw(data: Uint8Array): boolean;
  pauseInput(paused: boolean): void;
}

export class RelayChannel {
  private readonly slots = new Map<number, RelaySlot>();
  private readonly pending = new Set<RelaySlot>();
  private readonly header = new Uint8Array(8);
  private readonly fields = new DataView(this.header.buffer);
  private readonly output = new Uint8Array(CHUNK + 8);
  private readonly prefix = new DataView(this.output.buffer);
  private offset = 0;
  private remaining = 0;
  private id = 0;
  private control?: Uint8Array;
  private last = 0;
  private blocked = false;
  closed = false;

  constructor(
    private readonly wire: RawLeg,
    private readonly release: () => void,
    private readonly incoming?: (leg: RelaySlot, message: Uint8Array) => void,
  ) {
    wire.raw(
      (bytes) => this.feed(bytes),
      () => this.drain(),
      () => this.close(),
    );
  }

  open(id = this.last + 1) {
    if (this.closed || id <= this.last || id >= CONTROL || !Number.isInteger(id))
      throw Error('Invalid relay slot');
    this.last = id;
    const leg = new RelaySlot(this, id);
    this.slots.set(id, leg);
    return leg;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.release();
    this.wire.close();
    for (const leg of this.slots.values()) leg.terminate();
  }

  closeIfUnused() {
    if (!this.slots.size) this.close();
  }

  remove(leg: RelaySlot, notify: boolean) {
    this.pending.delete(leg);
    if (!this.slots.delete(leg.id)) return;
    if (notify) this.write(leg.id, FIN);
    this.closeIfUnused();
  }

  attach(id: number, message: Uint8Array) {
    if (id === 1) this.wire.send(message);
    else this.write(id | CONTROL, message.length, message);
  }

  write(id: number, size: number, data?: Uint8Array) {
    if (this.closed) return;
    if (data && data.length > CHUNK) return this.close();
    this.prefix.setUint32(0, id);
    this.prefix.setUint32(4, size);
    if (data) this.output.set(data, 8);
    this.blocked = !this.wire.writeRaw(this.output.subarray(0, 8 + (data?.length ?? 0)));
  }

  send(leg: RelaySlot, bytes: Uint8Array) {
    if (this.blocked || this.pending.size) {
      leg.enqueue(bytes);
      if (!leg.closed) this.pending.add(leg);
    } else this.write(leg.id, bytes.length, bytes);
  }

  private drain() {
    this.blocked = false;
    // Requeue at the tail after one quantum, including partially drained flows.
    while (!this.blocked && this.pending.size) {
      const leg = this.pending.values().next().value!;
      this.pending.delete(leg);
      const bytes = leg.shift();
      this.write(leg.id, bytes.length, bytes);
      if (!leg.closed && leg.queued) this.pending.add(leg);
    }
  }

  private feed(bytes: Uint8Array) {
    while (!this.closed && bytes.length) {
      if (!this.remaining) {
        const n = Math.min(8 - this.offset, bytes.length);
        this.header.set(bytes.subarray(0, n), this.offset);
        bytes = bytes.subarray(n);
        this.offset += n;
        if (this.offset < 8) return;
        this.offset = 0;
        const slot = this.fields.getUint32(0),
          size = this.fields.getUint32(4);
        this.id = slot & 0x7fffffff;
        if (!this.id) return this.close();
        if (size === FIN || size === PAUSE || size === RESUME) {
          const leg = this.slots.get(this.id);
          if (size === FIN) leg?.terminate();
          else leg?.pause(size === PAUSE);
          continue;
        }
        if (size > CHUNK) return this.close();
        this.remaining = size;
        this.control = slot & CONTROL ? new Uint8Array(size) : undefined;
      }
      const n = Math.min(bytes.length, this.remaining);
      if (!n) return;
      const part = bytes.subarray(0, n);
      bytes = bytes.subarray(n);
      const leg = this.slots.get(this.id);
      if (this.control) this.control.set(part, this.control.length - this.remaining);
      else leg?.receive(part);
      this.remaining -= n;
      if (!this.remaining && this.control) {
        if (leg) leg.reply(this.control);
        else if (this.incoming && this.id > this.last) this.incoming(this.open(this.id), this.control);
        this.control = undefined;
      }
    }
  }
}

export class RelaySlot implements TransitLeg {
  private peer?: RawLeg;
  private admit?: (bytes: number) => boolean;
  private frame?: (data: Uint8Array) => void;
  private ended?: (reason: string) => void;
  private readonly queue: Uint8Array[] = [];
  private paused = false;
  private waiting = false;
  queued = 0;
  closed = false;
  constructor(
    private channel: RelayChannel,
    readonly id: number,
  ) {}
  pauseFrames() {
    this.frame = undefined;
  }
  setHandlers(frame: (data: Uint8Array) => void, close: (reason: string) => void) {
    this.frame = frame;
    this.ended = close;
    if (this.closed) close('closed');
  }
  attach(message: Uint8Array) {
    this.channel.attach(this.id, message);
  }
  send(message: Uint8Array) {
    if (!this.closed) this.channel.write(this.id | CONTROL, message.length, message);
  }
  reply(message: Uint8Array) {
    if (this.peer || !this.frame) return this.terminate();
    this.frame(message);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.channel.remove(this, true);
  }
  terminate() {
    if (this.closed) return;
    this.closed = true;
    this.channel.remove(this, false);
    this.ended?.('closed');
  }
  pause(value: boolean) {
    this.paused = value;
    this.peer?.pauseInput(value || !!this.queued);
  }
  enqueue(bytes: Uint8Array) {
    if (this.queued + bytes.length > LIMIT || this.queue.length >= 256) {
      this.close();
      this.ended?.('backpressure');
      return;
    }
    this.queue.push(new Uint8Array(bytes));
    this.queued += bytes.length;
    this.peer?.pauseInput(true);
  }
  shift() {
    const data = this.queue.shift()!;
    this.queued -= data.length;
    if (!this.queued && !this.paused) this.peer?.pauseInput(false);
    return data;
  }
  receive(bytes: Uint8Array) {
    if (!this.peer || !this.admit) return this.terminate();
    if (!this.admit(bytes.length)) return;
    if (!this.peer.writeRaw(bytes) && !this.waiting && !this.closed) {
      this.waiting = true;
      this.channel.write(this.id, PAUSE);
    }
  }
  pipeTo(other: TransitLeg, admit: (size: number) => boolean) {
    this.peer = other as RawLeg;
    this.admit = admit;
    this.peer.raw(
      (bytes) => {
        while (bytes.length && !this.closed) {
          const chunk = bytes.subarray(0, CHUNK);
          if (!admit(chunk.length)) return;
          this.channel.send(this, chunk);
          bytes = bytes.subarray(chunk.length);
        }
      },
      () => {
        if (!this.waiting || this.closed) return;
        this.waiting = false;
        this.channel.write(this.id, RESUME);
      },
      () => this.ended?.('closed'),
    );
  }
}
