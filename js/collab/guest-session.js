// The guest side of a shared session: joins with an invite and follows the host's document.
import * as Y from 'yjs';
import { RelayClient } from './relay-client.js';
import * as C from './crypto.js';
import { pack, unpack, parseInvite } from './wire.js';
import { b64u, fromB64u } from './bytes.js';
import { normPerms, PERM_NONE } from './permissions.js';
import { ChunkCache } from './cdc.js';
import { cleanPresence, cleanName } from './presence-format.js';
import { PROTOCOL, ORIGIN_NET, PRESENCE_MS, Serial, Chan, msg, fragments, Reassembler, Batcher, isPath, cleanMembers } from './session.js';

/* ======================================================================
 * GUEST
 * ==================================================================== */

export class GuestSession {
  /**
   * @param {object} o
   * @param {string} o.invite
   * @param {string} o.name
   * @param {object} o.adapter
   *   onCode(code)                       safety code, while waiting for approval
   *   onAdmitted(info) · onRejected(why) · onEnd(why) · onStatus(s, detail)
   *   onFiles(files, main) · onMembers(list) · onPerms(perms)
   *   onPresence(mid, state)
   *   onDocReady(path, ydoc, name) · onNoDoc(path, why)
   *   onBlob(kind, key, bytes, meta) · onCompileStatus(s) · onDenied(path, why)
   */
  constructor(o) {
    this.o = o;
    this.a = o.adapter;
    this.name = cleanName(o.name);
    this.docs = new Map();     // path → { ydoc, ready, onUpdate }
    this.serial = new Serial();
    this.out = new Serial();
    this.batch = new Batcher((path, u) => this.send(msg('u', { path }, u)));
    this.groups = new Map();   // epoch → Chan
    this.reasmPair = new Reassembler();
    this.reasmGroup = new Reassembler();
    this.blobs = new ChunkCache(256 * 1024 * 1024);
    this.wanted = new Map();   // kind:key → manifest waiting for chunks
    this.rpcs = new Map();
    this.rpcSeq = 0;
    this.presenceTimer = 0;
    this.presenceNext = null;
    this.state = 'idle';       // idle | connecting | waiting | in | ended
    this.perms = PERM_NONE;
  }

  async start() {
    const inv = parseInvite(this.o.invite);
    this.room = inv.room;
    this.relayUrl = inv.relay;
    this.inviteKey = await C.inviteKey(inv.secret, inv.room);
    this.state = 'connecting';
    this.relay = new RelayClient({
      url: inv.relay,
      room: inv.room,
      role: 'guest',
      WebSocket: this.o.WebSocket,
      onControl: (c) => this.onControl(c),
      onBinary: (type, _from, payload) => {
        this.serial.run(() => this.onFrame(type, payload)).catch(() => {});
      },
      onStatus: (s, d) => {
        if (s === 'closed' && this.state !== 'ended') {
          const why = d || 'closed';
          this.state = 'ended';
          if (this.a.onEnd) this.a.onEnd(why === 'no-room' ? 'no-room' : why);
        }
        if (this.a.onStatus) this.a.onStatus(s, d);
      },
    });
    this.relay.connect();
  }

  async onControl(c) {
    if (c.t === 'ready') {
      // A new connection (first time or after a blip) gets a new id from the
      // relay: introduce ourselves again. With a resume token, no approval.
      this.inviteOut = new Chan(this.inviteKey, this.room, C.CH_INVITE, 'g2h', 'h2g');
      this.inviteIn = new Chan(this.inviteKey, this.room, C.CH_INVITE, 'g2h', 'h2g');
      this.pair = null;
      this.ecdh = await C.ecdhPair();
      if (!c.host) { this.hostDown = true; if (this.a.onStatus) this.a.onStatus('host-down'); return; }
      await this.sendJoin();
      return;
    }
    if (c.t === 'host') {
      this.hostDown = c.ev === 'down';
      if (this.a.onStatus) this.a.onStatus(this.hostDown ? 'host-down' : 'host-up');
      if (!this.hostDown) {
        if (!this.pair) await this.sendJoin();
        else this.resyncAll();
      }
      return;
    }
    if (c.t === 'kicked' || c.t === 'end') {
      this.finish(c.t === 'kicked' ? 'kicked' : 'end');
    }
  }

  sendJoin() {
    const join = { t: 'join', v: PROTOCOL, name: this.name, pub: b64u(this.ecdh.pub) };
    if (this.resume) join.resume = this.resume;
    else this.state = 'waiting';
    return this.out.run(async () => {
      const env = await this.inviteOut.seal(pack(join));
      this.relay.toHost(env);
    });
  }

  send(bytes) {
    return this.out.run(async () => {
      if (!this.pair || this.state === 'ended') return;
      for (const f of fragments(bytes)) this.relay.toHost(await this.pair.out.seal(f));
    });
  }

