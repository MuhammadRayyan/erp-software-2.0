"use strict";
/**
 * Loaded with `node --require` before the Next.js server starts.
 *
 * Node closes any request whose body has not fully arrived within
 * `requestTimeout` (5 minutes by default) and answers 408. Next.js has no
 * setting for it, so a large backup upload on a slow connection was cut off
 * half-way. Raise the default to 2 hours; headersTimeout (60 s) still guards
 * against clients that never send their headers.
 */
const http = require("node:http");

const REQUEST_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const originalCreateServer = http.createServer;

http.createServer = function createServer(options, requestListener) {
  if (typeof options === "function" || options === undefined || options === null) {
    return originalCreateServer.call(this, { requestTimeout: REQUEST_TIMEOUT_MS }, options ?? undefined);
  }
  return originalCreateServer.call(this, { requestTimeout: REQUEST_TIMEOUT_MS, ...options }, requestListener);
};
