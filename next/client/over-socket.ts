/** So long a proxy may take that never says that it knows no WebSockets. */
const OPEN_MS = 5_000;
/** So long a request takes the place of one that did not open, and then half as long again each time, to an hour. */
const FIRST_MS = 6_000, MOST_MS = 3_600_000;
/** Whether this page asked for one before, whether one opened at the last try, and how long the next request takes the place of one. */
let again = false, opened = false, stands = FIRST_MS;
/** For so long after somebody came back to the page their PC is taken to be there, if it was. */
const BACK_MS = 1_000;
let back = -BACK_MS;
globalThis.document?.addEventListener("visibilitychange", () => { back = performance.now(); });

/**
 * What a PC tells without an end, over a WebSocket, and as the answer to a request would have it. null where none opens:
 * a request then says why, or brings the same. `isThere` fails where the PC is off. It is asked before each but the first,
 * right after the page came from there, and the one for somebody who comes back, who would wait for that: a browser holds
 * WebSockets back for seconds after some that failed, Firefox for most of a minute after those of ten windows, also once
 * the PC is there again.
 */
export async function overSocket(open: () => WebSocket, isThere: () => Promise<unknown>, signal: AbortSignal): Promise<Response | null> {
  const asks = again && !(opened && performance.now() - back < BACK_MS);
  again = true;
  opened = false;
  if (asks) await isThere();
  // an old Safari throws where the page's rules name no WebSocket
  const answer = await answered(open, signal).catch(() => null);
  if (answer) { opened = true; stands = FIRST_MS; }
  return answer;
}

/**
 * Ends the request that takes its place after a while, for another try: it keeps one of the browser's six connections,
 * and with six windows on such requests nothing else goes out of any of them. The PC or the network may only have been away.
 */
export function inItsPlace(left: AbortSignal): AbortSignal {
  const over = new AbortController(), end = (): void => over.abort();
  if (left.aborted) end();
  left.addEventListener("abort", end);
  // one that was refused at once says nothing of how long the next may stand
  setTimeout(() => { if (left.aborted) return; stands = Math.min(1.5 * stands, MOST_MS); end(); }, stands);
  return over.signal;
}

/** The PC sends a few parts ahead, and one more for each that was read, so that it writes nothing for a page that does not read, as over a request (`streamed` in next/server/index.ts). */
async function answered(open: () => WebSocket, signal: AbortSignal): Promise<Response | null> {
  if (signal.aborted) return null;
  const socket = open(), parts: Uint8Array[] = [];
  let body: ReadableStreamDefaultController<Uint8Array> | undefined, came = (): void => {};
  socket.binaryType = "arraybuffer";
  socket.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => { parts.push(new Uint8Array(data)); came(); };
  return await new Promise((resolve) => {
    // at once, also where the other end does not answer to that any more
    const end = (): void => {
      socket.onclose = socket.onmessage = null;
      signal.removeEventListener("abort", end);
      clearTimeout(late);
      socket.close(1000);
      resolve(null);
      body?.close();
    };
    const late = setTimeout(end, OPEN_MS);
    signal.addEventListener("abort", end);
    socket.onclose = end;
    socket.onopen = () => {
      clearTimeout(late);
      resolve(new Response(new ReadableStream<Uint8Array>({
        start(stream) { body = stream; },
        async pull(stream) {
          while (!parts.length) await new Promise<void>((next) => { came = next; });
          stream.enqueue(parts.shift()!);
          socket.send("more");
        },
      }, { highWaterMark: 0 })));
    };
  });
}