  async onFrame(type, env) {
    const h = C.peek(env);
    if (!h) return;
    let plain;
    try {
      if (h.chan === C.CH_INVITE) plain = await this.inviteIn.open(env);
      else if (h.chan === C.CH_PAIR && this.pair) plain = await this.pair.inn.open(env);
      else if (h.chan === C.CH_GROUP && type === 0x20) {
        const g = this.groups.get(h.epoch);
        if (!g) return;
        plain = await g.open(env);
      } else return;
    } catch (_) { return; }
    let parsed;
    try { parsed = unpack(plain); } catch (_) { return; }
    if (parsed.header.t === 'frag') {
      const r = h.chan === C.CH_GROUP ? this.reasmGroup : this.reasmPair;
      try { parsed = r.take(parsed.header, parsed.body); } catch (_) { parsed = null; }
      if (!parsed) return;
    }
    await this.onMessage(h.chan, parsed.header, parsed.body);
  }

  async onMessage(chan, m, body) {
    if (chan === C.CH_INVITE) {
      if (m.t === 'welcome') {
        const hostPub = fromB64u(m.pub);
        const key = await C.pairKey(this.ecdh.priv, hostPub, this.room, this.ecdh.pub, hostPub);
        this.pair = {
          out: new Chan(key, this.room, C.CH_PAIR, 'g2h', 'h2g'),
          inn: new Chan(key, this.room, C.CH_PAIR, 'g2h', 'h2g'),
        };
        if (this.a.onCode) this.a.onCode(await C.safetyCode(this.ecdh.pub, hostPub));
      } else if (m.t === 'reject') {
        this.finish(m.why === 'version' ? 'version' : 'rejected');
      }
      return;
    }
    if (chan === C.CH_PAIR) return this.onPrivate(m, body);
    return this.onGroup(m, body);
  }

  async setGroupKey(epoch, k) {
    const key = await C.groupKey(fromB64u(k), this.room, epoch);
    this.groups.set(epoch, new Chan(key, this.room, C.CH_GROUP, 'h2a', 'h2a', epoch));
    for (const e of this.groups.keys()) if (e < epoch - 1) this.groups.delete(e);
  }

