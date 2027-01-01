// Optional Bun preload for an idle benchmark. Count actual received payloads
// without recording any credentials, service names, or device identifiers.
const Socket = globalThis.WebSocket;
const received = { leases: 0, bytes: 0 };
globalThis.WebSocket = class extends Socket {
  constructor(...args: ConstructorParameters<typeof WebSocket>) {
    super(...args);
    this.addEventListener('message', ({ data }) => {
      if (typeof data !== 'string' || !data.startsWith('{')) return;
      if (JSON.parse(data).type === 'lease') {
        received.leases++;
        received.bytes += Buffer.byteLength(data);
      }
    });
  }
};
process.on('exit', () => console.log(JSON.stringify({ received })));
