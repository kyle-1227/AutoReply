import { connect } from "node:net";
import { openNativePort } from "../server/native-host.js";
import { APP_VERSION } from "../extension/protocol.js";
import { pair } from "./pipe.mjs";

// Started by the browser through installer/NativeHost.cs, never by the scheduler.
// This isolated entry has no model, update, side-panel command or credential service.
export function bridge({pipe, key}) {
  const pid = Number(process.env.AUTOREPLY_BROWSER_PID);
  if (!Number.isSafeInteger(pid) || pid <= 0 || process.env.AUTOREPLY_BROWSER_KIND !== "edge")
    throw Error("unidentified_test_browser");
  const socket = connect(pipe);
  let forward;
  const port = openNativePort({
    handle: m => {
      if (!forward || m?.channel !== "managed" || !m.body) return socket.destroy();
      forward(m.body);
    },
    onClose: () => socket.destroy()
  });
  pair(socket,key,false,{
    ready(send) {
      forward = send;
      send({pid,version:APP_VERSION});
      port.send({type:"register", version:APP_VERSION});
    },
    message: m => port.send(m),
    close() { port.close(); process.stdin.destroy(); process.exitCode = 0; }
  });
}
