// Peer-to-peer connections between browsers (and agent bridges) with WebRTC data channels. Browsers find each other
// through a public signalling server (PeerJS's free broker: it only passes the connection offers along, never game
// traffic) and Google's public STUN server. Over the channel the peers exchange API requests and responses:
//   {t: "req", id, req: {method, path, query, headers, body}}  →  {t: "res", id, res: {status, body, type, headers}}
// Messages longer than CHUNK characters are sent in parts: {t: "part", id, k, n, data}.

export const SIGNAL_URL = "wss://0.peerjs.com/peerjs";
export const SIGNAL_KEY = "peerjs";
export const ICE = [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }];
const CHUNK = 16000;
const HEARTBEAT_MS = 5000;

const rid = (n = 12) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join(""); };
export const newPeerId = () => "mtgarena-" + rid(14);

/** The signalling connection: registers a peer id and relays OFFER/ANSWER/CANDIDATE messages. */
class Signal {
  /** takenRetries: how often to try again (every 5 s) when the server says the id is taken, e.g. by this host's own
   *  connection from before a reload, which the server drops after a minute or so. */
  constructor(id, onMessage, onState, takenRetries = 0) { this.id = id; this.onMessage = onMessage; this.onState = onState || (() => {}); this.queue = []; this.closed = false; this.backoff = 1000; this.takenRetries = takenRetries; this.open(); }
  open() {
    if (this.closed) return;
    const ws = new WebSocket(`${SIGNAL_URL}?key=${SIGNAL_KEY}&id=${encodeURIComponent(this.id)}&token=${rid(10)}&version=1.5.4`);
    this.ws = ws;
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === "OPEN") { this.ready = true; this.backoff = 1000; this.onState("open"); for (const q of this.queue.splice(0)) ws.send(q); return; }
      if (m.type === "ID-TAKEN") {
        if (this.takenRetries-- > 0) { this.onState("waiting-for-id"); this.retrying = true; ws.close(); setTimeout(() => { this.retrying = false; this.open(); }, 5000); return; }
        this.onState("id-taken"); this.closed = true; ws.close(); return;
      }
      if (m.type === "ERROR") { this.onState("error", m.payload?.msg); return; }
      this.onMessage(m);
    };
    ws.onclose = () => {
      this.ready = false;
      clearInterval(this.hb);
      if (this.closed || this.retrying) return;
      this.onState("reconnecting");
      setTimeout(() => this.open(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 30000);
    };
    ws.onerror = () => { /* onclose follows */ };
    clearInterval(this.hb);
    this.hb = setInterval(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: "HEARTBEAT" })); }, HEARTBEAT_MS);
  }
  send(type, dst, payload) {
    const s = JSON.stringify({ type, dst, payload });
    if (this.ready && this.ws.readyState === 1) this.ws.send(s); else this.queue.push(s);
  }
  close() { this.closed = true; clearInterval(this.hb); try { this.ws.close(); } catch { /* closed */ } }
}

/** Sends a JSON message over a data channel, in parts when it is long. */
function sendMsg(dc, msg) {
  const s = JSON.stringify(msg);
  if (s.length <= CHUNK) { dc.send(s); return; }
  const n = Math.ceil(s.length / CHUNK);
  const id = msg.id ?? rid(6);
  for (let k = 0; k < n; k++) dc.send(JSON.stringify({ t: "part", id: "p" + id, k, n, data: s.slice(k * CHUNK, (k + 1) * CHUNK) }));
}

/** Reassembles parts; calls f(msg) for every whole message. */
function receiver(f) {
  const parts = new Map();
  return (e) => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.t === "part") {
      let p = parts.get(m.id);
      if (!p) { p = { got: 0, data: new Array(m.n) }; parts.set(m.id, p); }
      if (p.data[m.k] == null) { p.data[m.k] = m.data; p.got++; }
      if (p.got === m.n) { parts.delete(m.id); try { f(JSON.parse(p.data.join(""))); } catch { /* bad message */ } }
      return;
    }
    f(m);
  };
}

/**
 * The host side: accepts connections from other browsers and bridges and answers their requests with handle(req).
 * onState(state) reports the signalling state ("open", "reconnecting", "id-taken", "error").
 */
export class PeerHost {
  constructor(id, handle, onState) {
    this.id = id; this.handle = handle; this.conns = new Map();
    this.signal = new Signal(id, (m) => this.onSignal(m), onState, 30);
  }

