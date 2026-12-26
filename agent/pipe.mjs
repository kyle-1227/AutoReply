import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { exact, label } from "../extension/core/tasks/managed-protocol.js";

function proof(key, role, a, b) {
  return createHmac("sha256", key).update(JSON.stringify([role,a,b])).digest("hex");
}
function verify(value, expected) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(expected));
}

// Both sides prove possession of the per-run pairing key before disclosing a binding.
export function pair(socket, key, server, { ready, message, close }) {
  const nonce = randomUUID();
  let challenge, buffer = "", paired = false;
  const send = value => {
    if (socket.destroyed) return;
    const line = JSON.stringify(value) + "\n";
    if (line.length > 32768 || socket.writableLength > 131072) return socket.destroy();
    socket.write(line);
  };
  function receive(value) {
    if (paired) return message(value);
    if (server && exact(value,["nonce","proof"]) && label(value.nonce) &&
        verify(value.proof, proof(key,"host",nonce,value.nonce))) {
      send({proof:proof(key,"agent",nonce,value.nonce)});
    } else if (!server && !challenge && exact(value,["challenge"]) && label(value.challenge)) {
      challenge = value.challenge;
      return send({nonce,proof:proof(key,"host",challenge,nonce)});
    } else if (server || !challenge || !exact(value,["proof"]) ||
        !verify(value.proof,proof(key,"agent",challenge,nonce))) return socket.destroy();
    paired = true;
    socket.setTimeout(0);
    ready(send);
  }
  socket.setTimeout(5000,()=>socket.destroy());
  socket.setEncoding("utf8");
  socket.on("error",()=>socket.destroy());
  socket.on("close",close);
  socket.on("data",chunk=>{
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf("\n")) >= 0) {
      if (i > 32768) return socket.destroy();
      const line = buffer.slice(0,i);
      buffer = buffer.slice(i+1);
      let value;
      try { value = JSON.parse(line); } catch { return socket.destroy(); }
      receive(value);
      if (socket.destroyed) return;
    }
    if (buffer.length > 32768) socket.destroy();
  });
  if (server) send({challenge:nonce});
}
