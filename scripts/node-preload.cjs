"use strict";
/**
 * Loaded with `node --require` before the Next.js server starts.
 *
 * 1. Long uploads. Node closes any request whose body has not fully arrived
 *    within `requestTimeout` (5 minutes by default) and answers 408. Next.js has
 *    no setting for it, so a large backup upload on a slow connection was cut
 *    off half-way. Raise the default to 2 hours; headersTimeout (60 s) still
 *    guards against clients that never send their headers.
 *
 * 2. Quick stops. On SIGTERM Next.js stops accepting connections and waits for
 *    the open ones to end. Caddy keeps its connections open and goes on sending
 *    requests over them, so with anyone using the app the wait never ended:
 *    every deploy took Docker's full 30 seconds and then killed the process. From
 *    the signal on, each answer now closes its connection and idle connections
 *    are closed, so the process ends as soon as the requests in hand are done.
 *    Caddy holds new requests until the new version answers.
 */
const http = require("node:http");

const REQUEST_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const originalCreateServer = http.createServer;

function closeConnectionsOnStop(server) {
  let stopping = false;
  server.prependListener("request", (_request, response) => {
    if (stopping && !response.headersSent) response.setHeader("Connection", "close");
  });
  process.once("SIGTERM", () => {
    stopping = true;
    server.closeIdleConnections();
    setInterval(() => server.closeIdleConnections(), 100).unref();
  });
  return server;
}

http.createServer = function createServer(options, requestListener) {
  const withDefaults = typeof options === "function" || options === undefined || options === null
    ? [{ requestTimeout: REQUEST_TIMEOUT_MS }, options ?? undefined]
    : [{ requestTimeout: REQUEST_TIMEOUT_MS, ...options }, requestListener];
  return closeConnectionsOnStop(originalCreateServer.apply(this, withDefaults));
};