  onSignal(m) {
    const cid = m.payload?.connectionId;
    if (!cid) return;
    if (m.type === "OFFER") this.accept(m.src, cid, m.payload.sdp);
    else if (m.type === "CANDIDATE") { const c = this.conns.get(cid); if (c && m.payload.candidate) c.pc.addIceCandidate(m.payload.candidate).catch(() => {}); }
  }

  async accept(src, cid, sdp) {
    const pc = new RTCPeerConnection({ iceServers: ICE });
    const conn = { pc, src };
    this.conns.set(cid, conn);
    pc.onicecandidate = (e) => { if (e.candidate) this.signal.send("CANDIDATE", src, { candidate: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate, type: "data", connectionId: cid }); };
    pc.onconnectionstatechange = () => { if (["failed", "closed"].includes(pc.connectionState)) this.conns.delete(cid); };
    pc.ondatachannel = (e) => {
      const dc = e.channel;
      dc.onmessage = receiver(async (msg) => {
        if (msg.t === "ping") { sendMsg(dc, { t: "pong", id: msg.id }); return; }
        if (msg.t !== "req") return;
        let res;
        try { res = await this.handle(msg.req, src); } catch (err) { res = { status: 500, body: { error: String(err?.message || err) } }; }
        if (dc.readyState === "open") sendMsg(dc, { t: "res", id: msg.id, res });
      });
    };
    await pc.setRemoteDescription(sdp);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this.signal.send("ANSWER", src, { sdp: { type: answer.type, sdp: answer.sdp }, type: "data", connectionId: cid, browser: "mtg-arena" });
  }

  close() { this.signal.close(); for (const c of this.conns.values()) c.pc.close(); }
}

/** The other side: connects to a host peer and sends it requests. */
export class PeerClient {
  constructor(hostId) {
    this.hostId = hostId; this.pending = new Map(); this.seq = 0;
    this.ready = null;
  }

  connect() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      const me = newPeerId();
      const cid = "dc_" + rid(10);
      const pc = new RTCPeerConnection({ iceServers: ICE });
      this.pc = pc;
      const fail = (why) => { this.ready = null; try { pc.close(); } catch { /* closed */ } this.signal?.close(); reject(new Error(why)); };
      const timer = setTimeout(() => fail("timed out"), 20000);
      this.signal = new Signal(me, async (m) => {
        if (m.payload?.connectionId !== cid) return;
        if (m.type === "ANSWER") await pc.setRemoteDescription(m.payload.sdp).catch(() => fail("bad answer"));
        else if (m.type === "CANDIDATE" && m.payload.candidate) pc.addIceCandidate(m.payload.candidate).catch(() => {});
        else if (m.type === "EXPIRE") fail("the host is not online");
      }, (st) => { if (st === "error") fail("signalling error"); });
      pc.onicecandidate = (e) => { if (e.candidate) this.signal.send("CANDIDATE", this.hostId, { candidate: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate, type: "data", connectionId: cid }); };
      const dc = pc.createDataChannel("arena", { ordered: true });
      this.dc = dc;
      dc.onopen = () => { clearTimeout(timer); resolve(this); };
      dc.onclose = () => { this.ready = null; for (const p of this.pending.values()) p.reject(new Error("connection closed")); this.pending.clear(); };
      dc.onmessage = receiver((msg) => {
        if (msg.t !== "res") return;
        const p = this.pending.get(msg.id);
        if (p) { this.pending.delete(msg.id); p.resolve(msg.res); }
      });
      pc.onconnectionstatechange = () => { if (pc.connectionState === "failed") fail("connection failed"); };
      pc.createOffer().then(async (offer) => {
        await pc.setLocalDescription(offer);
        this.signal.send("OFFER", this.hostId, { sdp: { type: offer.type, sdp: offer.sdp }, type: "data", connectionId: cid, label: "arena", reliable: true, serialization: "raw", browser: "mtg-arena" });
      }).catch(() => fail("could not make an offer"));
    });
    return this.ready;
  }

  async request(req, timeoutMs = 150000) {
    await this.connect();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error("the host did not answer")); }, timeoutMs);
      this.pending.set(id, { resolve: (r) => { clearTimeout(t); resolve(r); }, reject: (e) => { clearTimeout(t); reject(e); } });
      try { sendMsg(this.dc, { t: "req", id, req }); } catch (e) { this.pending.delete(id); clearTimeout(t); reject(e); }
    });
  }
}
