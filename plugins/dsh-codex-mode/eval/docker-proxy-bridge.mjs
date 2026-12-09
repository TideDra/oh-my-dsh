#!/usr/bin/env node
// Lightweight transparent TCP forwarder so Docker containers (reaching 172.17.0.1 / host.docker.internal)
// can connect to a host service bound strictly to 127.0.0.1:4141.
import net from 'node:net';

const listenHost = process.env.BRIDGE_LISTEN_HOST || '172.17.0.1';
const listenPort = Number(process.env.BRIDGE_LISTEN_PORT || 4141);
const targetHost = process.env.BRIDGE_TARGET_HOST || '127.0.0.1';
const targetPort = Number(process.env.BRIDGE_TARGET_PORT || 4141);

const server = net.createServer({ noDelay: true }, (client) => {
  const upstream = net.connect({ host: targetHost, port: targetPort, noDelay: true });

  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());

  client.pipe(upstream);
  upstream.pipe(client);
});

server.on('error', (err) => {
  console.error('[proxy-bridge] server error:', err);
  process.exit(1);
});

server.listen(listenPort, listenHost, () => {
  console.log(`[proxy-bridge] forwarding ${listenHost}:${listenPort} -> ${targetHost}:${targetPort}`);
});
