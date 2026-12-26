"use strict";
// Loaded with `node --require` before the server that check.mjs starts: counts the
// database queries of each request marked with an x-speed-check header, and writes
// one line per request to SPEED_QUERY_LOG. The requests come one at a time.
const http = require("node:http");
const fs = require("node:fs");
const Module = require("node:module");

let count = 0;
let texts = new Map();

const load = Module._load;
let wrapped = false;
Module._load = function (id, ...rest) {
  const loaded = load.call(this, id, ...rest);
  if (!wrapped && /better-sqlite3/.test(id) && typeof loaded === "function") {
    wrapped = true;
    const probe = new loaded(":memory:");
    const statement = Object.getPrototypeOf(probe.prepare("SELECT 1"));
    probe.close();
    for (const method of ["get", "all", "run"]) {
      const original = statement[method];
      statement[method] = function (...args) {
        count += 1;
        texts.set(this.source, (texts.get(this.source) ?? 0) + 1);
        return original.apply(this, args);
      };
    }
  }
  return loaded;
};

const createServer = http.createServer;
http.createServer = function (...args) {
  const server = createServer.apply(this, args);
  server.prependListener("request", (request, response) => {
    const label = request.headers["x-speed-check"];
    if (!label) return;
    count = 0;
    texts = new Map();
    response.once("finish", () => {
      const [text, times] = [...texts].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
      fs.appendFileSync(process.env.SPEED_QUERY_LOG, `${JSON.stringify({ label, queries: count, most: times, query: text.replace(/\s+/g, " ").trim().slice(0, 160) })}\n`);
    });
  });
  return server;
};
