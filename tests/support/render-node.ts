import { AsyncLocalStorage } from "node:async_hooks";
import { Writable } from "node:stream";
import type { ReactNode } from "react";
import { renderToPipeableStream } from "react-dom/server";

(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;

/** The markup of a page, async parts included. The breadcrumbs read the request: `search` is its query. */
export async function renderNode(node: ReactNode, search = ""): Promise<string> {
  const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
  const { workUnitAsyncStorage } = await import("next/dist/server/app-render/work-unit-async-storage.external.js");
  const render = () => new Promise<string>((resolve, reject) => {
    let markup = "";
    const sink = new Writable({ write(chunk, _encoding, done) { markup += chunk; done(); }, final(done) { resolve(markup.replaceAll("<!-- -->", "")); done(); } });
    const stream = renderToPipeableStream(node, { onAllReady: () => { stream.pipe(sink); }, onError: reject, onShellError: reject });
  });
  return workAsyncStorage.run({ route: "/test", incrementalCache: {}, forceStatic: false, dynamicShouldError: false } as never, () =>
    workUnitAsyncStorage.run({ type: "request", phase: "render", headers: new Headers({ "x-search": search }) } as never, render)) as Promise<string>;
}