  async onPrivate(m, body) {
    switch (m.t) {
      case 'admitted': {
        await this.setGroupKey(m.epoch, m.k);
        const first = !this.resume;
        this.resume = m.resume;
        this.me = { mid: String(m.mid).slice(0, 32), name: cleanName(m.name), color: /^#[0-9a-f]{3,8}$/i.test(m.color) ? m.color : '#868e96' };
        this.perms = normPerms(m.perms);
        this.state = 'in';
        if (this.a.onAdmitted) this.a.onAdmitted({ first, me: this.me, perms: this.perms, files: Array.isArray(m.files) ? m.files.filter((f) => f && isPath(f.path)) : [], main: isPath(m.main) ? m.main : null, members: cleanMembers(m.members) });
        if (m.presence && this.a.onPresence) for (const [k, v] of Object.entries(m.presence)) if (k !== this.me.mid) this.a.onPresence(k, cleanPresence(v));
        if (!first) this.resyncAll();
        if (this.presenceNext) this.flushPresence();
        return;
      }
      case 'gkey': await this.setGroupKey(m.epoch, m.k); return;
      case 'perms':
        this.perms = normPerms(m.perms);
        if (this.a.onPerms) this.a.onPerms(this.perms);
        return;
      case 'sync2': {
        const d = this.docs.get(m.path);
        if (!d) return;
        Y.applyUpdate(d.ydoc, body, ORIGIN_NET);
        // Whatever we typed that the host has not seen (offline edits).
        try {
          const mine = Y.encodeStateAsUpdate(d.ydoc, fromB64u(m.sv));
          if (Y.decodeUpdate(mine).structs.length) this.send(msg('u', { path: m.path }, mine));
        } catch (_) { /* nothing to add */ }
        if (!d.ready) {
          d.ready = true;
          if (this.a.onDocReady) this.a.onDocReady(m.path, d.ydoc, m.name);
          d.resolve(d.ydoc);
        }
        return;
      }
      case 'resync': {
        const d = this.docs.get(m.path);
        if (d) this.send(msg('sync1', { path: m.path }, Y.encodeStateVector(d.ydoc)));
        return;
      }
      case 'nodoc': {
        const d = this.docs.get(m.path);
        if (d && !d.ready) { this.docs.delete(m.path); d.reject(new Error(m.why || 'No disponible')); }
        if (this.a.onNoDoc) this.a.onNoDoc(m.path, m.why);
        return;
      }
      case 'denied':
        if (this.a.onDenied) this.a.onDenied(m.path, m.why);
        return;
      case 'rpc': {
        const r = this.rpcs.get(m.req);
        if (!r) return;
        this.rpcs.delete(m.req);
        if (m.ok) r.resolve(m.r); else r.reject(new Error(String(m.r)));
        return;
      }
      case 'chunks': this.takeChunks(m, body); return;
      case 'blob': this.takeBlob(m); return;
      case 'kicked': this.finish('kicked'); return;
      default:
    }
  }

  async onGroup(m, body) {
    switch (m.t) {
      case 'u': {
        const d = this.docs.get(m.path);
        if (d && d.ready) Y.applyUpdate(d.ydoc, body, ORIGIN_NET);
        return;
      }
      case 'P':
        if (m.m && typeof m.m === 'object' && this.a.onPresence) {
          for (const [mid, s] of Object.entries(m.m)) {
            if (this.me && mid === this.me.mid) continue;
            this.a.onPresence(mid, s ? cleanPresence(s) : null);
          }
        }
        return;
      case 'members': if (this.a.onMembers && Array.isArray(m.list)) this.a.onMembers(cleanMembers(m.list)); return;
      case 'files': if (this.a.onFiles && Array.isArray(m.files)) this.a.onFiles(m.files.filter((f) => f && isPath(f.path)), isPath(m.main) ? m.main : null); return;
      case 'chunks': this.takeChunks(m, body); return;
      case 'blob': this.takeBlob(m); return;
      case 'cs': if (this.a.onCompileStatus) this.a.onCompileStatus(m.s || {}); return;
      case 'end': this.finish('end'); return;
      default:
    }
  }

  takeChunks(m, body) {
    if (!Array.isArray(m.h) || !Array.isArray(m.s) || m.h.length !== m.s.length) return;
    let o = 0;
    for (let i = 0; i < m.h.length; i++) {
      const n = m.s[i];
      if (!(n > 0) || o + n > body.length) return;
      this.blobs.put(String(m.h[i]), body.subarray(o, o + n));
      o += n;
    }
    for (const man of [...this.wanted.values()]) this.tryBlob(man);
  }

  takeBlob(man) {
    if (!man || !Array.isArray(man.h) || !(man.total >= 0) || man.total > 512 * 1024 * 1024) return;
    const id = `${man.kind}:${man.key}`;
    this.wanted.set(id, man); // a newer manifest of the same blob replaces the older
    if (!this.tryBlob(man)) {
      const miss = this.blobs.missing(man.h);
      if (miss.length) this.send(msg('need', { h: miss }));
    }
  }

  tryBlob(man) {
    const id = `${man.kind}:${man.key}`;
    if (this.wanted.get(id) !== man) return true;
    const bytes = this.blobs.assemble(man.h, man.total);
    if (!bytes) return false;
    this.wanted.delete(id);
    if (this.a.onBlob) this.a.onBlob(man.kind, man.key, bytes, man.meta || {});
    return true;
  }

  /* ---------- the app's side ---------- */

  /** Open a project file: resolves with its Y.Doc once it holds the text. */
  openDoc(path) {
    const had = this.docs.get(path);
    if (had) return had.promise;
    const ydoc = new Y.Doc();
    const d = { ydoc, ready: false };
    d.promise = new Promise((resolve, reject) => { d.resolve = resolve; d.reject = reject; });
    d.onUpdate = (u, origin) => { if (origin !== ORIGIN_NET) this.batch.add(path, u); };
    ydoc.on('update', d.onUpdate);
    this.docs.set(path, d);
    this.send(msg('sync1', { path }));
    return d.promise;
  }

  closeDoc(path) {
    const d = this.docs.get(path);
    if (!d) return;
    this.docs.delete(path);
    d.ydoc.off('update', d.onUpdate);
    d.ydoc.destroy();
    this.send(msg('unsub', { path }));
  }

  resyncAll() {
    for (const [path, d] of this.docs) this.send(msg('sync1', { path }, Y.encodeStateVector(d.ydoc)));
    if (this.lastPresence) this.send(msg('p', { s: this.lastPresence }));
  }

  /** Where I am; sent at most ~30 times per second, always the latest. */
  setPresence(state) {
    this.presenceNext = state;
    if (this.presenceTimer) return;
    this.flushPresence();
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = 0;
      if (this.presenceNext) this.flushPresence();
    }, PRESENCE_MS);
  }

  flushPresence() {
    if (this.state !== 'in') return;
    const s = this.presenceNext;
    this.presenceNext = null;
    this.lastPresence = s;
    this.send(msg('p', { s }));
  }

  requestCompile() { return this.send(msg('compile', {})); }

  rpc(method, args, timeout = 15000) {
    const req = ++this.rpcSeq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.rpcs.delete(req); reject(new Error('El anfitrión no respondió.')); }, timeout);
      this.rpcs.set(req, {
        resolve: (v) => { clearTimeout(t); resolve(v); },
        reject: (e) => { clearTimeout(t); reject(e); },
      });
      this.send(msg('rpc', { req, m: method, a: args }));
    });
  }

  finish(why) {
    if (this.state === 'ended') return;
    this.state = 'ended';
    this.batch.clear();
    clearTimeout(this.presenceTimer);
    for (const r of this.rpcs.values()) r.reject(new Error('La sesión terminó.'));
    this.rpcs.clear();
    if (this.relay) this.relay.close();
    if (this.a.onEnd) this.a.onEnd(why);
  }

  async leave() {
    if (this.state === 'ended') return;
    try { await this.send(msg('bye', {})); } catch (_) { /* offline */ }
    await this.out.p;
    this.finish('left');
  }
}
