(async () => {
  'use strict';
  const $ = (s) => document.querySelector(s);

  /* ---- inline SVG pieces (cburnett, Chessground default set) ---- */
  const RN = { K: 'king', Q: 'queen', R: 'rook', B: 'bishop', N: 'knight', P: 'pawn' };
  let css = '';
  for (const k in PC)
    css += `.cg-wrap piece.${k[0] === 'w' ? 'white' : 'black'}.${RN[k[1]]}{background-image:url("data:image/svg+xml,${encodeURIComponent(PC[k])}")}`;
  document.head.appendChild(Object.assign(document.createElement('style'), { textContent: css }));

  /* ---- PGN parser (runs in a Worker, self-contained) ---- */
  function makeParser(post, arr = 'white') {
    return async function (file) {
      const CH = 4 << 20,
        dec = new TextDecoder(),
        KEEP = ['Event', 'Site', 'White', 'Black'];
      let off = 0,
        buf = '',
        nofen = 0,
        n = 0,
        b = [],
        sent = 0,
        ssent = 0;
      const cmap = new Map(),
        cn = [],
        smap = new Map(),
        sn = [];
      function game(g) {
        const t = {};
        let m,
          last = 0;
        const re = /^\[(\w+)\s+"((?:[^"\\]|\\.)*)"\][ \t]*$/gm;
        while ((m = re.exec(g))) {
          t[m[1]] = m[2];
          last = re.lastIndex;
        }
        if (!t.FEN) {
          if (last) nofen++;
          return;
        } /* last = the chunk had tags, so it is a game */
        const cm = [];
        let s = g.slice(last).replace(/\{([^}]*)\}|;([^\n]*)/g, (a, x, y) => {
            cm.push(
              ((x !== undefined ? x : y) || '')
                .replace(/\[%[^\]]*\]/g, '')
                .replace(/\s+/g, ' ')
                .trim(),
            );
            return ' \u0001' + (cm.length - 1) + '\u0001 ';
          }),
          p;
        /* a line is {m: moves, c: comments, v: side lines by move index, x: marked as a bad move} */
        const root = { m: [], c: [] },
          up = [];
        let ln = root,
          intro = '';
        /* $1 to $6 are !, ?, !!, ??, !? and ?! */
        s = s
          .replace(
            /([A-Za-z\d+#])\s*\$([1-6])(?!\d)/g,
            (a, c, d) => c + ['!', '?', '!!', '??', '!?', '?!'][d - 1],
          )
          .replace(/[()]/g, ' $& ');
        /* accept castling written with zeros, and spaced move dots such as "1. ... Kd7" */
        for (const x of s
          .replace(/\$\d+/g, ' ')
          .replace(/(?<![\d-])0-0(-0)?(?![\d-])/g, (m, l) => (l ? 'O-O-O' : 'O-O'))
          .replace(/(?<![A-Za-z\d])\d+\s*\.+/g, ' ')
          .replace(/(^|\s)\.+/g, ' ')
          .split(/\s+/)) {
          if (!x) continue;
          if (x === '(') {
            const w = { m: [], c: [] },
              k = ln.m.length - 1;
            if (k >= 0) {
              if (!ln.v) ln.v = {};
              (ln.v[k] || (ln.v[k] = [])).push(w);
            }
            up.push(ln);
            ln = w;
            continue;
          }
          if (x === ')') {
            if (up.length) ln = up.pop();
            continue;
          }
          if (x.charCodeAt(0) === 1) {
            const c = cm[+x.slice(1, -1)],
              i = ln.m.length - 1;
            if (c) {
              if (i >= 0) ln.c[i] = (ln.c[i] ? ln.c[i] + ' ' : '') + c;
              else if (ln === root) intro += (intro ? ' ' : '') + c;
            }
            continue;
          }
          if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(x)) continue;
          if (!ln.m.length && /\?[!?]*$/.test(x) && !/![!?]*$/.test(x.replace(/\?!$/, '?')))
            ln.x = 1;
          const sym = x.match(/[!?]+$/);
          if (sym) (ln.a || (ln.a = {}))[ln.m.length] = sym[0];
          ln.m.push(x.replace(/[!?]+$/, ''));
        }
        if (!root.m.length) return;
        const tg = {};
        for (const k of KEEP) if (t[k] && t[k] !== '?') tg[k] = t[k];
        /* arr: which name holds the chapter ('white' or 'black'); null = default names */
        const [a, z] = arr === 'black' ? [t.Black, t.White] : [t.White, t.Black];
        const chn = arr
            ? [a, t.ChapterName, t.Event, t.StudyName, t.Section].find((v) => v && v !== '?') ||
              'Uncategorized'
            : '',
          sbn = arr
            ? z && z !== '?'
              ? z
              : 'General'
            : String(n + 1); /* no chapters: a bare number, only to tell puzzles apart */
        let ci = cmap.get(chn);
        if (ci === undefined) {
          ci = cn.length;
          cmap.set(chn, ci);
          cn.push(chn);
        }
        const sk = ci + '\u0001' + sbn;
        let si = smap.get(sk);
        if (si === undefined) {
          si = sn.length;
          smap.set(sk, si);
          sn.push([ci, sbn]);
        }
        b.push({
          id: n,
          orderIndex: n,
          ch: ci,
          sb: si,
          fen: t.FEN,
          moves: root.m,
          mc: root.c,
          v: root.v,
          a: root.a,
          intro,
          tags: tg,
        });
        n++;
      }
      while (off < file.size) {
        const ab = await file.slice(off, off + CH).arrayBuffer();
        off += ab.byteLength;
        buf += dec.decode(ab, { stream: true });
        const parts = buf.split(/\r?\n[ \t]*\r?\n(?=\[)/);
        buf = parts.pop();
        parts.forEach(game);
        post({
          type: 'batch',
          puzzles: b,
          n,
          done: off / file.size,
          chs: cn.slice(sent),
          subs: sn.slice(ssent),
        });
        sent = cn.length;
        ssent = sn.length;
        b = [];
      }
      buf += dec.decode();
      if (buf.trim()) game(buf);
      post({ type: 'batch', puzzles: b, n, done: 1, chs: cn.slice(sent), subs: sn.slice(ssent) });
      post({ type: 'end', nofen });
    };
  }

  /* ---- Storage (IndexedDB, in-memory fallback) ---- */
  let db = null,
    mem = [],
    memMeta = null,
    S = new Uint8Array(0),
    total = 0,
    cnt = { s: 0, f: 0 },
    CHN = ['Uncategorized'],
    chOf = new Uint32Array(0),
    byCh = [[]],
    chS = new Uint32Array(1),
    chF = new Uint32Array(1),
    sel = -1,
    opts = [],
    allOpt = null,
    SUB = [[0, 'General']],
    subOf = new Uint32Array(0),
    bySub = [[]],
    subsOf = [[0]],
    sopts = [],
    sAll = null;
  const rq = (r) =>
    new Promise((res, rej) => {
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  const txd = (t) =>
    new Promise((res, rej) => {
      t.oncomplete = res;
      t.onerror = t.onabort = () => rej(t.error);
    });
  /* One active tab only, so an older tab can't overwrite newer results. frozen = this tab must not save */
  let frozen = false;
  function cover(use) {
    for (const e of document.body.children) e.inert = true;
    const o = document.createElement('div'),
      c = document.createElement('div'),
      p = document.createElement('p'),
      b = document.createElement('button');
    o.style.cssText =
      'position:fixed;inset:0;z-index:90;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--bg);text-align:center';
    c.className = 'card';
    c.style.maxWidth = '340px';
    p.textContent = 'The trainer is open in another tab.';
    b.className = 'p';
    b.textContent = 'Use here';
    b.onclick = () => {
      b.disabled = true;
      use(o);
    };
    c.append(p, b);
    o.appendChild(c);
    document.body.appendChild(o);
  }
  /* another tab took over: stop everything that could save */
  function lost() {
    frozen = true;
    tok++;
    tFrom = 0;
    clearInterval(tmr);
    clearTimeout(panelT);
    cover(() => {
      try {
        sessionStorage.setItem('takeover', '1');
      } catch {}
      location.reload();
    });
  }
  const claim = (steal) =>
    new Promise((res) => {
      let held = false;
      navigator.locks
        .request('pgn-puzzle-trainer', steal ? { steal: true } : { ifAvailable: true }, (lock) => {
          held = !!lock;
          res(held);
          if (held) return new Promise(() => {});
        })
        .catch(() => {
          if (held) lost();
          else res(true);
        });
    });
  /* a banner that stays until dismissed: something could not be stored */
  function saveFailed() {
    if (document.getElementById('savewarn')) return;
    const b = document.createElement('div'),
      x = document.createElement('button');
    b.id = 'savewarn';
    b.setAttribute('role', 'alert');
    b.style.cssText =
      'position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:80;display:flex;gap:12px;align-items:center;justify-content:center;padding:10px 14px;border-radius:8px;background:#7a1414;color:#fff;font-weight:600';
    b.append(
      '⚠ Your progress isn’t being saved. Check that this browser has free storage and allows this site to store data, then reload.',
    );
    x.textContent = 'Dismiss';
    x.onclick = () => b.remove();
    b.appendChild(x);
    document.body.appendChild(b);
  }
  async function openDB(name) {
    try {
      const r = indexedDB.open(name, 3);
      r.onupgradeneeded = () => {
        const d = r.result;
        ['puz', 'prog', 'meta'].forEach((n) => d.createObjectStore(n, { keyPath: 'id' }));
      };
      db = await rq(r);
    } catch {
      db = null;
      saveFailed();
    }
  }
  async function putBatch(a) {
    if (!a.length) return;
    if (!db) {
      mem.push(...a);
      return;
    }
    const t = db.transaction('puz', 'readwrite'),
      s = t.objectStore('puz');
    a.forEach((p) => s.put(p));
    await txd(t);
  }
  async function getPuz(id) {
    return db ? rq(db.transaction('puz').objectStore('puz').get(id)) : mem[id];
  }
  async function clearAll() {
    mem = [];
    memMeta = null;
    MP.clear();
    if (db) {
      const t = db.transaction(['puz', 'prog', 'meta'], 'readwrite');
      ['puz', 'prog'].forEach((n) => t.objectStore(n).clear());
      t.objectStore('meta').delete('ch');
      await txd(t);
    }
  }
  async function saveMeta(names, ofs, subs, sofs) {
    const m = { id: 'ch', names, of: ofs, subs, sof: sofs };
    if (!db) {
      memMeta = m;
      return;
    }
    const t = db.transaction('meta', 'readwrite');
    t.objectStore('meta').put(m);
    await txd(t);
  }
  const MP = new Map();
  /* Cycle 2 onwards: only the puzzles attempted in cycle 1 (null = whole file) */
  let POOL = null,
    INP = null,
    PK = '';
  const count = () => (POOL ? POOL.length : total);
  const list = () => (sel < 0 ? POOL : byCh[sel]);
  const pre = () => (aset ? `${aset.id}:${aset.cycle || 1}:` : '');
  const mine = (k, x) => (x ? typeof k === 'string' && k.startsWith(x) : typeof k === 'number');
  async function loadProg() {
    const x = pre();
    S = new Uint8Array(total);
    cnt = { s: 0, f: 0 };
    chS = new Uint32Array(CHN.length);
    chF = new Uint32Array(CHN.length);
    const rows = db
      ? await rq(db.transaction('prog').objectStore('prog').getAll())
      : [...MP].map(([id, s]) => ({ id, s }));
    if (aset && (aset.ended || cyc() > 1) && aset.size == null) {
      const x1 = aset.own ? `${aset.id}:1:` : '';
      aset.size = rows.filter((r) => mine(r.id, x1)).length;
      saveSets();
    }
    POOL = INP = null;
    if (aset && aset.ids) {
      POOL = aset.ids.filter((i) => i < total);
      INP = new Set(POOL);
    } else if (aset && cyc() > 1) {
      const x1 = `${aset.id}:1:`;
      POOL = rows
        .filter((r) => mine(r.id, x1))
        .map((r) => (x1 ? +r.id.slice(x1.length) : r.id))
        .filter((i) => i < total)
        .sort((a, b) => a - b);
      INP = new Set(POOL);
    }
    byCh = CHN.map(() => []);
    bySub = SUB.map(() => []);
    for (let k = 0; k < count(); k++) {
      const i = POOL ? POOL[k] : k;
      byCh[chOf[i]].push(i);
      bySub[subOf[i]].push(i);
    }
    for (const r of rows) {
      if (!mine(r.id, x)) continue;
      const i = x ? +r.id.slice(x.length) : r.id;
      if (i >= total || (INP && !INP.has(i))) continue;
      S[i] = r.s;
      if (r.s === 1) {
        cnt.s++;
        chS[chOf[i]]++;
      } else {
        cnt.f++;
        chF[chOf[i]]++;
      }
    }
    PK = aset ? aset.id + ':' + cyc() : '';
  }
  async function switchProg() {
    const keep = cur;
    tok++;
    await loadProg();
    if (sel >= 0 && !byCh[sel].length) sel = -1;
    buildSel();
    stats();
    hkey = '';
    /* cycle 1 of a set stays on the puzzle already on the board, if the set can include it */
    if (
      keep >= 0 &&
      aset &&
      !aset.ended &&
      cyc() === 1 &&
      (!INP || INP.has(keep)) &&
      (sel < 0 || chOf[keep] === sel) &&
      !checkCycle() &&
      (await load(keep))
    )
      return;
    cur = -1;
    next();
  }
  function persist(id, s) {
    if (frozen) return;
    const x = pre();
    if (x) id = x + id;
    if (!db) {
      s ? MP.set(id, s) : MP.delete(id);
      return;
    }
    try {
      const t = db.transaction('prog', 'readwrite');
      s ? t.objectStore('prog').put({ id, s }) : t.objectStore('prog').delete(id);
      txd(t).catch(saveFailed);
    } catch {
      saveFailed();
    }
  }
  async function refresh() {
    total = db ? await rq(db.transaction('puz').objectStore('puz').count()) : mem.length;
    S = new Uint8Array(total);
    cnt = { s: 0, f: 0 };
    const mt = db ? await rq(db.transaction('meta').objectStore('meta').get('ch')) : memMeta;
    CHN = mt && mt.names.length ? mt.names : ['Uncategorized'];
    chOf = new Uint32Array(total);
    if (mt) chOf.set(mt.of.slice(0, total));
    byCh = CHN.map(() => []);
    SUB = mt && mt.subs && mt.subs.length ? mt.subs : [[0, 'General']];
    subOf = new Uint32Array(total);
    if (mt && mt.sof) subOf.set(mt.sof.slice(0, total));
    bySub = SUB.map(() => []);
    subsOf = CHN.map(() => []);
    SUB.forEach((s, i) => {
      if (subsOf[s[0]]) subsOf[s[0]].push(i);
    });
    chS = new Uint32Array(CHN.length);
    chF = new Uint32Array(CHN.length);
    await loadProg();
    if (sel >= CHN.length) sel = -1;
    buildSel();
    stats();
  }
  /* Starter Pack: [chapter, FEN, solution, game] */
  const PACK_CH = ['Easy', 'Intermediate', 'Advanced'];
  const SAMPLES = [
    [0, '6br/5Ppk/7p/8/8/8/8/6K1 w - - 0 1', 'f8=N#', ''],
    [0, 'kbK5/pp6/1P6/8/8/8/8/R7 w - - 0 1', 'Ra6 bxa6 b7#', ''],
    [0, '8/5P1k/5K2/8/8/8/8/8 w - - 0 1', 'f8=R Kh6 Rh8#', ''],
    [
      1,
      'r5r1/pp2kpBQ/3pn3/6q1/8/8/P4PPP/3RR1K1 w - - 0 1',
      'Rxe6+ Kxe6 Qe4+ Kd7 Qxb7+ Ke6 Re1+ Kf5 Qxf7+ Kg4 Qf3+ Kh4 Qh3#',
      'Wilhelm Steinitz - Strauss, Vienna 1860',
    ],
    [
      1,
      '2kr3r/ppp2p1p/2Bb1p2/3P4/6b1/5N2/PPP3PP/RNqQK2R b KQ - 0 1',
      'Rde8+ Bxe8 Rxe8+ Kf2 Qe3+ Kf1 Bxf3 gxf3 Bc5',
      'Henry Bird - Wilhelm Steinitz, London (6) 1866',
    ],
    [
      1,
      'r1b1kb1r/ppp2ppp/2n1p3/6B1/3P2q1/3B1N2/PPP2PPP/R2QK2R w KQkq - 0 1',
      'h3 Qxg2 Rh2 Qxh2 Nxh2 Nxd4 Bb5+',
      'Wilhelm Steinitz - Henry Bird, London (9) 1866',
    ],
    [
      2,
      'r1b1k1r1/ppppnpq1/8/n3P2p/2B4N/5QB1/P4PP1/3RR1K1 w q - 0 1',
      'e6 dxe6 Bb5+ c6 Bc7 Bd7 Bxa5 Qg4 Qd3 Nd5 Re4',
      'Wilhelm Steinitz – Philipp Meitner, Vienna 1859',
    ],
    [
      2,
      'r1r5/pp1qnkpp/4Np2/3p4/8/8/PP2QPPP/2R1R1K1 w - - 0 1',
      'Qg4 g6 Ng5+ Ke8 Rxe7+ Kf8 Rf7+ Kg8 Rg7+ Kh8 Rxh7+ Kg8 Rg7+ Kh8 Qh4+ Kxg7 Qh7+ Kf8 Qh8+ Ke7 Qg7+ Ke8 Qg8+ Ke7 Qf7+ Kd8 Qf8+ Qe8 Nf7+ Kd7 Qd6#',
      'Wilhelm Steinitz – Curt von Bardeleben, Hastings 1895',
    ],
    [
      2,
      '4r3/1kp5/1pb5/p2q1PB1/P1pP3p/2P4P/3Q3K/5R2 b - - 0 1',
      'Rg8 Re1 Qxf5 Re5 Qf3 d5 Qg3+ Kh1 Qxe5 dxc6+ Kxc6',
      'Wilhelm Steinitz – Emanuel Lasker, Moscow (3) 1896',
    ],
  ].map(([ch, fen, line, game], i) => ({
    id: i,
    orderIndex: i,
    ch,
    fen,
    moves: line.split(' '),
    tags: { Event: game },
    intro: '',
    mc: [],
  }));
  const packMeta = () => [
    PACK_CH,
    SAMPLES.map((p) => p.ch),
    SAMPLES.map((p, i) => [p.ch, `Puzzle ${(i % 3) + 1}`]),
    SAMPLES.map((p, i) => i),
  ];
  /* Swap the old 15-puzzle Starter Pack for the new one, only while nothing depends on it (no sets) */
  async function upgradePack() {
    /* Easy puzzle names gave the answers away: blank them in packs already saved */
    if (LID === 0 && db && total === 9)
      for (let i = 0; i < 3; i++) {
        const p = await getPuz(i);
        if (p && /^Tricky Mate/.test(p.tags.Event || '')) {
          p.tags.Event = '';
          await putBatch([p]);
        }
      }
    if (LID !== 0 || !db || total !== 15 || SETS.length) return;
    const p = await getPuz(0);
    if (!p || p.tags.Event !== 'Carl Hamppe - Wilhelm Steinitz, Vienna 1860') return;
    await rq(db.transaction('puz', 'readwrite').objectStore('puz').clear());
    await seed();
    await refresh();
  }
  const seed = async () => {
    await putBatch(SAMPLES);
    await saveMeta(...packMeta());
  };
  const spoils = (t, san) => {
    if (!san) return false;
    const e = san.replace(/[+#!?]/g, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(^|[^A-Za-z0-9])' + e + '([^A-Za-z0-9]|$)').test(t);
  };

  /* ---- Board & puzzle state ---- */
  const ANIM = 150; /* how long a piece takes to slide, in ms */
  const cg = Chessground($('#board'), {
    coordinates: false,
    animation: { duration: ANIM },
    highlight: { lastMove: true, check: true },
    movable: { free: false, showDests: true, events: { after: onMove } },
    draggable: { showGhost: true },
  });
  /* Keep a dragged piece on the board. Only the picture is held at the edge: letting go outside still cancels the move. */
  let pressed = false,
    realAt = null,
    box = null; /* box: the board's position, measured once per press */
  const at = (e) => (e.touches ? e.targetTouches[0] || e.changedTouches[0] : e),
    put = (o, x, y) =>
      Object.defineProperties(o, {
        clientX: { value: x, configurable: true },
        clientY: { value: y, configurable: true },
      });
  for (const t of ['mousedown', 'touchstart'])
    $('#board').addEventListener(
      t,
      () => {
        pressed = true;
        realAt = null;
        box = ($('#board cg-board') || $('#board')).getBoundingClientRect();
      },
      { capture: true, passive: true },
    );
  for (const t of ['mousemove', 'touchmove'])
    addEventListener(
      t,
      (e) => {
        if (!pressed) return;
        const p = at(e),
          r = box,
          x = p.clientX,
          y = p.clientY;
        realAt = [x, y];
        put(p, Math.min(r.right, Math.max(r.left, x)), Math.min(r.bottom, Math.max(r.top, y)));
      },
      { capture: true, passive: true },
    );
  /* a touch ends without coordinates, so hand over where the finger really was */
  for (const t of ['mouseup', 'touchend', 'touchcancel'])
    addEventListener(
      t,
      (e) => {
        let p = e.touches ? realAt : [e.clientX, e.clientY];
        if (pressed && p) {
          const r = box,
            k = r.width / 80,
            [x, y] = p;
          /* too far over the edge: report a point off the board, which cancels the drag */
          if (
            $('#board piece.dragging') &&
            (x < r.left + k || x > r.right - k || y < r.top + k || y > r.bottom - k)
          )
            p = [-1e4, -1e4];
          put(e, ...p);
        }
        pressed = false;
      },
      { capture: true, passive: true },
    );
  let mode = 'seq',
    cur = -1,
    P = [],
    chess = null,
    idx = 0,
    fens = [],
    lms = [],
    view = 0,
    busy = false,
    done = false,
    failed = false,
    user = 'white',
    tok = 0,
    cms = [],
    sns = [],
    MC = [],
    intro = '',
    introShown = false,
    puzSess = 0,
    PM = true;
  const counting = () => !!(aset && !aset.ended && aset.cur && puzSess === aset.cur.id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function say(t, c = '') {
    const m = $('#msg');
    if (m) {
      m.textContent = t;
      m.className = c;
    }
  }
  /* A puzzle's name. With chapters it carries one number only, the one within its chapter */
  function puzName(i) {
    const ch = CHN[chOf[i]];
    if (!ch) return `Puzzle ${i + 1}`;
    const sb = SUB[subOf[i]][1];
    if (/\d/.test(sb)) return `${ch} › ${sb}`;
    let k = 0;
    for (let j = 0; j <= i; j++) if (chOf[j] === chOf[i]) k++;
    return `${ch} › ${sb === 'General' ? '' : sb + ' · '}Puzzle ${k}`;
  }
  /* Status of the puzzle on the board in the current cycle */
  function showStatus() {
    /* later cycles: where this puzzle sits in the set */
    const at = aset && cyc() > 1 && POOL ? POOL.indexOf(cur) : -1,
      q = $('#pos');
    q.textContent = '';
    if (at >= 0) {
      const b = document.createElement('b');
      b.textContent = `${at + 1}/${POOL.length}`;
      q.append('Puzzle ', b, Object.assign(document.createElement('span'), { className: 'gap' }));
    }
    const e = $('#pstat'),
      v = S[cur];
    e.textContent = cur < 0 ? '' : v === 1 ? '✓ Solved' : v === 2 ? '✗ Failed' : 'Unattempted';
    e.className = v === 1 ? 'ok' : v === 2 ? 'bad' : '';
  }
  function stats() {
    if (!$('#sS')) return;
    showStatus();
    const A = sel < 0 || !byCh[sel],
      s = A ? cnt.s : chS[sel],
      f = A ? cnt.f : chF[sel];
    $('#sS').textContent = s;
    $('#sF').textContent = f;
    $('#sA').textContent = s + f ? Math.round((100 * s) / (s + f)) + '%' : '–';
    const n = cnt.s + cnt.f;
    $('#sR').textContent = !aset ? n : `${n}/${aset.ended ? (aset.size ?? 0) : count()}`;
  }
  /* Per-puzzle stopwatch: runs while a puzzle is on screen in a session and the tab is visible */
  /* unfinished times are also kept on the device, so a reload doesn't restart them */
  let kept = {};
  try {
    kept = JSON.parse(localStorage.getItem('ptime')) || {};
  } catch {}
  const spent = new Map(Object.entries(kept));
  let tKey = '',
    tFrom = 0;
  const saveSpent = () => {
    if (frozen) return;
    try {
      localStorage.setItem('ptime', JSON.stringify(Object.fromEntries(spent)));
    } catch {}
  };
  addEventListener('pagehide', () => stopClock());
  function stopClock() {
    if (tFrom) {
      spent.set(tKey, (spent.get(tKey) || 0) + Date.now() - tFrom);
      tFrom = 0;
      saveSpent();
    }
  }
  const isPaused = () => !!(aset && aset.cur && aset.cur.pausedAt);
  function startClock() {
    tKey = puzSess ? puzSess + ':' + cur : '';
    if (tKey && !document.hidden && !isPaused()) tFrom = Date.now();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopClock();
    else if (tKey && !tFrom && !isPaused() && counting() && !S[cur]) tFrom = Date.now();
  });
  function setStatus(id, s) {
    if (!counting() || (INP && !INP.has(id))) return;
    const o = S[id],
      c = chOf[id],
      u = subOf[id],
      C = aset.cur;
    if (o === s) return;
    if (C.ids) {
      if (!(id in C.was)) C.was[id] = o;
      C.ids[id] = s;
      /* the clock stops at the result: the line is solved, or the first fail */
      if (id === cur) {
        stopClock();
        (C.t || (C.t = {}))[id] = Math.round((spent.get(tKey) || 0) / 100) / 10;
        spent.delete(tKey);
        saveSpent();
        tKey = '';
      }
    }
    if (o === 1) {
      cnt.s--;
      chS[c]--;
    }
    if (o === 2) {
      cnt.f--;
      chF[c]--;
    }
    if (s === 1) {
      cnt.s++;
      chS[c]++;
    }
    if (s === 2) {
      cnt.f++;
      chF[c]++;
    }
    S[id] = s;
    persist(id, s);
    stats();
    optLabel(c);
    subLabel(u);
    record(s);
  }
  const live = () => view === fens.length - 1;
  let MAT = true;
  try {
    MAT = localStorage.getItem('material') !== '0';
  } catch {}
  /* Each side's name, the pieces it has more of than the other, and the lead in points */
  function material(fen) {
    const board = fen.split(' ')[0],
      n = (c) => board.split(c).length - 1;
    let points = 0;
    const extra = { w: [], b: [] };
    for (const [k, v] of [
      ['q', 9],
      ['r', 5],
      ['b', 3],
      ['n', 3],
      ['p', 1],
    ]) {
      const d = n(k.toUpperCase()) - n(k);
      points += d * v;
      for (let i = 0; i < Math.abs(d); i++) extra[d > 0 ? 'w' : 'b'].push(k.toUpperCase());
    }
    for (const [id, side] of [
      ['#stop', user === 'white' ? 'b' : 'w'],
      ['#sbot', user === 'white' ? 'w' : 'b'],
    ]) {
      const mat = document.createElement('span'),
        lead = side === 'w' ? points : -points;
      mat.className = 'mat';
      if (MAT)
        for (const k of extra[side])
          mat.append(
            Object.assign(new Image(), {
              alt: RN[k],
              src: 'data:image/svg+xml,' + encodeURIComponent(PC['w' + k]),
            }),
          );
      $(id).replaceChildren(
        side === 'w' ? 'White' : 'Black',
        mat,
        Object.assign(document.createElement('small'), {
          textContent: MAT && lead > 0 ? '+' + lead : '',
        }),
      );
    }
  }
  function draw() {
    material(fens[view]);
    pv = null;
    $('#steps').style.display = roView ? '' : 'none';
    const can = live() && !busy && !done && chess.turn() === user[0] && canPractice(),
      pm = PM && live() && busy && !done && canPractice() && chess.turn() !== user[0],
      dests = new Map();
    if (can)
      for (const m of chess.moves({ verbose: true })) {
        if (!dests.has(m.from)) dests.set(m.from, []);
        dests.get(m.from).push(m.to);
      }
    cg.set({
      fen: fens[view],
      turnColor: fens[view].split(' ')[1] === 'w' ? 'white' : 'black',
      lastMove: lms[view] || undefined,
      check: live() && chess.isCheck(),
      movable: { color: can || pm ? user : undefined, dests },
      premovable: { enabled: PM, showDests: true },
    });
    if (!can && !pm) cg.cancelPremove();
    $('#tick').classList.toggle('stay', stayTick && view === fens.length - 1);
    if (roView) replayTick();
    cg.setAutoShapes([]);
    note();
    warn();
  }
  function warn() {
    $('#warn').textContent =
      cur >= 0 && canPractice() && !counting() && S[cur] !== 1 && S[cur] !== 2
        ? `⚠ No session running: your progress will not be saved. ${aset ? 'Start a session' : 'Select a set and start a session'} to save it.`
        : '';
  }
  /* the line being followed and the move number it starts at */
  let LN = {},
    LS = 0;
  /* a side line that starts with the move played, unless it is marked as bad */
  function sideLine(node, k, fen, mv) {
    for (const w of (node.v && node.v[k]) || []) {
      if (!w.x)
        try {
          const x = new Chess(fen).move(w.m[0]);
          if (x.from === mv.from && x.to === mv.to && (x.promotion || '') === (mv.promotion || ''))
            return w;
        } catch {}
      const d = sideLine(w, 0, fen, mv);
      if (d) return d;
    }
  }
  function follow(w, fen) {
    const t = new Chess(fen),
      m = [];
    for (const san of w.m) {
      try {
        const x = t.move(san);
        m.push({ from: x.from, to: x.to, promotion: x.promotion });
      } catch {
        break;
      }
    }
    MC = Array.from({ length: idx }, (_, i) => MC[i] || '').concat(w.m.map((_, i) => w.c[i] || ''));
    P = P.slice(0, idx).concat(m);
    LN = w;
    LS = idx;
  }
  let hist = [],
    hp = -1,
    hkey = '',
    rev = false,
    peeking = false;
  async function load(id, revisit = false, peek = false) {
    stopClock();
    tickSq = null;
    stayTick = false;
    roView = false;
    $('#tick').classList.remove('go', 'stay');
    const r = await getPuz(id);
    let c,
      m = [];
    try {
      c = new Chess(r.fen);
      const t = new Chess(r.fen);
      for (const san of r.moves) {
        try {
          const x = t.move(san);
          m.push({ from: x.from, to: x.to, promotion: x.promotion });
        } catch {
          break;
        }
      }
    } catch {}
    if (!m.length) {
      S[id] = 3;
      return false;
    }
    tok++;
    cur = id;
    P = m;
    chess = c;
    idx = 0;
    fens = [r.fen];
    lms = [null];
    view = 0;
    busy = false;
    done = false;
    failed = false;
    rev = revisit;
    puzSess = !(S[id] === 1 || S[id] === 2) && aset && aset.cur ? aset.cur.id : 0;
    startClock();
    allLabel();
    const key = mode + '|' + sel;
    if (key !== hkey) {
      hkey = key;
      hist = [];
      hp = -1;
    }
    if (hist[hp] !== id) {
      hist.splice(hp + 1);
      hist.push(id);
      hp++;
    }
    cms = [''];
    sns = [''];
    MC = r.mc || [];
    RT = { m: r.moves, c: MC, v: r.v, a: r.a };
    LN = { v: r.v };
    LS = 0;
    intro = r.intro || '';
    introShown = !!intro && !spoils(intro, r.moves[0]);
    user = c.turn() === 'w' ? 'white' : 'black';
    /* A solved or failed puzzle reopens read-only: no second attempt in the same cycle */
    const ro = S[id] === 1 || S[id] === 2;
    /* opened from a list during a session: look, but no moves, hint or solution */
    peeking = !!(peek && !ro && aset && aset.cur);
    if (peeking) {
      done = true;
      intro = '';
    }
    if (sel >= 0) $('#sub').value = subOf[id];
    if (ro) {
      for (const mm of m) {
        const x = chess.move(mm);
        fens.push(chess.fen());
        lms.push([x.from, x.to]);
        cms.push(MC[idx] || '');
        sns.push(x.san);
        idx++;
      }
      done = true;
      roView = true;
    }
    $('#steps').style.display = ro ? '' : 'none';
    showStatus();
    cg.cancelPremove();
    cg.set({ orientation: user });
    draw();
    const tg = r.tags || {};
    const IN = $('#info');
    if (IN)
      IN.textContent =
        `${CHN[chOf[id]] ? puzName(id) : `Puzzle ${id + 1} of ${total.toLocaleString()}`} · ${user === 'white' ? 'White' : 'Black'} to move` +
        (tg.Event && tg.Event !== CHN[chOf[id]] ? ` · ${tg.Event}` : '');
    say(
      peeking
        ? 'View only. Press Next or Space to carry on with your session.'
        : ro
          ? (S[id] === 2 ? 'Failed' : 'Solved') +
            ' puzzle (read-only). Step through the moves with ◀ ▶ or the arrow keys.'
          : canPractice()
            ? `Find the best move for ${user === 'white' ? 'White' : 'Black'}`
            : noSet(),
    );
    if (ro && !peeking && chapterDone())
      say((S[id] === 2 ? 'Failed' : 'Solved') + ' puzzle (read-only). ' + chapterDone());
    return true;
  }
  function pick() {
    const L = list(),
      N = L ? L.length : total;
    if (!N) return -1;
    const at = (k) => (L ? L[k] : k);
    if (mode === 'random') {
      const s = (Math.random() * N) | 0;
      for (let k = 0; k < N; k++) {
        const i = at((s + k) % N);
        if (S[i] === 0) return i;
      }
      return -1;
    }
    const want = mode === 'failed' ? 2 : 0,
      p = L ? L.indexOf(cur) : cur;
    for (let k = 1; k <= N; k++) {
      const i = at((p + k + N) % N);
      if (S[i] === want) return i;
    }
    return -1;
  }
  /* The subchapter picker only jumps to a place in the chapter; it never limits navigation */
  let jsub = -1;
  async function openSub() {
    if (checkCycle()) return;
    if (jsub >= 0) {
      const L = bySub[jsub],
        want = mode === 'failed' ? 2 : 0;
      for (const i of [...L.filter((i) => S[i] === want), ...L]) if (await load(i)) return;
    }
    next();
  }
  async function next() {
    if (checkCycle()) return;
    for (;;) {
      const i = pick();
      if (i < 0) {
        if (checkCycle()) return;
        const L = POOL && mode !== 'failed' ? list() : null,
          N = L ? L.length : 0;
        if (N) {
          const step = mode === 'random' ? 1 + ((Math.random() * Math.max(1, N - 1)) | 0) : 1;
          if (await load(L[(L.indexOf(cur) + step) % N])) return;
        }
        if (mode === 'failed') say('No failed puzzles to review 🎉', 'ok');
        else if (chapterDone()) say(chapterDone(), 'ok');
        return;
      }
      if (await load(i)) return;
    }
  }
  /* Previous / Next: file order in sequential mode, viewing history otherwise.
   Already solved or failed puzzles reopened this way are read-only. */
  /* First unattempted puzzle in file order, across all chapters */
  async function jumpNext() {
    if (checkCycle()) return;
    if (sel >= 0) {
      sel = -1;
      jsub = -1;
      buildSel();
      stats();
    }
    for (let k = 0; k < count(); k++) {
      const i = POOL ? POOL[k] : k;
      if (S[i] !== 0 || (i === cur && done && !peeking)) continue;
      if ((i === cur && !peeking) || (await load(i))) return;
    }
    say(
      `No unsolved puzzles left in the ${aset ? `set “${aset.name}”` : `library “${LIBS.find((l) => l.id === LID)?.name}”`}.`,
      'ok',
    );
  }
  async function nav(d) {
    if (checkCycle()) return;
    if (mode === 'seq') {
      const L = list(),
        N = L ? L.length : total;
      if (POOL) {
        if (N) {
          const p = L.indexOf(cur);
          await load(L[((p < 0 && d < 0 ? 0 : p) + d + N) % N], true);
        }
        return;
      }
      for (let k = (L ? L.indexOf(cur) : cur) + d; k >= 0 && k < N; k += d)
        if (await load(L ? L[k] : k, true)) return;
      return;
    }
    const j = hp + d;
    if (j >= 0 && j < hist.length) {
      hp = j;
      await load(hist[j], true);
    } else if (d > 0) await next();
  }
  function onMove(o, d) {
    if (!live() || busy || done) return;
    const p = chess.get(o);
    if (
      p &&
      p.type === 'p' &&
      (d[1] === '8' || d[1] === '1') &&
      chess.moves({ verbose: true }).some((m) => m.from === o && m.to === d)
    )
      return promo(o, d);
    attempt(o, d);
  }
  function promo(o, d) {
    const pr = $('#promo'),
      card = document.createElement('div'),
      row = document.createElement('div'),
      side = chess.turn();
    card.className = 'pk';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Choose promotion piece');
    card.onclick = (e) => e.stopPropagation();
    card.append(Object.assign(document.createElement('b'), { textContent: 'Promote to' }), row);
    for (const k of ['q', 'r', 'b', 'n']) {
      const b = document.createElement('button'),
        name = RN[k.toUpperCase()],
        img = new Image();
      b.type = 'button';
      img.alt = '';
      img.src = 'data:image/svg+xml,' + encodeURIComponent(PC[side + k.toUpperCase()]);
      b.append(img, name[0].toUpperCase() + name.slice(1));
      b.onclick = () => {
        pr.style.display = 'none';
        attempt(o, d, k);
      };
      row.appendChild(b);
    }
    pr.textContent = '';
    pr.appendChild(card);
    pr.style.display = 'flex';
    pr.onclick = () => {
      pr.style.display = 'none';
      draw();
    };
  }
  function attempt(o, d, p) {
    const e = P[idx];
    let mv;
    try {
      mv = chess.move({ from: o, to: d, promotion: p });
    } catch {
      return draw();
    }
    const ex = mv.from === e.from && mv.to === e.to && (mv.promotion || '') === (e.promotion || ''),
      fen = fens[fens.length - 1],
      alt = ex ? null : sideLine(LN, idx - LS, fen, mv),
      ok = ex || !!alt || chess.isCheckmate();
    if (!ok) {
      sound(mv);
      chess.undo();
      if (!failed) {
        failed = true;
        setStatus(cur, 2);
      }
      flashX(d);
      say(
        counting()
          ? '✗ Not the best move. Try again (puzzle marked failed).'
          : '✗ Not the best move. Try again.',
        'bad',
      );
      /* leave the piece under the cross for a moment, then put it back */
      busy = true;
      const t = tok;
      setTimeout(() => {
        if (t !== tok) return;
        busy = false;
        cg.cancelPremove();
        draw();
      }, 400);
      return;
    }
    if (alt) follow(alt, fen);
    push(mv, ex || alt ? MC[idx] : '');
    flashTick();
    if (idx >= P.length || chess.isCheckmate()) return finish();
    say('✓ Correct!', 'ok');
    busy = true;
    draw();
    const t = tok;
    setTimeout(() => reply(t), 250);
  }
  function reply(t) {
    if (t !== tok) return;
    const e = P[idx],
      mv = chess.move(e);
    if (e.to === lms[lms.length - 1][1]) {
      $('#tick').classList.remove('go');
      tickSq = null;
    }
    cg.move(e.from, e.to);
    push(mv, MC[idx]);
    busy = false;
    if (idx >= P.length || chess.isGameOver()) return finish();
    say('Your move.');
    draw();
    /* a premove waits for the slide to end: a new move would make the piece jump */
    if (PM)
      setTimeout(() => {
        if (t === tok) cg.playPremove();
      }, ANIM);
  }
  function flashX(sq) {
    mark('#xmark', sq);
  }
  /* the tick of a solved puzzle stays on the final position until another puzzle loads */
  let tickSq = null,
    stayTick = false,
    roView = false;
  /* Read-only replay: tick the solver's move on view; it stays through the reply unless that captures the piece */
  function replayTick() {
    const e = $('#tick'),
      mine = (k) => k > 0 && fens[k - 1].split(' ')[1] === user[0];
    const sq = mine(view)
      ? lms[view][1]
      : mine(view - 1) && lms[view][1] !== lms[view - 1][1]
        ? lms[view - 1][1]
        : null;
    cancelAnimationFrame(e._r);
    e.classList.remove('go');
    e.classList.toggle('stay', !!sq);
    if (sq) placeMark(e, sq);
  }
  function placeMark(e, sq) {
    const f = sq.charCodeAt(0) - 97,
      r = +sq[1],
      w = user === 'white';
    e.style.left = (w ? f : 7 - f) * 12.5 + 8.4 + '%';
    e.style.top = (w ? 8 - r : r - 1) * 12.5 - 1 + '%';
  }
  function flashTick() {
    tickSq = lms[lms.length - 1][1];
    mark('#tick', tickSq);
  }
  /* Badge on the top-right corner of a square, in board percentages */
  function mark(id, sq) {
    const e = $(id);
    placeMark(e, sq);
    e.classList.remove('go');
    /* restart the flash on a later frame, without forcing a page layout in the middle of a move */
    cancelAnimationFrame(e._r);
    e._r = requestAnimationFrame(() => (e._r = requestAnimationFrame(() => e.classList.add('go'))));
  }
  /* Message for a finished chapter. Only when the file has several chapters and one is selected. */
  function chapterDone() {
    if (sel < 0 || CHN.length < 2) return '';
    const L = byCh[sel] || [];
    return L.length && L.every((i) => S[i] === 1 || S[i] === 2)
      ? `No puzzles left in “${CHN[sel]}”. Go to All Puzzles or choose a different chapter.`
      : '';
  }
  function finish() {
    done = true;
    busy = false;
    stayTick = !!tickSq;
    if (!failed) setStatus(cur, 1);
    say(
      failed ? (counting() ? 'Finished (counted as failed). ' : 'Finished.') : '✓ Puzzle solved!',
      'ok',
    );
    draw();
    if (checkCycle()) return;
    const left = chapterDone();
    if (left) return say((failed ? 'Finished. ' : '✓ Puzzle solved! ') + left, 'ok');
    const t = tok;
    setTimeout(() => {
      if (t === tok && live() && !pv && !dlgOpen() && AUTO) next();
    }, 580);
  }
  function hint() {
    if (!canPractice()) return say(noSet(), 'bad');
    if (!live() || busy || done) return;
    const e = P[idx];
    if (!failed) {
      failed = true;
      setStatus(cur, 2);
    }
    cg.setAutoShapes([{ orig: e.from, dest: e.to, brush: 'green' }]);
    say('Hint: play the move shown by the green arrow.');
  }
  async function solution() {
    if (busy || done || !chess) return;
    if (!canPractice()) return say(noSet(), 'bad');
    const t = tok;
    if (!failed) {
      failed = true;
      setStatus(cur, 2);
    }
    done = true;
    busy = true;
    view = fens.length - 1;
    while (idx < P.length && !chess.isGameOver()) {
      if (t !== tok) return;
      const e = P[idx],
        mv = chess.move(e);
      push(mv, MC[idx]);
      draw();
      await sleep(700);
    }
    if (t !== tok) return;
    busy = false;
    say(
      counting()
        ? 'Solution shown (puzzle counted as failed). Space for next.'
        : 'Solution shown. Space for next.',
      'bad',
    );
    draw();
    if (!checkCycle() && chapterDone()) say('Solution shown. ' + chapterDone(), 'bad');
  }
  /* stepping plays the sound of the move shown, or of the move taken back */
  function step(d) {
    if (!fens.length) return;
    /* on a side line the arrows walk along it; going back past its start returns to the game */
    if (pv) {
      const i = pv.i + d;
      if (i < 0) return draw();
      if (i >= pv.seq.length) return;
      const k = Math.max(i, pv.i);
      pv.i = i;
      playSound(pv.seq[k].san, pv.seq[k - 1].fen);
      return showLine();
    }
    const was = view;
    view = Math.max(0, Math.min(fens.length - 1, view + d));
    if (view !== was) {
      const k = Math.max(was, view),
        san = sns[k];
      sound({ san, captured: san.includes('x'), color: fens[k - 1].split(' ')[1] });
    }
    draw();
  }

  function push(mv, c) {
    sound(mv);
    fens.push(chess.fen());
    lms.push([mv.from, mv.to]);
    cms.push(c || '');
    sns.push(mv.san);
    idx++;
    view = fens.length - 1;
  }
  /* ---- Side lines, listed under the comments once a puzzle is over ---- */
  let RT = null; /* the puzzle's whole tree of lines */
  const moveNo = (fen, first) => {
    const f = fen.split(' ');
    return f[1] === 'w' ? f[5] + '. ' : first ? f[5] + '... ' : '';
  };
  /* A line from move i on, as a list of text pieces and moves. seq holds the positions up to move i,
   so that every move knows how to be reached on the board. */
  function lineParts(w, i, seq) {
    const t = new Chess(seq[seq.length - 1].fen),
      out = [];
    let first = true;
    for (let k = i; k < w.m.length; k++) {
      const at = t.fen(),
        before = seq;
      let x;
      try {
        x = t.move(w.m[k]);
      } catch {
        break;
      }
      seq = [...seq, { fen: t.fen(), lm: [x.from, x.to], san: x.san }];
      if (out.length) out.push(' ');
      out.push({
        text: moveNo(at, first) + x.san,
        ann: (w.a && w.a[k]) || (k === 0 && w.x ? '?' : ''),
        seq,
      });
      first = false;
      if (w.c && w.c[k]) {
        out.push(' ', { note: w.c[k] });
        first = true;
      }
      if (k > i)
        for (const v of (w.v && w.v[k]) || [])
          for (const [u] of choices(v, 0)) {
            out.push(' (', ...lineParts(u, 0, before), ')');
            first = true;
          }
    }
    return out;
  }
  /* every line that can be played at move i of line w */
  const choices = (w, i) => [[w, i], ...((w.v && w.v[i]) || []).flatMap((v) => choices(v, 0))];
  const plain = (parts) =>
    parts
      .map((x) => (typeof x === 'string' ? x : x.text ? x.text + x.ann : `{${x.note}}`))
      .join('');
  /* all the lines that leave the moves on the board */
  function variations() {
    let at = [[RT, 0]];
    const out = new Map(),
      seq = [{ fen: fens[0], lm: null }];
    for (let g = 1; g < fens.length && at.length; g++) {
      const next = [];
      for (const [w, i] of at.flatMap((a) => choices(...a))) {
        let x;
        try {
          x = new Chess(fens[g - 1]).move(w.m[i]);
        } catch {
          continue;
        }
        if (x.san === sns[g]) next.push([w, i + 1]);
        else {
          const parts = lineParts(w, i, seq.slice());
          out.set(g + plain(parts), parts);
        }
      }
      seq.push({ fen: fens[g], lm: lms[g], san: sns[g] });
      at = next;
    }
    return [...out.values()];
  }
  const annSpan = (a) =>
    Object.assign(document.createElement('span'), { className: 'ann', textContent: a });
  /* the symbol the PGN gives the move on the board, found by following the moves played */
  function annOf(n) {
    let at = [[RT, 0]],
      sym = '';
    for (let g = 1; g <= n && at.length; g++) {
      const next = [];
      sym = '';
      for (const [w, i] of at.flatMap((a) => choices(...a))) {
        let x;
        try {
          x = new Chess(fens[g - 1]).move(w.m[i]);
        } catch {
          continue;
        }
        if (x.san === sns[g]) {
          next.push([w, i + 1]);
          sym = sym || (w.a && w.a[i]) || '';
        }
      }
      at = next;
    }
    return sym;
  }
  /* a clicked side line: its positions, and the one on the board */
  let pv = null;
  const seqKey = (q) => q.map((x) => x.san || '').join(' ');
  function showLine() {
    const q = pv.seq[pv.i];
    material(q.fen);
    cg.set({
      fen: q.fen,
      turnColor: q.fen.split(' ')[1] === 'w' ? 'white' : 'black',
      lastMove: q.lm || undefined,
      check: new Chess(q.fen).isCheck(),
      movable: { color: undefined, dests: new Map() },
    });
    $('#tick').classList.remove('stay', 'go');
    $('#steps').style.display = '';
    const k = seqKey(pv.seq.slice(0, pv.i + 1));
    for (const b of $('#note').querySelectorAll('[data-k]'))
      b.classList.toggle('on', b.dataset.k === k);
    const back = $('#pvback');
    if (back) back.style.display = 'block';
  }
  const playSound = (san, fen) =>
    sound({ san, captured: san.includes('x'), color: fen.split(' ')[1] });
  function addVariations(n, list) {
    n.append((n.textContent ? '\n\n' : '') + 'Other variations:');
    for (const parts of list) {
      n.append('\n• ');
      for (const x of parts) {
        if (typeof x === 'string') {
          n.append(x);
          continue;
        }
        if (x.note) {
          n.append(x.note);
          continue;
        }
        const b = Object.assign(document.createElement('button'), {
          type: 'button',
          className: 'vmove',
          title: 'Show on the board',
          textContent: x.text,
        });
        b.dataset.k = seqKey(x.seq);
        if (x.ann) b.append(annSpan(x.ann));
        b.onclick = () => {
          pv = { seq: x.seq, i: x.seq.length - 1 };
          playSound(x.seq[pv.i].san, x.seq[pv.i - 1].fen);
          showLine();
        };
        n.append(b);
      }
    }
    const back = Object.assign(document.createElement('button'), {
      type: 'button',
      id: 'pvback',
      textContent: 'Back to game',
      onclick: () => draw(),
    });
    back.style.cssText = 'display:none;margin-top:8px';
    n.append(back);
  }
  function note() {
    const n = $('#note'),
      l = $('#clab');
    $('#introbtn').style.display = intro && !introShown && !done && view === 0 ? '' : 'none';
    if (view === 0) {
      l.textContent = '· Intro';
      n.textContent =
        intro && (introShown || done)
          ? intro
          : intro
            ? 'An intro note is available for this puzzle.'
            : 'No comments available';
    } else {
      l.textContent = '· After ' + sns[view];
      const sym = RT ? annOf(view) : '';
      if (sym) l.append(annSpan(sym));
      n.textContent = cms[view] || 'No comments available';
    }
    /* only when the puzzle is over, so nothing is given away while solving */
    const v = done && !busy && !peeking && RT ? variations() : [];
    if (v.length) {
      if (n.textContent === 'No comments available') n.textContent = '';
      addVariations(n, v);
    }
  }
  function chText(c) {
    if (opts[c]) opts[c].textContent = `${CHN[c]} (${chS[c] + chF[c]}/${byCh[c].length} attempted)`;
  }
  function optLabel(c) {
    chText(c);
    allLabel();
  }
  /* "All Puzzles" and the selected chapter show where the current puzzle sits; other chapters show attempts */
  let posCh = -1;
  function allLabel() {
    if (!allOpt) return;
    const p = cur < 0 ? 0 : POOL ? POOL.indexOf(cur) + 1 : cur + 1;
    allOpt.textContent = `All Puzzles (${p || '–'}/${count()})`;
    if (posCh >= 0 && posCh !== sel) chText(posCh);
    posCh = sel;
    if (sel >= 0 && byCh[sel]) {
      const t = `(${byCh[sel].indexOf(cur) + 1 || '–'}/${byCh[sel].length})`;
      if (opts[sel]) opts[sel].textContent = `${CHN[sel]} ${t}`;
      if (sAll) sAll.textContent = `All Puzzles ${t}`;
    }
  }
  function buildSel() {
    const s = $('#chap'),
      fr = document.createDocumentFragment();
    opts = [];
    /* a library without chapters goes straight to its puzzle list */
    const flat = CHN.length === 1 && CHN[0] === '';
    if (flat) sel = 0;
    s.style.display = flat ? 'none' : '';
    const mk = (v) => {
      const o = document.createElement('option');
      o.value = v;
      fr.appendChild(o);
      return o;
    };
    allOpt = mk(-1);
    CHN.forEach((_, i) => {
      if (!POOL || byCh[i].length) opts[i] = mk(i);
    });
    s.textContent = '';
    s.appendChild(fr);
    CHN.forEach((_, i) => optLabel(i));
    s.value = sel;
    buildSub();
  }
  function marks(L) {
    const a = L.map((i) => (S[i] === 1 ? '✓' : S[i] === 2 ? '✗' : '–'));
    return a.length <= 5
      ? a.join('')
      : ['✓', '✗', '–']
          .map((m) => [m, a.filter((x) => x === m).length])
          .filter((x) => x[1])
          .map((x) => x[0] + '×' + x[1])
          .join(' ');
  }
  function subText(u) {
    if (sopts[u]) sopts[u].textContent = `${SUB[u][1]} (${marks(bySub[u])})`;
  }
  function subLabel(u) {
    subText(u);
    allSubLabel();
  }
  /* counts the whole chapter, so list building calls it once, not once per entry */
  function allSubLabel() {
    allLabel();
  }
  function buildSub() {
    const s = $('#sub'),
      fr = document.createDocumentFragment();
    sopts = [];
    sAll = null;
    s.textContent = '';
    s.style.display = sel >= 0 ? '' : 'none';
    if (sel < 0) return;
    const mk = (v) => {
      const o = document.createElement('option');
      o.value = v;
      fr.appendChild(o);
      return o;
    };
    sAll = mk(-1);
    for (const u of subsOf[sel]) if (!POOL || bySub[u].length) sopts[u] = mk(u);
    s.appendChild(fr);
    for (const u of subsOf[sel]) subText(u);
    allSubLabel();
    s.value = -1;
  }
  /* ---- Import ---- */
  function bar(d, n) {
    $('#fill').style.width = Math.round(d * 100) + '%';
    $('#ptxt').textContent = `Parsed ${n.toLocaleString()} puzzles · ${Math.round(d * 100)}%`;
    const m = $('#impmsg');
    if (m) m.textContent = 'Importing… ' + $('#ptxt').textContent;
  }
  /* Every move is checked on import. A puzzle with a bad FEN or move is left out, never cut short. */
  let skipped = [],
    noFen = 0;
  function fault(p) {
    let c;
    try {
      c = new Chess(p.fen);
    } catch {
      return 'the FEN is not valid';
    }
    for (let i = 0; i < p.moves.length; i++) {
      try {
        c.move(p.moves[i]);
      } catch {
        return `move ${i + 1} “${p.moves[i]}” is illegal or unreadable`;
      }
    }
    return '';
  }
  function progress(frac, n) {
    const pc = Math.round(frac * 100);
    $('#fill').style.width = pc + '%';
    $('#ptxt').textContent = `Checking puzzles… ${n.toLocaleString()} checked · ${pc}%`;
    const b = $('#impbar'),
      m = $('#impmsg');
    if (b) b.value = pc;
    if (m) m.textContent = $('#ptxt').textContent;
  }
  async function importFile(f, arr) {
    say('Importing…');
    $('#prog').style.display = 'block';
    bar(0, 0);
    await clearAll();
    hkey = '';
    total = 0;
    sel = -1;
    jsub = -1;
    byCh = [[]];
    chS = new Uint32Array(1);
    chF = new Uint32Array(1);
    S = new Uint8Array(0);
    cnt = { s: 0, f: 0 };
    stats();
    let q = Promise.resolve(),
      over = false,
      w = null;
    const inCh = [],
      inSub = [],
      chAt = new Map(),
      subAt = new Map();
    let checked = 0,
      good = 0,
      from = 0,
      run = 0;
    skipped = [];
    noFen = 0;
    return new Promise((res, rej) => {
      const names = [],
        ofs = [],
        subs = [],
        sofs = [];
      const end = async () => {
        try {
          await q;
          await saveMeta(names, ofs, subs, sofs);
          await refresh();
          res(total);
        } catch (e) {
          rej(e);
        } finally {
          if (w) w.terminate();
        }
      };
      /* keeps the good puzzles of a batch, renumbered, with only the chapters they use */
      const check = async (list, to, mine) => {
        const keep = [],
          start = from;
        let drawn = performance.now();
        for (let i = 0; i < list.length && mine === run; i++) {
          const x = list[i],
            bad = fault(x);
          checked++;
          if (bad)
            skipped.push(
              `${!inCh[x.ch] && /^\d+$/.test(inSub[x.sb][1]) ? 'Puzzle ' + inSub[x.sb][1] : [inCh[x.ch], inSub[x.sb][1]].filter(Boolean).join(' › ')}: ${bad}`,
            );
          else {
            let c = chAt.get(x.ch);
            if (c === undefined) {
              c = names.length;
              chAt.set(x.ch, c);
              names.push(inCh[x.ch]);
            }
            let u = subAt.get(x.sb);
            if (u === undefined) {
              u = subs.length;
              subAt.set(x.sb, u);
              subs.push([c, inSub[x.sb][1]]);
            }
            ofs.push(c);
            sofs.push(u);
            keep.push({ ...x, id: good, orderIndex: good, ch: c, sb: u });
            good++;
          }
          if (performance.now() - drawn > 60 || i === list.length - 1) {
            progress(start + ((to - start) * (i + 1)) / list.length, checked);
            await new Promise((z) => setTimeout(z));
            drawn = performance.now();
          }
        }
        from = to;
        if (keep.length && mine === run) await putBatch(keep);
      };
      const handle = (m) => {
        if (m.type === 'batch') {
          inCh.push(...(m.chs || []));
          inSub.push(...(m.subs || []));
          const mine = run;
          q = q.then(() => check(m.puzzles, m.done, mine));
        } else if (m.type === 'end' && !over) {
          over = true;
          noFen = m.nofen;
          end();
        }
      };
      const inline = () => makeParser(handle, arr)(f).catch(rej);
      try {
        w = new Worker(
          URL.createObjectURL(
            new Blob(
              [
                `const makeParser=${makeParser};onmessage=e=>makeParser(postMessage,e.data.arr)(e.data.f).catch(x=>setTimeout(()=>{throw x}));`,
              ],
              { type: 'text/javascript' },
            ),
          ),
        );
        w.onmessage = (e) => handle(e.data);
        w.onerror = async (ev) => {
          ev.preventDefault();
          w.terminate();
          run++;
          await q.catch(() => {});
          await clearAll();
          q = Promise.resolve();
          names.length =
            ofs.length =
            subs.length =
            sofs.length =
            inCh.length =
            inSub.length =
            skipped.length =
              0;
          chAt.clear();
          subAt.clear();
          checked = good = from = 0;
          inline();
        };
        w.postMessage({ f, arr });
      } catch {
        inline();
      }
    });
  }

  /* ---- Sets & sessions ---- */
  let TM = (() => {
    try {
      return localStorage.getItem('timer') !== '0';
    } catch {
      return true;
    }
  })();
  let SETS = [],
    aset = null,
    tmr = null,
    ST = (() => {
      try {
        return localStorage.getItem('settotal') !== '0';
      } catch {
        return true;
      }
    })();
  const cyc = () => aset.cycle || 1;
  const ttl = () => 'Set total';
  const cycles = (x) => [
    ...(x.past || []),
    { n: x.cycle || 1, sessions: x.sessions, sol: x.sol, fail: x.fail },
  ];
  const canPlay = () => !!aset && !aset.ended;
  const canPractice = () => !aset || !aset.ended;
  const noSet = () => 'This cycle has ended (view-only). Start the next cycle to repeat the set.';
  const pct = (s, f) => (s + f ? Math.round((100 * s) / (s + f)) + '%' : '–');
  const fmt = (t) => {
    t = Math.max(0, t);
    return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
  };
  const dt = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const mkb = (p, t, f) => {
    const b = document.createElement('button');
    b.textContent = t;
    b.onclick = f;
    p.appendChild(b);
  };
  async function saveSets() {
    if (!db || frozen) return;
    try {
      const t = db.transaction('meta', 'readwrite');
      t.objectStore('meta').put({ id: 'sets', list: SETS, active: aset ? aset.id : null });
      await txd(t);
    } catch {
      saveFailed();
    }
  }
  async function loadSets() {
    const r = db ? await rq(db.transaction('meta').objectStore('meta').get('sets')) : null;
    SETS = r ? r.list : [];
    for (const s of SETS) {
      s.sol = s.sessions.reduce((x, c) => x + c.sol, 0) + (s.cur ? s.cur.sol : 0);
      s.fail = s.sessions.reduce((x, c) => x + c.fail, 0) + (s.cur ? s.cur.fail : 0);
    }
    aset = SETS.find((s) => r && s.id === r.active) || null;
    renderSet();
    if (aset && aset.cur) {
      if (aset.cur.dur && !aset.cur.pausedAt && Date.now() >= aset.cur.start + aset.cur.dur * 1000)
        endSession(true);
      else runTimer();
    }
  }
  function dlg(text, o = {}) {
    return new Promise((res) => {
      const d = $('#dlg'),
        b = document.createElement('div'),
        p = document.createElement('p'),
        r = document.createElement('div');
      d.textContent = '';
      d.style.display = 'flex';
      b.className = 'card';
      p.textContent = text;
      b.appendChild(p);
      r.className = 'row';
      let i = null;
      if (o.input) {
        i = document.createElement('input');
        i.type = o.input;
        i.value = o.val || '';
        if (o.input === 'number') {
          i.min = 1;
          i.max = 600;
        } else i.maxLength = 60;
        b.appendChild(i);
      }
      const end = (v) => {
        d.style.display = 'none';
        res(v);
      };
      d.cancel = () => end(null);
      mkb(r, o.ok || 'OK', () => end(i ? i.value : true));
      r.firstChild.className = 'p';
      if (o.neutral) {
        r.firstChild.className = '';
        r.firstChild.style.background = 'var(--bd)';
      }
      if (/^(Delete|Reset)/.test(o.ok || ''))
        r.firstChild.style.cssText = 'background:#a4564f;border-color:#a4564f;color:#fff';
      if (o.alt) {
        mkb(r, o.alt, () => end('alt'));
        r.lastChild.className = 'o';
      }
      if (!o.single) mkb(r, 'Cancel', () => end(null));
      if (i)
        i.onkeydown = (e) => {
          if (e.key === 'Enter') r.firstChild.click();
        };
      b.appendChild(r);
      d.appendChild(b);
      if (i) i.focus();
    });
  }
  function record(s) {
    if (!canPlay() || !aset.cur) return;
    const A = aset,
      c = A.cur;
    s === 1 ? A.sol++ : A.fail++;
    if (c) {
      s === 1 ? c.sol++ : c.fail++;
      const ch = CHN[chOf[cur]],
        sb = SUB[subOf[cur]][1],
        k = ch + '\u0001' + sb;
      c.cs = c.cs || {};
      const e = c.cs[k] || (c.cs[k] = { ch, sb, sol: 0, fail: 0 });
      s === 1 ? e.sol++ : e.fail++;
    }
    saveSets();
    laterPanels();
  }
  /* rebuilding the side panels is slow, so it waits until the pieces have finished moving */
  let panelT = 0;
  function laterPanels() {
    clearTimeout(panelT);
    panelT = setTimeout(
      () =>
        window.requestIdleCallback ? requestIdleCallback(renderSet, { timeout: 500 }) : renderSet(),
      700,
    );
  }
  function tick() {
    const c = aset && aset.cur;
    if (!c) {
      clearInterval(tmr);
      tmr = null;
      $('#timer').textContent = '';
      return;
    }
    if (!c.dur) {
      $('#timer').textContent = '';
      return;
    }
    const left = Math.ceil((c.start + c.dur * 1000 - (c.pausedAt || Date.now())) / 1000);
    if (left <= 0 && !c.pausedAt) return endSession(true);
    $('#timer').textContent = (c.pausedAt ? '⏸ ' : '⏱ ') + fmt(left);
  }
  function runTimer() {
    clearInterval(tmr);
    tmr = setInterval(tick, 250);
    tick();
  }
  /* Resuming moves the start forward by the pause, so every duration leaves paused time out */
  function unpause(c) {
    if (!c.pausedAt) return;
    c.began = c.began || c.start;
    c.start += Date.now() - c.pausedAt;
    delete c.pausedAt;
  }
  function pauseView() {
    const on = isPaused();
    $('#paused').style.display = on ? 'flex' : 'none';
    for (const e of document.querySelectorAll('main,#bar')) e.inert = on;
    if (on) {
      stopClock();
      $('#presume').focus();
    }
  }
  function pauseSession() {
    const c = aset && aset.cur;
    if (!c || c.pausedAt) return;
    c.pausedAt = Date.now();
    saveSets();
    tick();
    pauseView();
  }
  function resumeSession() {
    const c = aset && aset.cur;
    if (!c || !c.pausedAt) return;
    unpause(c);
    saveSets();
    tick();
    pauseView();
    if (tKey && !tFrom && !document.hidden && counting() && !S[cur]) tFrom = Date.now();
  }
  function endSession(auto) {
    const A = aset,
      c = A && A.cur;
    if (!c) return;
    unpause(c);
    for (const k of [...spent.keys()]) if (k.startsWith(c.id + ':')) spent.delete(k);
    saveSpent();
    c.end = c.dur ? Math.min(Date.now(), c.start + c.dur * 1000) : Date.now();
    A.sessions.push(c);
    A.cur = null;
    OPENED.set(A.id + ':' + (A.cycle || 1), true);
    OPENED.set('s' + c.id, true);
    saveSets();
    tick();
    renderSet();
    refreshPlay();
    if (auto) {
      chime();
      dlg(
        `⏱ Time’s up! Session ${A.sessions.length} has ended: ${c.sol + c.fail} attempted, ${c.sol} solved, ${c.fail} failed (${pct(c.sol, c.fail)}).`,
        { ok: 'OK', single: true },
      );
    }
  }
  let DET = null,
    SELS = '';
  const OPENED = new Map();
  const mk2 = (m, n) => (n > 5 ? m + '×' + n : m.repeat(n));
  /* Jump to a puzzle from any list that names it */
  async function openPuzzle(i) {
    $('#dlg').style.display = 'none';
    if (sel >= 0) {
      sel = -1;
      jsub = -1;
      buildSel();
      stats();
    }
    await load(i, true, true);
  }
  /* Saved results hold names, not numbers; a subchapter with several puzzles opens at its first */
  function openNamed(ch, sb) {
    const u = SUB.findIndex((x) => x[1] === sb && CHN[x[0]] === ch);
    for (let k = 0; k < count(); k++) {
      const i = POOL ? POOL[k] : k;
      if (subOf[i] === u) return openPuzzle(i);
    }
    say('That puzzle is no longer in this list.', 'bad');
  }
  function showDet(o, title, del, box) {
    if (o.sessions) DET = [o, title, del];
    /* a closed Set total is built when it is opened */
    if (o.sessions && !box && !$('#stot').open) return;
    /* a set's total covers every cycle */
    const all = o.sessions && cycles(o);
    if (all)
      o = {
        live: o.cur,
        n: all.length,
        sessions: all.flatMap((y) => y.sessions),
        sol: all.reduce((x, y) => x + y.sol, 0),
        fail: all.reduce((x, y) => x + y.fail, 0),
      };
    const a = o.sol + o.fail,
      d = box || $(o.sessions ? '#sdet' : '#sessdet'),
      rows = [
        ['Attempted', a],
        ['Solved', o.sol],
        ['Failed', o.fail],
        ['Accuracy', pct(o.sol, o.fail)],
      ];
    if (o.sessions) {
      rows.push(['Cycles', o.n], ['Sessions', o.sessions.length]);
    } else
      rows.push(
        ['Started', dt(o.began || o.start)],
        ['Planned', o.dur ? fmt(o.dur) : 'No timer'],
        ['Actual', fmt(Math.round((o.end - o.start) / 1000))],
      );
    const wasOpen = !!(d.querySelector('details') && d.querySelector('details').open);
    d.textContent = '';
    const h = document.createElement('b');
    h.textContent = title;
    d.appendChild(h);
    for (const [k, v] of rows) {
      const r = document.createElement('div');
      r.textContent = `${k}: ${v}`;
      d.appendChild(r);
    }
    const cs = {};
    for (const c of o.sessions ? [...o.sessions, ...(o.live ? [o.live] : [])] : [o])
      for (const [k, e] of Object.entries(c.cs || {})) {
        const x = cs[k] || (cs[k] = { ch: e.ch, sb: e.sb, sol: 0, fail: 0 });
        x.sol += e.sol;
        x.fail += e.fail;
      }
    const ks = Object.values(cs);
    if (ks.length) {
      const dd = document.createElement('details'),
        sm = document.createElement('summary');
      sm.textContent = `${ks.every((e) => !e.ch) ? 'Puzzles' : 'Chapters & puzzles'} (${ks.length})`;
      dd.appendChild(sm);
      dd.open = wasOpen;
      const g = document.createElement('div');
      g.style.cssText =
        'display:grid;grid-template-columns:max-content max-content;column-gap:14px;row-gap:2px;white-space:nowrap;overflow-x:auto;padding-bottom:4px';
      let shown = 0;
      const more = document.createElement('button');
      more.type = 'button';
      const addRows = () => {
        for (const e of ks.slice(shown, (shown += 100))) {
          const a = Object.assign(document.createElement('button'), {
            type: 'button',
            className: 'plink',
            title: 'Open puzzle',
            textContent: e.ch ? `${e.ch} › ${e.sb}` : e.sb,
            onclick: () => openNamed(e.ch, e.sb),
          });
          g.append(
            a,
            Object.assign(document.createElement('span'), {
              textContent: `${mk2('✅', e.sol)}${mk2('❌', e.fail)}`,
            }),
          );
        }
        more.style.display = shown < ks.length ? '' : 'none';
        more.textContent = `Show more (${ks.length - shown} left)`;
      };
      more.onclick = addRows;
      /* rows are built only once the list is open, 100 at a time */
      const fill = () => {
        if (dd.open && !shown) addRows();
      };
      dd.ontoggle = fill;
      dd.append(g, more);
      d.appendChild(dd);
      fill();
    }
    if (del && canPlay()) {
      const r = document.createElement('div');
      r.className = 'row';
      mkb(r, 'Delete session', del);
      r.firstChild.style.cssText = 'background:#a4564f;border-color:#a4564f;color:#fff';
      d.appendChild(r);
    }
  }
  async function delSess(c) {
    const A = aset,
      i = A ? A.sessions.indexOf(c) : -1;
    if (i < 0 || !canPlay()) return;
    if (
      !(await dlg(
        `Delete Session ${i + 1}? Its results will be removed from the set total.${c.ids ? ' Its puzzles go back to how they stood without it.' : ' It was recorded before puzzle tracking was added, so its puzzle marks will stay.'}`,
        { ok: 'Delete session' },
      ))
    )
      return;
    const j = A.sessions.indexOf(c);
    if (j < 0 || aset !== A || !canPlay()) return;
    A.sessions.splice(j, 1);
    A.sol -= c.sol;
    A.fail -= c.fail;
    saveSets();
    renderSet();
    $('#sessdet').textContent = '';
    showDet(A, ttl());
    if (!c.ids) return;
    const left = [...A.sessions, ...(A.cur ? [A.cur] : [])],
      untracked = left.some((y) => !y.ids);
    for (const k in c.ids) {
      const y = left.filter((y) => y.ids && k in y.ids).pop();
      persist(+k, y ? y.ids[k] : untracked ? c.was[k] : 0);
    }
    await loadProg();
    CHN.forEach((_, i) => optLabel(i));
    if (sel >= 0) {
      subsOf[sel].forEach(subText);
      allSubLabel();
    }
    stats();
  }
  /* Puzzles marked failed in two or more cycles of this set; tap one to open it */
  async function repeatMistakes(A, el) {
    const rows = db
        ? await rq(db.transaction('prog').objectStore('prog').getAll())
        : [...MP].map(([id, s]) => ({ id, s })),
      n = {};
    for (let c = 1; c <= (A.cycle || 1); c++) {
      const x = `${A.id}:${c}:`;
      for (const r of rows)
        if (r.s === 2 && mine(r.id, x)) {
          const i = x ? +r.id.slice(x.length) : r.id;
          if (i < total) n[i] = (n[i] || 0) + 1;
        }
    }
    const ids = Object.keys(n)
      .map(Number)
      .filter((i) => n[i] > 1)
      .sort((a, b) => n[b] - n[a] || a - b);
    el.appendChild(
      Object.assign(document.createElement('p'), {
        textContent: `Failed in more than one cycle: ${ids.length || 'none so far'}`,
      }),
    );
    for (const i of ids.slice(0, 100)) {
      const name = puzName(i);
      const line = document.createElement('div'),
        link = Object.assign(document.createElement('button'), {
          type: 'button',
          className: 'plink',
          title: 'Open puzzle',
          textContent: name,
          onclick: async () => {
            if (aset === A) await openPuzzle(i);
          },
        });
      line.style.marginBottom = '6px';
      line.append(link, ` · failed ${n[i]}×`);
      el.appendChild(line);
    }
    if (ids.length > 100) el.append('Showing the first 100.');
  }
  function compareCycles() {
    if (!aset) return;
    const d = $('#dlg'),
      box = document.createElement('div'),
      tb = document.createElement('table');
    box.className = 'card';
    box.style.cssText = 'max-width:640px;max-height:100%;overflow:auto';
    tb.style.cssText =
      'width:100%;border-collapse:collapse;font-size:14px;text-align:right;white-space:nowrap';
    const row = (a, tag) => {
      const tr = tb.insertRow();
      for (const v of a) {
        const x = document.createElement(tag || 'td');
        x.textContent = v;
        x.style.cssText = 'padding:6px 8px;border-bottom:1px solid var(--bd)';
        tr.appendChild(x);
      }
    };
    row(['Cycle', 'Solved', 'Failed', 'Accuracy', 'Time', 'Per puzzle'], 'th');
    {
      const i = Object.assign(document.createElement('span'), {
          className: 'tip',
          tabIndex: 0,
          textContent: 'i',
        }),
        t =
          'Only the times of the puzzles you attempted, added together, are shown here.\n\nFor example, these are not added:\n• time between your last attempt and clicking End session\n• time spent reviewing a past puzzle';
      i.dataset.t = t;
      i.setAttribute('aria-label', t);
      tb.rows[0].cells[4].append(i);
    }
    let all = cycles(aset).reverse();
    for (const y of all) {
      const n = y.sol + y.fail,
        acc = n ? Math.round((100 * y.sol) / n) : null;
      const sec = Math.round(y.sessions.reduce((x, c) => x + puzTime(c), 0)),
        done = y.sessions.reduce((x, c) => x + Object.keys(c.t || {}).length, 0);
      row([
        y.n,
        y.sol,
        y.fail,
        acc === null ? '–' : acc + '%',
        sec ? fmt(sec) : '–',
        done ? (sec / done).toFixed(1) + ' s' : '–',
      ]);
    }
    const rep = document.createElement('div');
    repeatMistakes(aset, rep);
    const sum = document.createElement('div'),
      det = timeView(aset);
    sum.append(tb, rep);
    det.style.display = 'none';
    box.append(Object.assign(document.createElement('b'), { textContent: aset.name }), sum, det);
    mkb(box, 'Detailed comparison', () => {
      const on = det.style.display === 'none';
      det.style.display = on ? '' : 'none';
      sum.style.display = on ? 'none' : '';
      sw.textContent = on ? 'Summary view' : 'Detailed comparison';
    });
    const sw = box.lastChild;
    sw.style.cssText = 'margin:12px 8px 0 0';
    mkb(box, 'Close', () => {
      d.style.display = 'none';
    });
    box.lastChild.style.marginTop = '12px';
    d.textContent = '';
    d.appendChild(box);
    d.style.display = 'flex';
  }
  /* Seconds spent on the puzzles attempted in a session: looking at a puzzle without attempting it adds nothing */
  const puzTime = (c) => Object.values(c.t || {}).reduce((a, b) => a + b, 0);
  /* Seconds and result of every timed puzzle in one cycle */
  function cycleTimes(A, y) {
    const o = {};
    for (const c of [...y.sessions, ...(y.n === (A.cycle || 1) && A.cur ? [A.cur] : [])])
      for (const i in c.t || {}) o[i] = { t: c.t[i], s: c.ids[i] };
    return o;
  }
  /* Puzzle-by-puzzle times of two cycles, sorted by how much faster or slower each became */
  function timeView(A) {
    const el = (t, o) => Object.assign(document.createElement(t), o),
      wrap = el('div'),
      all = cycles(A),
      T = new Map(all.map((y) => [y.n, cycleTimes(A, y)]));
    const timed = all.filter((y) => Object.keys(T.get(y.n)).length).map((y) => y.n);
    if (!timed.length) {
      wrap.append(
        el('p', {
          textContent:
            'No puzzle times yet. Times are recorded for puzzles attempted in a session from now on.',
        }),
      );
      return wrap;
    }
    const pick = (label, opts, val) => {
      const l = el('label', { textContent: label + ' ' }),
        x = el('select');
      for (const [v, t] of opts) x.add(new Option(t, v));
      x.value = val;
      x.onchange = () => {
        shown = 100;
        draw();
      };
      l.style.cssText = 'font-size:13px';
      l.append(x);
      bar.append(l);
      return x;
    };
    const bar = el('div');
    bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin:10px 0';
    const opts = timed.map((n) => [n, `Cycle ${n}`]),
      two = timed.length > 1;
    const from = two ? pick('From', opts, timed[timed.length - 2]) : null,
      to = pick(two ? 'To' : 'Cycle', opts, timed[timed.length - 1]);
    const sort = pick(
      'Sort by',
      [
        ...(two
          ? [
              ['up', 'Biggest improvement'],
              ['down', 'Biggest decline'],
            ]
          : []),
        ['slow', 'Slowest first'],
        ['fast', 'Fastest first'],
        ['n', 'Puzzle order'],
      ],
      'n',
    );
    const tb = el('table'),
      more = el('button', { type: 'button' }),
      none = el('p');
    none.style.cssText = 'font-size:13px;color:var(--mut)';
    tb.style.cssText = 'width:100%;border-collapse:collapse;font-size:13px;text-align:right';
    let shown = 100;
    const time = (x) =>
      x
        ? (x.t < 60 ? x.t.toFixed(1) + ' s' : fmt(Math.round(x.t))) + (x.s === 2 ? ' ✗' : ' ✓')
        : '–';
    const row = (a, tag) => {
      const tr = tb.insertRow();
      a.forEach((v, k) => {
        const c = el(tag || 'td');
        c.append(v);
        c.style.cssText =
          'padding:6px 4px;border-bottom:1px solid var(--bd)' +
          (k ? ';white-space:nowrap' : ';text-align:left;overflow-wrap:anywhere');
        tr.append(c);
      });
      return tr;
    };
    function draw() {
      const a = from ? T.get(+from.value) : {},
        b = T.get(+to.value),
        how = sort.value;
      let rows = [...new Set([...Object.keys(a), ...Object.keys(b)])]
        .map(Number)
        .filter((i) => i < total)
        .map((i) => {
          const x = a[i],
            y = b[i];
          /* g: -1 = failed, then solved; 1 = solved, then failed. Times are compared only between two solves */
          const g = x && y && x.s !== y.s ? (y.s === 1 ? -1 : 1) : 0,
            d = x && y && x.s === 1 && y.s === 1 ? y.t - x.t : null;
          /* k ranks the change, best first: newly solved (quickest first), time differences, newly failed (those once solved quickest last) */
          return { i, x, y, g, d, k: g < 0 ? y.t - 1e9 : g > 0 ? 1e9 - x.t : d };
        });
      /* these two lists hold only puzzles that did change that way; a difference shown as "same" is neither */
      if (how === 'up') rows = rows.filter((r) => r.g < 0 || r.d <= -0.05);
      else if (how === 'down') rows = rows.filter((r) => r.g > 0 || r.d >= 0.05);
      none.textContent = rows.length
        ? ''
        : how === 'down'
          ? 'No puzzle declined between these cycles.'
          : 'No puzzle improved between these cycles.';
      /* the number each order sorts on, smallest first; puzzles without one go last */
      const key = (q) =>
        how === 'n'
          ? q.i
          : how === 'up'
            ? q.k
            : how === 'down'
              ? q.k === null
                ? null
                : -q.k
              : !q.y
                ? null
                : how === 'fast'
                  ? q.y.t
                  : -q.y.t;
      rows.sort((p, q) => {
        const a = key(p),
          b = key(q);
        return (a === null) - (b === null) || a - b || p.i - q.i;
      });
      tb.textContent = '';
      row(two ? ['Puzzle', 'From', 'To', 'Change'] : ['Puzzle', 'Time'], 'th');
      for (const { i, x, y, g, d } of rows.slice(0, shown)) {
        const link = el('button', {
          type: 'button',
          className: 'plink',
          title: 'Open puzzle',
          textContent: puzName(i),
          onclick: () => {
            if (aset === A) openPuzzle(i);
          },
        });
        const tr = row(
          two
            ? [
                link,
                time(x),
                time(y),
                g
                  ? g < 0
                    ? '▲ now solved'
                    : '▼ now failed'
                  : d === null
                    ? '–'
                    : Math.abs(d) < 0.05
                      ? 'same'
                      : (d < 0 ? '▼ ' : '▲ ') +
                        Math.abs(d).toFixed(1) +
                        ' s ' +
                        (d < 0 ? 'faster' : 'slower'),
              ]
            : [link, time(y)],
        );
        if (two && (g || (d !== null && Math.abs(d) >= 0.05)))
          tr.lastChild.style.color = (g || d) < 0 ? 'var(--ac)' : '#b0665e';
      }
      more.style.display = rows.length > shown ? '' : 'none';
      more.textContent = `Show more (${rows.length - shown} left)`;
    }
    more.onclick = () => {
      shown += 100;
      draw();
    }; /* say why a cycle is missing from the menus */
    for (const y of all)
      if (!timed.includes(y.n)) {
        const p = el('p', {
          textContent:
            y.sol + y.fail
              ? `Cycle ${y.n} has no puzzle times`
              : `Cycle ${y.n} does not have a single attempted puzzle`,
        });
        p.style.cssText = 'font-size:13px;color:var(--mut)';
        wrap.append(p);
      }
    wrap.append(bar, tb, none, more);
    draw();
    return wrap;
  }
  function renderSet() {
    const run = !!(aset && aset.cur),
      list = $('#setlist');
    const label = (x) => x.name + ` · cycle ${x.cycle || 1}` + (x.ended ? ' (ended)' : ''),
      none = SETS.length ? '— select a set —' : '— no sets yet —';
    $('#setcur').textContent = aset ? label(aset) : none;
    list.textContent = '';
    for (const x of [null, ...[...SETS].reverse()]) {
      const row = document.createElement('div');
      mkb(row, x ? label(x) : none, () => pickSet(x));
      row.firstChild.className = x === aset ? 'name on' : 'name';
      if (x)
        dots(
          list,
          row,
          `set ${x.name}`,
          () => renameSet(x),
          () => delSet(x),
        );
      list.appendChild(row);
    }
    if (run) $('#set').open = false;
    $('#set').classList.toggle('off', run);
    $('#barset').textContent = aset ? `${aset.name} · cycle ${cyc()}` : '';
    $('#ncyc').style.display = aset && aset.ended ? '' : 'none';
    if (aset) {
      const none = aset.size === 0,
        b = $('#ncyc');
      b.textContent = `Start cycle ${cyc() + 1}`;
      b.disabled = none;
      b.title = none ? 'No puzzles were attempted in cycle 1, so there is nothing to repeat.' : '';
    }
    $('#barset').style.display = aset ? '' : 'none';
    $('#stot').style.display = aset ? '' : 'none';
    $('#timer').style.display = TM ? '' : 'none';
    $('#ttog').textContent = TM ? 'Hide timer' : 'Show timer';
    $('#ttog').style.display = run && aset.cur.dur ? '' : 'none';
    $('#cset').disabled = $('#load').disabled = run;
    if (run) $('#lib').open = false;
    $('#lib').classList.toggle('off', run);
    $('#eset').disabled = !canPlay() || cyc() > 1;
    $('#eset').style.display = canPlay() && cyc() === 1 ? '' : 'none';
    $('#ssess').disabled = !canPlay() || run;
    $('#ssess').title = run
      ? 'A session is already running.'
      : !aset
        ? 'Select or create a set to start a session.'
        : aset.ended
          ? `This cycle has ended. Start cycle ${cyc() + 1} to start a session.`
          : '';
    $('#esess').disabled = !run;
    $('#esess').style.display = run ? '' : 'none';
    const l = $('#slist');
    $('#cycsec').style.display = aset ? '' : 'none';
    l.textContent = '';
    const all = aset ? cycles(aset) : [];
    if (!all.some((y) => y.sessions.some((c) => String(c.id) === SELS))) {
      SELS = '';
      $('#sessdet').textContent = '';
    }
    for (const y of [...all].reverse()) {
      const d = document.createElement('details'),
        m = document.createElement('summary'),
        now = y.n === cyc();
      const k = aset.id + ':' + y.n;
      d.open = OPENED.get(k) || false;
      d.ontoggle = () => {
        if (!d.isConnected) return;
        OPENED.set(k, d.open);
        if (!d.open && y.sessions.some((c) => String(c.id) === SELS)) {
          SELS = '';
          $('#sessdet').textContent = '';
        }
      };
      m.textContent = `Cycle ${y.n}: ${y.sol} solved, ${y.fail} failed`;
      d.appendChild(m);
      if (!y.sessions.length)
        d.appendChild(
          Object.assign(document.createElement('small'), {
            textContent: 'No finished sessions yet.',
          }),
        );
      y.sessions.forEach((c, i) => {
        const sd = document.createElement('details'),
          su = document.createElement('summary'),
          box = document.createElement('div'),
          key = 's' + c.id;
        su.textContent = `Session ${i + 1} · ${dt(c.began || c.start)}`;
        sd.style.cssText =
          'margin-top:6px;border:1px solid var(--bd);border-radius:8px;padding:8px 10px;cursor:pointer';
        box.style.fontSize = '14px';
        sd.open = !!OPENED.get(key);
        /* a session's breakdown is built only once it is open */
        const fill = () => {
          if (sd.open && !box.firstChild) showDet(c, '', now ? () => delSess(c) : null, box);
        };
        sd.ontoggle = () => {
          if (!sd.isConnected) return;
          OPENED.set(key, sd.open);
          fill();
        };
        sd.append(su, box);
        d.firstChild.after(sd);
        fill();
      });
      l.appendChild(d);
    }
    if (aset) mkb(l, 'Compare cycles', compareCycles);
    if (aset) showDet(aset, ttl());
    else $('#sdet').textContent = '';
    warn();
    applyZen();
    $('#psess').style.display = run ? '' : 'none';
    pauseView();
  }
  /* Ends the cycle once every one of its puzzles is marked solved or failed */
  function checkCycle() {
    if (!canPlay() || PK !== aset.id + ':' + cyc() || !(cnt.s + cnt.f)) return false;
    for (let k = 0; k < count(); k++) if (!S[POOL ? POOL[k] : k]) return false;
    const n = cyc(),
      msg = `🎉 Cycle ${n} of “${aset.name}” has ended: all its puzzles are finished. ${cnt.s} solved, ${cnt.f} failed (${pct(cnt.s, cnt.f)}).`;
    tok++;
    if (aset.cur) endSession(false);
    if (n === 1 && !aset.ids) aset.size = cnt.s + cnt.f;
    aset.ended = Date.now();
    busy = false;
    stats();
    saveSets();
    renderSet();
    refreshPlay();
    const A = aset;
    setTimeout(() => {
      if (aset === A && A.ended && !dlgOpen()) cycleDone(msg);
    }, 900);
    return true;
  }
  /* Opens the next cycle of an ended set and switches to it */
  function startCycle(A) {
    if (!A.ended || !A.size || inSession()) return;
    (A.past = A.past || []).push({
      n: A.cycle || 1,
      sessions: A.sessions,
      sol: A.sol,
      fail: A.fail,
      ended: A.ended,
    });
    Object.assign(A, {
      cycle: (A.cycle || 1) + 1,
      sessions: [],
      sol: 0,
      fail: 0,
      cur: null,
      ended: 0,
    });
    aset = A;
    SELS = '';
    saveSets();
    renderSet();
    $('#sessdet').textContent = '';
    switchProg();
  }
  /* Pop-up after a cycle ends: which set next? */
  function cycleDone(msg) {
    const d = $('#dlg'),
      box = document.createElement('div'),
      close = () => {
        d.style.display = 'none';
      };
    d.cancel = close;
    box.className = 'card';
    box.style.cssText = 'max-height:100%;overflow:auto';
    box.append(
      Object.assign(document.createElement('p'), { textContent: msg }),
      Object.assign(document.createElement('b'), {
        textContent: 'Which set do you want to do next?',
      }),
    );
    const add = (t, fn) => {
      mkb(box, t, () => {
        close();
        fn();
      });
      box.lastChild.style.cssText = 'display:block;width:100%;margin-top:8px;text-align:left';
    };
    const paint = (c) => {
      box.lastChild.style.background = c;
      box.lastChild.style.borderColor = c;
      box.lastChild.style.color = '#fff';
    };
    /* sets still in progress first, then comparing cycles, new cycles, and a new set */
    const sets = [...SETS].reverse();
    for (const x of sets)
      if (!x.ended)
        add(`${x.name} · cycle ${x.cycle || 1}`, () => {
          if (SETS.includes(x)) pickSet(x);
        });
    /* compare the cycles of the set that just ended; Back returns here */
    const A = aset;
    if (A && cycles(A).length > 1) {
      add(`Compare cycles of “${A.name}”`, () => {
        if (aset !== A) return;
        compareCycles();
        const b = d.querySelector('.card').lastChild;
        b.textContent = 'Back';
        b.onclick = () => cycleDone(msg);
      });
      paint('#3d6a99');
    }
    for (const x of sets)
      if (x.ended && x.size) {
        add(`${x.name} · start cycle ${(x.cycle || 1) + 1}`, () => {
          if (SETS.includes(x)) startCycle(x);
        });
        paint('#6f665c');
      }
    add('＋ Create a new set', () => $('#cset').click());
    paint('#5b6770');
    add('Not now', () => {});
    box.lastChild.style.textAlign = 'center';
    d.textContent = '';
    d.appendChild(box);
    d.style.display = 'flex';
  }
  function refreshPlay() {
    if (!chess) return;
    draw();
    if (!done && !busy) say(canPractice() ? 'Your move.' : noSet());
  }
  function pickSet(x) {
    $('#set').open = false;
    if (aset && aset.cur) return;
    aset = x;
    SELS = '';
    saveSets();
    renderSet();
    $('#sessdet').textContent = '';
    switchProg();
  }
  async function delSet(A) {
    $('#set').open = false;
    if (aset && aset.cur) return;
    if (
      !(await dlg(
        `Delete the set “${A.name}”? All its cycles, sessions, stats and solved/failed marks will be removed. This cannot be undone.`,
        { ok: 'Delete set' },
      ))
    )
      return;
    if ((aset && aset.cur) || !SETS.includes(A)) return;
    const x = A.id + ':',
      gone = (k) => typeof k === 'string' && k.startsWith(x),
      active = aset === A;
    SETS.splice(SETS.indexOf(A), 1);
    if (active) aset = null;
    if (DET && DET[0] === A) {
      DET = null;
      $('#sessdet').textContent = '';
    }
    saveSets();
    renderSet();
    if (db) {
      const t = db.transaction('prog', 'readwrite'),
        st = t.objectStore('prog');
      for (const k of await rq(st.getAllKeys())) if (gone(k)) st.delete(k);
      await txd(t);
    } else for (const k of [...MP.keys()]) if (gone(k)) MP.delete(k);
    if (active) switchProg();
  }
  $('#set').onclick = (e) => {
    if ($('#set').classList.contains('off')) e.preventDefault();
  };
  document.addEventListener('click', (e) => {
    for (const d of document.querySelectorAll('.dd')) if (!d.contains(e.target)) d.open = false;
  });
  $('#ncyc').onclick = async () => {
    const A = aset;
    if (!A || !A.ended) return;
    if (!A.size)
      return say('No puzzles were attempted in cycle 1, so there is nothing to repeat.', 'bad');
    if (
      !(await dlg(
        `Start cycle ${cyc() + 1} of “${A.name}”? The ${A.size} puzzles in this set can be attempted again.`,
        { ok: 'Start cycle' },
      ))
    )
      return;
    if (aset !== A || !A.ended) return;
    startCycle(A);
  };
  /* Split the puzzles that no set uses yet into equal sets, in file order */
  async function freePuzzles() {
    const rows = db
        ? await rq(db.transaction('prog').objectStore('prog').getAll())
        : [...MP].map(([id, s]) => ({ id, s })),
      used = new Set();
    for (const x of SETS) {
      if (x.ids) {
        x.ids.forEach((i) => used.add(i));
        continue;
      }
      const x1 = `${x.id}:1:`;
      for (const r of rows) if (mine(r.id, x1)) used.add(+r.id.slice(x1.length));
    }
    const free = [];
    for (let i = 0; i < total; i++) if (!used.has(i)) free.push(i);
    return free;
  }
  function newSet(name) {
    aset = {
      id: Date.now(),
      name,
      created: Date.now(),
      ended: 0,
      sol: 0,
      fail: 0,
      sessions: [],
      cur: null,
      cycle: 1,
    };
    SETS.push(aset);
    saveSets();
    renderSet();
    $('#sessdet').textContent = '';
    switchProg();
  }
  /* The set creation box: one named set, or the unused puzzles divided into equal sets */
  $('#cset').onclick = async () => {
    if (inSession()) return;
    const lib = LID,
      free = await freePuzzles();
    if (LID !== lib || inSession()) return;
    const d = $('#dlg'),
      box = document.createElement('div'),
      el = (t, o) => Object.assign(document.createElement(t), o);
    const close = () => {
      d.style.display = 'none';
    };
    d.cancel = close;
    box.className = 'card';
    box.style.cssText = 'max-height:100%;overflow:auto';
    const field = (input, label, go) => {
      const row = el('div', { className: 'row' });
      mkb(row, label, go);
      row.firstChild.className = 'p';
      input.onkeydown = (e) => {
        if (e.key === 'Enter') go();
      };
      box.append(input, row);
      return row.firstChild;
    };
    const name = el('input', { type: 'text', maxLength: 60 });
    box.append(el('p', { textContent: 'Name your new set:' }));
    field(name, 'Create set', () => {
      const n = name.value.trim();
      if (!n) return name.focus();
      close();
      newSet(n);
    });
    if (free.length) {
      const num = el('input', {
        type: 'number',
        min: 1,
        max: Math.min(100, free.length),
        value: Math.min(4, free.length),
      });
      box.append(
        el('p', {
          textContent: `Divide the ${free.length} puzzles not in any set into this many equal sets:`,
        }),
      );
      field(num, 'Divide into sets', () => {
        close();
        splitSets(free, num.value);
      });
      /* the splitting controls stay folded away until their button is pressed */
      const parts = [...box.children].slice(-3),
        wrap = el('div'),
        tog = el('button', { type: 'button', className: 'o' });
      tog.textContent = 'Divide PGN into equal sets';
      wrap.style.display = 'none';
      name.nextElementSibling.append(tog);
      box.append(wrap);
      wrap.append(...parts);
      /* dividing replaces the naming controls; Back brings them back */
      const own = [...box.children].slice(0, 3),
        only = (on) => {
          own.forEach((e) => (e.style.display = on ? 'none' : ''));
          wrap.style.display = on ? '' : 'none';
          (on ? num : name).focus();
        };
      tog.onclick = () => only(true);
      mkb(parts[2], 'Back', () => only(false));
    }
    /* Cancel sits apart, at the right */
    const foot = el('div', { className: 'row' });
    mkb(foot, 'Cancel', close);
    foot.style.cssText = 'justify-content:flex-end;margin-top:16px';
    foot.firstChild.style.cssText = 'flex:none;min-width:96px;color:var(--mut)';
    box.append(foot);
    d.textContent = '';
    d.appendChild(box);
    d.style.display = 'flex';
    name.focus();
  };
  async function splitSets(free, v) {
    if (inSession()) return;
    const k = Math.round(+v),
      max = Math.min(100, free.length);
    if (!(k >= 1 && k <= max)) return say(`Enter a number from 1 to ${max}.`, 'bad');
    const now = Date.now(),
      first = SETS.length + 1,
      made = [];
    let at = 0;
    for (let j = 0; j < k; j++) {
      const len = Math.floor(free.length / k) + (j < free.length % k ? 1 : 0),
        ids = free.slice(at, (at += len));
      made.push({
        id: now + j,
        name: `Set ${first + j}`,
        created: now,
        ended: 0,
        sol: 0,
        fail: 0,
        sessions: [],
        cur: null,
        cycle: 1,
        ids,
        size: ids.length,
      });
    }
    SETS.push(...[...made].reverse());
    aset = made[0];
    SELS = '';
    saveSets();
    renderSet();
    $('#sessdet').textContent = '';
    await switchProg();
    say(`Created ${k} set${k > 1 ? 's' : ''} from ${free.length} puzzles.`, 'ok');
  }
  $('#eset').onclick = async () => {
    if (!canPlay()) return;
    const A = aset,
      n = cyc(),
      done = cnt.s + cnt.f,
      size = A.ids ? A.ids.length : n === 1 ? done : (A.size ?? 0);
    const text = [
      `End the set “${A.name}” (cycle ${n})?`,
      '',
      `• Cycle ${n} closes for good. ${A.ids ? 'The puzzles in this set are already fixed and stay the same.' : 'This cycle will decide the puzzles that go in this set.'}`,
      n === 1 && !A.ids
        ? `• Later cycles will contain only the puzzles you have attempted (${done} of ${total}). The rest are left out.`
        : `• ${done} of ${size} puzzles are attempted. The next cycle repeats all ${size}.`,
      size
        ? `• You can then start cycle ${n + 1}, where those puzzles can be attempted again.`
        : '• Nothing has been attempted, so no further cycle can be started.',
    ].join('\n');
    if (!(await dlg(text, { ok: 'Continue', neutral: true }))) return;
    if (!(await dlg('Final confirmation: end it now?', { ok: 'End set', neutral: true }))) return;
    if (aset !== A || !canPlay()) return;
    if (aset.cur) endSession(false);
    if (cyc() === 1 && !aset.ids) aset.size = cnt.s + cnt.f;
    aset.ended = Date.now();
    stats();
    saveSets();
    renderSet();
    refreshPlay();
    cycleDone(`Cycle ${cyc()} of “${aset.name}” has ended.`);
  };
  $('#ssess').onclick = async () => {
    if (!canPlay() || aset.cur) return;
    const m = await dlg('Session length in minutes (1–600):', {
      input: 'number',
      val: '10',
      ok: 'Start session',
      alt: 'No timer',
    });
    if (m === null) return;
    const mins = m === 'alt' ? 0 : Math.round(+m);
    if (m !== 'alt' && !(mins >= 1 && mins <= 600))
      return say('Enter a session length between 1 and 600 minutes.', 'bad');
    aset.cur = {
      id: Date.now(),
      start: Date.now(),
      dur: mins * 60,
      sol: 0,
      fail: 0,
      ids: {},
      was: {},
    };
    saveSets();
    renderSet();
    runTimer();
    if (cur >= 0) await load(cur, rev);
    say(
      mins
        ? `Session started: ${mins} min. Good luck!`
        : 'Session started without a timer. Good luck!',
      'ok',
    );
  };
  $('#esess').onclick = $('#pend').onclick = () => endSession(false);
  $('#psess').onclick = $('#zpause').onclick = pauseSession;
  $('#presume').onclick = resumeSession;

  /* ---- Wood sounds (Web Audio, no files) ---- */
  let AC = null,
    mute = false;
  try {
    mute = localStorage.getItem('mute') === '1';
  } catch {}
  let MG = null;
  const NB = {};
  function audio() {
    if (!AC) {
      AC = new (window.AudioContext || window.webkitAudioContext)();
      const c = AC.createDynamicsCompressor();
      MG = AC.createGain();
      MG.connect(c);
      c.connect(AC.destination);
      for (const k in SND) clip(k).catch(() => {});
      /* an inaudible looping hiss keeps the speakers awake, so a waking output does not soften a sound */
      const b = AC.createBuffer(1, AC.sampleRate, AC.sampleRate),
        d = b.getChannelData(0),
        h = AC.createBufferSource();
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * 0.0001;
      h.buffer = b;
      h.loop = true;
      h.connect(AC.destination);
      h.start();
    }
    if (AC.state === 'suspended') AC.resume();
    return AC;
  }
  ['pointerdown', 'keydown'].forEach((e) =>
    addEventListener(
      e,
      () => {
        if (!mute)
          try {
            audio();
          } catch {}
      },
      { once: true, capture: true },
    ),
  );
  /* Move sounds: single hits cut from a wood-hitting recording. w/b = White/Black move, c = check, x = capture */
  /* Check sound: the recorded knock, turned down a little. Rate 1.15 = higher, volume 1 = full, lower cut = duller */
  const CHECK_RATE = 1,
    CHECK_VOL = 0.75,
    CHECK_CUT = 20000; /* pitch, loudness, highest frequency kept (Hz) */
  const MOVE_VOL = 0.85; /* loudness of ordinary White and Black moves, 1 = full */
  const clip = (k) =>
    BUF[k] ||
    (BUF[k] = AC.decodeAudioData(Uint8Array.from(atob(SND[k]), (c) => c.charCodeAt(0)).buffer));
  function sound(mv) {
    if (mute) return;
    try {
      audio();
      const k =
        mv && mv.san && /[+#]/.test(mv.san)
          ? 'c'
          : mv && mv.captured
            ? 'x'
            : mv && mv.color === 'b'
              ? 'b'
              : 'w';
      clip(k)
        .then((buf) => {
          const s = AC.createBufferSource();
          s.buffer = buf;
          let out = MG;
          if (k === 'c') {
            s.playbackRate.value = CHECK_RATE;
            const f = AC.createBiquadFilter(),
              v = AC.createGain();
            f.type = 'lowpass';
            f.frequency.value = CHECK_CUT;
            v.gain.value = CHECK_VOL;
            f.connect(v);
            v.connect(MG);
            out = f;
          } else if (k === 'w' || k === 'b') {
            const v = AC.createGain();
            v.gain.value = MOVE_VOL;
            v.connect(MG);
            out = v;
          }
          s.connect(out);
          s.start();
        })
        .catch(() => {});
    } catch {}
  }

  function chime() {
    if (mute) return;
    try {
      audio();
      const t = AC.currentTime;
      [
        [880, 0],
        [1175, 0.16],
      ].forEach(([f, d]) => {
        const o = AC.createOscillator(),
          g = AC.createGain();
        o.type = 'sine';
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t + d);
        g.gain.exponentialRampToValueAtTime(0.5, t + d + 0.01);
        g.gain.exponentialRampToValueAtTime(0.001, t + d + 0.6);
        o.connect(g);
        g.connect(MG);
        o.start(t + d);
        o.stop(t + d + 0.65);
      });
    } catch {}
  }

  /* ---- Wiring ---- */
  function showMute() {
    const b = $('#muteb'),
      t = mute ? 'Unmute sounds' : 'Mute sounds';
    b.title = t;
    b.setAttribute('aria-label', t);
    b.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="pointer-events:none"><path d="M11 5L6 9H3v6h3l5 4z"/><path d="${mute ? 'M16 9l6 6M22 9l-6 6' : 'M15.5 8.5a5 5 0 010 7M19 5a10 10 0 010 14'}"/></svg>`;
  }
  function toggleMute() {
    mute = !mute;
    try {
      localStorage.setItem('mute', mute ? '1' : '0');
    } catch {}
    showMute();
    sound({});
  }
  $('#muteb').onclick = toggleMute;
  showMute();
  $('#ttog').onclick = () => {
    TM = !TM;
    try {
      localStorage.setItem('timer', TM ? '1' : '0');
    } catch {}
    renderSet();
  };
  /* Show each select as the same menu used for sets */
  for (const s of document.querySelectorAll('#setup select')) {
    const d = document.createElement('details'),
      m = document.createElement('summary'),
      l = document.createElement('div');
    d.className = 'dd';
    l.className = 'ddl';
    d.append(m, l);
    s.after(d);
    const sync = () => {
      d.style.display = s.style.display;
      m.textContent = s.selectedOptions[0]?.textContent || '';
      if (!d.open) return;
      l.textContent = '';
      for (const o of s.options) {
        const r = document.createElement('div');
        mkb(r, o.textContent, () => {
          d.open = false;
          s.value = o.value;
          s.dispatchEvent(new Event('change'));
        });
        r.firstChild.className = o.selected ? 'name on' : 'name';
        l.appendChild(r);
      }
    };
    d.ontoggle = sync;
    const V = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    Object.defineProperty(s, 'value', {
      get: () => V.get.call(s),
      set: (v) => {
        V.set.call(s, v);
        sync();
      },
    });
    new MutationObserver(sync).observe(s, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style'],
    });
    sync();
  }
  /* Auto-advance after a finished puzzle (on by default, remembered) */
  let AUTO = true;
  try {
    AUTO = localStorage.getItem('auto') !== '0';
  } catch {}
  $('#autob').checked = AUTO;
  $('#autob').onchange = (e) => {
    AUTO = e.target.checked;
    e.target.blur();
    try {
      localStorage.setItem('auto', AUTO ? '1' : '0');
    } catch {}
  };
  /* Material imbalance on or off (on by default, remembered) */
  $('#matb').checked = MAT;
  $('#matb').onchange = (e) => {
    MAT = e.target.checked;
    e.target.blur();
    try {
      localStorage.setItem('material', MAT ? '1' : '0');
    } catch {}
    if (fens.length) material(pv ? pv.seq[pv.i].fen : fens[view]);
  };
  /* Zen mode: applies whenever it is ticked, with or without a session */
  const ZOPT = [
    ['setup', 'Left side panel', 0],
    ['puz', 'Left side panel: Puzzles section only', 0],
    ['play', 'Right side panel (entire)', 1],
    ['msg', 'Status and message box', 1],
    ['comments', 'Comments', 0],
    ['nav', 'Buttons below comments', 1],
    ['bar', 'Top bar text', 0],
    ['timer', 'Timer', 1],
  ];
  let ZEN = false,
    ZS = {};
  try {
    ZEN = localStorage.getItem('zen') === '1';
    ZS = JSON.parse(localStorage.getItem('zenshow')) || {};
  } catch {}
  const zshow = (o) => (o[0] in ZS ? ZS[o[0]] : !!o[2]);
  function applyZen() {
    const on = ZEN,
      c = document.body.classList;
    $('#zend').style.display = aset && aset.cur ? '' : 'none';
    $('#zpause').style.display = on && aset && aset.cur ? '' : 'none';
    c.toggle('zen', on);
    /* "Puzzles section only" takes the place of the full left panel */
    const only = zshow(ZOPT.find((o) => o[0] === 'puz'));
    for (const o of ZOPT)
      if (o[0] !== 'puz') c.toggle('nz-' + o[0], on && !zshow(o) && !(o[0] === 'setup' && only));
    c.toggle('zpuz', on && only);
    $('#zenb').checked = ZEN;
  }
  function setZen(v) {
    ZEN = v;
    try {
      localStorage.setItem('zen', v ? '1' : '0');
    } catch {}
    applyZen();
  }
  function zenSettings() {
    const d = $('#dlg'),
      box = document.createElement('div');
    box.className = 'card';
    box.style.cssText = 'max-height:100%;overflow:auto';
    box.append(
      Object.assign(document.createElement('b'), { textContent: 'Zen mode settings' }),
      Object.assign(document.createElement('p'), {
        textContent: 'Tick what to keep on screen in Zen mode:',
      }),
    );
    for (const o of ZOPT) {
      const l = document.createElement('label'),
        i = document.createElement('input');
      i.type = 'checkbox';
      i.checked = zshow(o);
      i.dataset.k = o[0];
      i.style.cssText = 'width:auto;margin:0 8px 0 0';
      l.style.cssText = 'display:block;padding:4px 0;cursor:pointer';
      i.onchange = () => {
        ZS[o[0]] = i.checked;
        /* the two left panel choices exclude each other */
        const other = { setup: 'puz', puz: 'setup' }[o[0]];
        if (other && i.checked) {
          ZS[other] = false;
          box.querySelector(`[data-k="${other}"]`).checked = false;
        }
        try {
          localStorage.setItem('zenshow', JSON.stringify(ZS));
        } catch {}
        applyZen();
      };
      l.append(i, o[1]);
      box.appendChild(l);
    }
    mkb(box, 'Done', () => {
      d.style.display = 'none';
    });
    box.lastChild.className = 'p';
    d.textContent = '';
    d.appendChild(box);
    d.style.display = 'flex';
  }
  $('#zenb').onchange = (e) => {
    e.target.blur();
    setZen(e.target.checked);
  };
  $('#zset').onclick = $('#zset2').onclick = zenSettings;
  $('#zexit').onclick = () => setZen(false);
  $('#zend').onclick = () => endSession(false);
  /* A click outside a dialog closes it, like Cancel. The import progress box stays. */
  let dlgDown = null;
  $('#dlg').addEventListener('pointerdown', (e) => {
    dlgDown = e.target;
  });
  $('#dlg').addEventListener('click', (e) => {
    const d = $('#dlg');
    if (e.target !== d || dlgDown !== d || $('#impmsg')) return;
    d.style.display = 'none';
    if (d.cancel) d.cancel();
  });
  $('#stot').ontoggle = () => {
    if ($('#stot').open && aset) showDet(aset, ttl());
  };
  $('#mode').onchange = (e) => {
    e.target.blur();
    mode = e.target.value;
    next();
  };
  $('#chap').onchange = (e) => {
    e.target.blur();
    sel = +e.target.value;
    jsub = -1;
    cur = -1;
    buildSub();
    stats();
    next();
  };
  $('#sub').onchange = (e) => {
    e.target.blur();
    jsub = +e.target.value;
    cur = -1;
    stats();
    openSub();
  };
  $('#prevp').onclick = () => nav(-1);
  $('#nextp').onclick = () => nav(1);
  $('#jumpb').onclick = () => jumpNext();
  $('#hintb').onclick = () => hint();
  $('#solb').onclick = () => solution();
  $('#introbtn').onclick = () => {
    introShown = true;
    note();
  };
  /* One box for both the PGN file and the library name */
  $('#load').onclick = () => {
    if (inSession()) return;
    const d = $('#dlg'),
      box = document.createElement('div'),
      el = (t, o) => Object.assign(document.createElement(t), o);
    const close = () => {
      d.style.display = 'none';
    };
    d.cancel = close;
    box.className = 'card';
    box.style.cssText = 'max-height:100%;overflow:auto';
    const file = el('input', { type: 'file', accept: '.pgn,.txt' }),
      name = el('input', { type: 'text', maxLength: 60, placeholder: 'Library name' }),
      err = el('small', {}),
      row = el('div', { className: 'row' });
    file.style.cssText = 'display:block;width:100%;margin:6px 0 14px';
    err.setAttribute('role', 'alert');
    err.style.cssText = 'display:block;color:#d93025';
    file.onchange = () => {
      err.textContent = '';
    };
    const go = () => {
      const f = file.files[0],
        n = name.value.trim();
      /* each message appears under the field it is about */
      if (!n) {
        name.after(err);
        name.style.borderColor = '#d93025';
        name.focus();
        return (err.textContent = 'Enter a name.');
      }
      if (!f) {
        zone.after(err);
        return (err.textContent = 'Choose a PGN file.');
      }
      close();
      addLibrary(f, n, yes.checked ? (black.checked ? 'black' : 'white') : null);
    };
    /* how chapters are laid out in the file */
    const choices = (title, group, labels, on) => {
      const wrap = el('div', {}),
        inputs = labels.map(([text], i) => {
          const l = el('label', {}),
            r = el('input', { type: 'radio', name: group, checked: i === on });
          r.style.cssText = 'width:auto;margin:0 6px 0 0';
          l.style.cssText = 'margin-right:16px;cursor:pointer';
          l.append(r, text);
          wrap.appendChild(l);
          return r;
        });
      const all = el('div', {});
      all.append(el('p', { textContent: title }), wrap);
      return [all, ...inputs];
    };
    const [q1, yes, no] = choices(
      'Is your PGN split into chapters?',
      'chapterwise',
      [['Yes'], ['No']],
      1,
    );
    const [q2, white, black] = choices(
      'In the PGN, which colour’s name holds the chapter name?',
      'chaptername',
      [['White'], ['Black']],
      0,
    );
    q1.appendChild(el('small', { textContent: 'If you don’t know, choose No.' }));
    q2.style.display = 'none';
    yes.onchange = no.onchange = () => {
      q2.style.display = yes.checked ? '' : 'none';
    };
    name.oninput = () => {
      name.style.borderColor = '';
      err.textContent = '';
    };
    name.onkeydown = (e) => {
      if (e.key === 'Enter') go();
    };
    mkb(row, 'Create library', go);
    row.firstChild.className = 'p';
    mkb(row, 'Cancel', close);
    /* dashed zone: drop a file on it (or anywhere on the box), or pick one */
    const zone = el('div', {}),
      over = (on) => {
        zone.style.borderColor = on ? 'var(--ac)' : 'var(--bd)';
      };
    zone.style.cssText =
      'border:2px dashed var(--bd);border-radius:8px;padding:14px;text-align:center';
    file.style.margin = '8px 0 0';
    zone.append(el('div', { textContent: 'Drag and drop a PGN file here, or choose one:' }), file);
    /* used by the screen-wide drop handlers */
    box.id = 'newlib';
    box.over = over;
    box.take = (fl) => {
      if (!/\.(pgn|txt)$/i.test(fl[0].name))
        return (zone.after(err), (err.textContent = 'Drop a .pgn or .txt file.'));
      const t = new DataTransfer();
      t.items.add(fl[0]);
      file.files = t.files;
      file.onchange();
    };
    box.append(
      el('b', { textContent: 'New library' }),
      el('p', { textContent: 'Library name:' }),
      name,
      el('p', { textContent: 'PGN file:' }),
      zone,
      q1,
      q2,
      err,
      row,
    );
    d.textContent = '';
    d.appendChild(box);
    d.style.display = 'flex';
  };
  /* A file can be dropped anywhere on the screen; it opens the New library box if needed */
  const hasFile = (e) => [...(e.dataTransfer?.types || [])].includes('Files'),
    newBox = () => ($('#dlg').style.display === 'flex' ? $('#newlib') : null);
  addEventListener('dragover', (e) => {
    if (!hasFile(e)) return;
    e.preventDefault();
    newBox()?.over(true);
  });
  addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) newBox()?.over(false);
  });
  addEventListener('drop', (e) => {
    if (!hasFile(e)) return;
    e.preventDefault();
    const fl = e.dataTransfer.files;
    if (frozen || !fl.length) return;
    if ($('#dlg').style.display !== 'flex') $('#load').onclick();
    const box = newBox();
    if (box) {
      box.over(false);
      box.take(fl);
    }
  });
  /* Libraries: one database per PGN, so an import never touches another library */
  let LIBS = [{ id: 0, name: 'Starter Pack' }],
    LID = 0,
    rdb = null;
  const LMEM = new Map();
  const dbn = (id) => 'pgn-puzzles-cg' + (id ? '-' + id : '');
  async function openReg() {
    try {
      const r = indexedDB.open('pgn-libs', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('meta', { keyPath: 'id' });
      rdb = await rq(r);
      const x = await rq(rdb.transaction('meta').objectStore('meta').get('libs'));
      if (x && x.list.length) {
        LIBS = x.list;
        LID = x.active;
      }
    } catch {
      rdb = null;
      saveFailed();
    }
  }
  async function saveLibs() {
    if (!rdb || frozen) return;
    const t = rdb.transaction('meta', 'readwrite');
    t.objectStore('meta').put({ id: 'libs', list: LIBS, active: LID });
    await txd(t);
  }
  /* Three-dots button: shows Rename and Delete under its row */
  function dots(list, row, what, ren, del) {
    mkb(row, '⋯', () => {
      const n = row.nextElementSibling,
        open = n && n.className === 'acts';
      list.querySelector('.acts')?.remove();
      if (open) return;
      const a = document.createElement('div');
      a.className = 'acts';
      mkb(a, 'Rename', ren);
      if (del) {
        mkb(a, 'Delete', del);
        a.lastChild.style.color = '#b0665e';
      }
      row.after(a);
    });
    row.lastChild.title = 'Rename or delete';
    row.lastChild.setAttribute('aria-label', `Options for ${what}`);
  }
  async function askName(text, val, ok) {
    const n = await dlg(text, { input: 'text', val: val.slice(0, 60), ok });
    return n && n.trim();
  }
  async function renameLib(l) {
    $('#lib').open = false;
    const n = await askName('Rename library:', l.name, 'Rename');
    if (!n || !LIBS.includes(l)) return;
    l.name = n;
    await saveLibs();
    buildLibs();
  }
  async function renameSet(x) {
    $('#set').open = false;
    if (aset && aset.cur) return;
    const n = await askName('Rename set:', x.name, 'Rename');
    if (!n || !SETS.includes(x)) return;
    x.name = n;
    saveSets();
    renderSet();
  }
  function buildLibs() {
    const list = $('#liblist');
    list.textContent = '';
    $('#libcur').textContent = (LIBS.find((x) => x.id === LID) || LIBS[0]).name;
    for (const l of LIBS) {
      const row = document.createElement('div');
      mkb(row, l.name, () => pickLib(l.id));
      row.firstChild.className = l.id === LID ? 'name on' : 'name';
      dots(
        list,
        row,
        `library ${l.name}`,
        () => renameLib(l),
        LIBS.length > 1 && (() => delLib(l)),
      );
      list.appendChild(row);
    }
  }
  async function openLib(id) {
    if (!db) LMEM.set(LID, { mem, memMeta, mp: [...MP], SETS, aid: aset && aset.id });
    tok++;
    cur = -1;
    chess = null;
    fens = [];
    sel = jsub = -1;
    hkey = '';
    SELS = '';
    DET = null;
    OPENED.clear();
    SETS = [];
    aset = null;
    POOL = INP = null;
    PK = '';
    tick();
    $('#sessdet').textContent = '';
    LID = id;
    if (db) {
      db.close();
      await openDB(dbn(id));
      await loadSets();
    } else {
      const x = LMEM.get(id) || { mem: [], memMeta: null, mp: [], SETS: [] };
      mem = x.mem;
      memMeta = x.memMeta;
      MP.clear();
      x.mp.forEach(([k, v]) => MP.set(k, v));
      SETS = x.SETS;
      aset = SETS.find((y) => y.id === x.aid) || null;
      renderSet();
    }
    buildLibs();
  }
  async function showLib() {
    await refresh();
    if (!total) {
      await seed();
      await refresh();
    }
    await upgradePack();
    next();
  }
  function dropLib(id) {
    LMEM.delete(id);
    try {
      indexedDB.deleteDatabase(dbn(id));
    } catch {}
  }
  const inSession = () => {
    if (!(aset && aset.cur)) return false;
    say('End the session first.', 'bad');
    return true;
  };
  async function addLibrary(f, name, arr) {
    if (inSession()) return;
    const prev = LID,
      id = Date.now(),
      d = $('#dlg');
    d.innerHTML =
      '<div class="card" style="width:min(360px,100%)"><p id="impmsg">Reading the file…</p><progress id="impbar" max="100" value="0" style="width:100%;accent-color:var(--ac)"></progress></div>';
    d.style.display = 'flex';
    try {
      await openLib(id);
      if (!(await importFile(f, arr)))
        throw new Error(
          skipped.length
            ? `no puzzle in it could be read (${skipped.length} skipped; first: ${skipped[0]})`
            : 'no games with a [FEN] tag were found',
        );
      LIBS.push({ id, name });
      await saveLibs();
      buildLibs();
      d.style.display = 'none';
      next();
      if (skipped.length || noFen) importReport(name, total);
    } catch (e) {
      await openLib(prev);
      dropLib(id);
      await showLib();
      d.style.display = 'none';
      dlg(`“${f.name}” was not added: ${e.message}. Your libraries are unchanged.`, {
        single: true,
      });
    } finally {
      $('#prog').style.display = 'none';
    }
  }
  function importReport(name, added) {
    const d = $('#dlg'),
      box = document.createElement('div'),
      close = () => {
        d.style.display = 'none';
      };
    d.cancel = close;
    box.className = 'card';
    box.style.cssText = 'max-width:520px;max-height:100%;overflow:auto';
    box.append(
      Object.assign(document.createElement('p'), {
        textContent: `“${name}”: ${added.toLocaleString()} puzzles added, ${(skipped.length + noFen).toLocaleString()} skipped. Fix these in the PGN and load it again if you want them.`,
      }),
    );
    if (noFen)
      box.append(
        Object.assign(document.createElement('p'), {
          textContent: `${noFen.toLocaleString()} game${noFen > 1 ? 's' : ''} skipped: no [FEN] tag.`,
        }),
      );
    const ul = document.createElement('ul');
    ul.style.cssText = 'font-size:13px;padding-left:18px;overflow-wrap:anywhere';
    for (const t of skipped.slice(0, 200))
      ul.appendChild(Object.assign(document.createElement('li'), { textContent: t }));
    if (skipped.length > 200)
      ul.appendChild(
        Object.assign(document.createElement('li'), {
          textContent: `…and ${skipped.length - 200} more`,
        }),
      );
    box.append(ul);
    mkb(box, 'OK', close);
    d.textContent = '';
    d.appendChild(box);
    d.style.display = 'flex';
  }
  async function pickLib(id) {
    $('#lib').open = false;
    if (id === LID || inSession()) return;
    await openLib(id);
    await saveLibs();
    await showLib();
  }
  $('#lib').onclick = (e) => {
    if ($('#lib').classList.contains('off')) e.preventDefault();
  };
  async function delLib(l) {
    $('#lib').open = false;
    if (LIBS.length < 2 || inSession()) return;
    if (
      !(await dlg(
        `Delete the library “${l.name}”? Its puzzles, sets, sessions and progress will be removed. This cannot be undone.`,
        { ok: 'Delete library' },
      ))
    )
      return;
    if (LIBS.length < 2 || !LIBS.includes(l) || inSession()) return;
    LIBS = LIBS.filter((x) => x !== l);
    if (l.id !== LID) {
      await saveLibs();
      dropLib(l.id);
      buildLibs();
      return;
    }
    await openLib(LIBS[0].id);
    await saveLibs();
    dropLib(l.id);
    await showLib();
  }
  /* Backup: every library with its puzzles, progress and sets, as one JSON file */
  const STORES = ['puz', 'prog', 'meta'];
  async function openRaw(name) {
    const r = indexedDB.open(name, 3);
    r.onupgradeneeded = () => {
      for (const n of STORES)
        if (!r.result.objectStoreNames.contains(n))
          r.result.createObjectStore(n, { keyPath: 'id' });
    };
    return rq(r);
  }
  async function exportBackup() {
    if (inSession()) return;
    if (!db || !rdb)
      return say('This browser is not saving data, so there is nothing to export.', 'bad');
    try {
      await saveSets();
      const data = {};
      for (const l of LIBS) {
        const d = await openRaw(dbn(l.id)),
          t = d.transaction(STORES),
          o = {};
        const all = await Promise.all(STORES.map((n) => rq(t.objectStore(n).getAll())));
        STORES.forEach((n, k) => (o[n] = all[k]));
        data[l.id] = o;
        d.close();
      }
      const text = JSON.stringify({
          app: 'pgn-puzzle-trainer',
          version: 1,
          libs: LIBS,
          active: LID,
          data,
        }),
        name = `puzzle-trainer-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const dl = window.claude && window.claude.use ? await window.claude.use('downloads') : null;
      if (dl) await dl.save({ filename: name, data: text });
      else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      }
      say('Backup created.', 'ok');
    } catch (e) {
      say(`Export did not finish: ${(e && e.message) || 'cancelled'}.`, 'bad');
    }
  }
  async function importBackup(f, replace) {
    if (inSession()) return;
    if (!db || !rdb)
      return say('This browser is not saving data, so a backup cannot be restored.', 'bad');
    let b;
    try {
      b = JSON.parse(await f.text());
    } catch {
      b = null;
    }
    const ok =
      b &&
      b.app === 'pgn-puzzle-trainer' &&
      b.version === 1 &&
      Array.isArray(b.libs) &&
      b.libs.length &&
      b.libs.every(
        (l) =>
          l &&
          typeof l.name === 'string' &&
          b.data &&
          b.data[l.id] &&
          STORES.every((n) => Array.isArray(b.data[l.id][n])),
      );
    if (!ok) return say(`“${f.name}” is not a puzzle trainer backup. Nothing was changed.`, 'bad');
    /* write into new databases first, so a failure leaves the current data untouched */
    const base = Date.now(),
      taken = new Set(replace ? [] : LIBS.map((l) => l.name));
    /* a repeated name gets a suffix */
    const next = b.libs.map((l, k) => {
      let name = l.name;
      for (let n = 1; taken.has(name); n++) name = `${l.name} (imported${n > 1 ? ' ' + n : ''})`;
      taken.add(name);
      return { id: base + k, name, from: l.id };
    });
    try {
      for (const l of next) {
        const d = await openRaw(dbn(l.id)),
          t = d.transaction(STORES, 'readwrite'),
          done = txd(t);
        for (const n of STORES) for (const row of b.data[l.from][n]) t.objectStore(n).put(row);
        await done;
        d.close();
      }
    } catch (e) {
      next.forEach((l) => dropLib(l.id));
      return say('The backup could not be imported. Your current data is unchanged.', 'bad');
    }
    const added = next.map(({ id, name }) => ({ id, name }));
    if (replace) {
      const old = LIBS;
      LIBS = added;
      /* open the library that was active when the backup was made */
      await openLib((next.find((l) => l.from === b.active) || next[0]).id);
      await saveLibs();
      old.forEach((l) => dropLib(l.id));
      await showLib();
      return dlg(
        `Your libraries were replaced with the backup: ${added.map((l) => l.name).join(', ')}.`,
        { single: true },
      );
    }
    LIBS = [...LIBS, ...added];
    await saveLibs();
    buildLibs();
    say(
      `Added ${next.length === 1 ? '1 library' : next.length + ' libraries'} from the backup: ${next.map((l) => l.name).join(', ')}. Pick ${next.length === 1 ? 'it' : 'one'} in the Library list.`,
      'ok',
    );
  }
  const bmenu = (open) => {
    $('#bmenu').style.display = open ? '' : 'none';
    $('#bmore').setAttribute('aria-expanded', open);
  };
  $('#bmore').onclick = () => bmenu($('#bmenu').style.display === 'none');
  /* any other click, including a choice in the menu, closes it */
  document.addEventListener('click', (e) => {
    if (!$('#bmore').contains(e.target)) bmenu(false);
  });
  /* ask what to do with the current libraries before the file is chosen */
  let bReplace = false;
  $('#bexp').onclick = exportBackup;
  $('#bimp').onclick = async () => {
    if (inSession()) return;
    const how = await dlg('Import a backup: add it to your current libraries, or replace them?', {
      ok: 'Add to current',
      alt: 'Replace current',
    });
    if (how === null) return;
    if (
      how === 'alt' &&
      !(await dlg(
        `Replace your current libraries (${LIBS.map((l) => l.name).join(', ')})? Once the backup is imported, their puzzles, sets, sessions and progress will be deleted. This cannot be undone.`,
        { ok: 'Delete and replace' },
      ))
    )
      return;
    bReplace = how === 'alt';
    $('#bfile').click();
  };
  $('#bfile').onchange = (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) importBackup(f, bReplace);
  };
  $('#rp').onclick = async () => {
    const A = aset;
    if (A && !canPlay()) return say(noSet(), 'bad');
    if (!A && SETS.length) return say('Select the set you want to reset.', 'bad');
    if (
      !(await dlg(
        A
          ? `Reset cycle ${cyc()} of “${A.name}”? Its solved/failed marks, sessions and totals will be deleted. This cannot be undone.`
          : 'Reset all solved/failed marks? This cannot be undone.',
        { ok: 'Reset progress' },
      ))
    )
      return;
    if (aset !== A || (A && !canPlay())) return;
    const x = pre();
    if (A) {
      Object.assign(A, { sessions: [], sol: 0, fail: 0, cur: null });
      SELS = '';
      $('#sessdet').textContent = '';
      saveSets();
      tick();
      renderSet();
    }
    if (db) {
      const t = db.transaction('prog', 'readwrite'),
        st = t.objectStore('prog');
      for (const k of await rq(st.getAllKeys())) if (mine(k, x)) st.delete(k);
      await txd(t);
    } else for (const k of [...MP.keys()]) if (mine(k, x)) MP.delete(k);
    switchProg();
  };
  document.addEventListener('click', (e) => {
    if (e.target.tagName === 'BUTTON') e.target.blur();
  });
  $('#stepb').onclick = () => step(-1);
  $('#stepf').onclick = () => step(1);
  const typing = (t) =>
    t.isContentEditable ||
    t.tagName === 'TEXTAREA' ||
    (t.tagName === 'INPUT' &&
      !['checkbox', 'radio', 'button', 'range', 'file', 'submit', 'reset'].includes(t.type));
  /* Space acts as Next in cycle 1 of a set, otherwise as To solve */
  const KEYS = {
    ' ': () => (aset && !aset.ended && cyc() === 1 ? nav(1) : jumpNext()),
    ArrowLeft: () => step(-1),
    ArrowRight: () => step(1),
    n: () => nav(1),
    p: () => nav(-1),
    j: () => solution(),
    h: () => hint(),
    z: () => setZen(!ZEN),
    m: () => toggleMute(),
  };
  /* keys that repeat while held, at most one step per REPEAT_MS, and never before the last one has finished */
  const HOLD = ['ArrowLeft', 'ArrowRight', 'n', 'p'],
    REPEAT_MS = 150;
  let keyAt = 0,
    keyBusy = false;
  const dlgOpen = () => $('#dlg').style.display === 'flex';
  addEventListener('keydown', (e) => {
    if (frozen || e.ctrlKey || e.metaKey || e.altKey || dlgOpen() || isPaused() || typing(e.target))
      return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key,
      f = KEYS[k];
    if (!f) return;
    e.preventDefault();
    if (e.repeat && (!HOLD.includes(k) || keyBusy || performance.now() - keyAt < REPEAT_MS)) return;
    if (document.activeElement && document.activeElement !== document.body)
      document.activeElement.blur();
    keyAt = performance.now();
    keyBusy = true;
    Promise.resolve(f()).finally(() => (keyBusy = false));
  });
  addEventListener('keyup', (e) => {
    if (e.key === ' ' && !dlgOpen() && !typing(e.target)) e.preventDefault();
  });

  /* wait for this tab's turn before reading any saved data */
  if (navigator.locks) {
    let take = false;
    try {
      take = !!sessionStorage.getItem('takeover');
      sessionStorage.removeItem('takeover');
    } catch {}
    if (!(await claim(take))) {
      frozen = true;
      await new Promise((go) =>
        cover(async (o) => {
          await claim(true);
          o.remove();
          for (const e of document.body.children) e.inert = false;
          frozen = false;
          go();
        }),
      );
    }
    /* puzzle times may have changed while waiting */
    try {
      spent.clear();
      for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem('ptime')) || {}))
        spent.set(k, v);
    } catch {}
  }
  await openReg();
  await openDB(dbn(LID));
  await loadSets();
  buildLibs();
  /* First visit only: how to use the trainer */
  function showHelp() {
    const d = $('#dlg'),
      box = document.createElement('div'),
      el = (t, x) => Object.assign(document.createElement(t), { textContent: x }),
      ul = el('ul', '');
    box.className = 'card';
    box.style.cssText = 'max-height:100%;overflow:auto;text-align:left';
    ul.style.cssText =
      'padding-left:18px;margin:12px 0;display:grid;gap:8px;font-size:14px;line-height:1.4';
    for (const t of [
      'Add your puzzles: press + next to Library and choose a PGN file.',
      'Create a set and keep repeating it to build pattern recognition. Each repetition of a set is called a cycle.',
      'Puzzles are ready to be solved as soon as they are imported, but to track progress, attempt them in a session.',
      'A puzzle can only be attempted once in a cycle.',
    ])
      ul.appendChild(el('li', t));
    const close = () => {
      d.style.display = 'none';
    };
    d.cancel = close;
    box.append(el('b', 'How to use the puzzle trainer'), ul);
    mkb(box, 'Got it', close);
    box.lastChild.className = 'p';
    d.textContent = '';
    d.appendChild(box);
    d.style.display = 'flex';
  }
  try {
    if (!localStorage.getItem('seenhelp') && $('#dlg').style.display !== 'flex') {
      showHelp();
      localStorage.setItem('seenhelp', '1');
    }
  } catch {}
  await refresh();
  if (!total) {
    await seed();
    await refresh();
  }
  await upgradePack();
  next();
  /* Board size: drag the corner grip, or focus it and use the arrow keys. Remembered on this device. */
  const grip = $('#grip');
  let scale = 0.95,
    from = null;
  function setScale(v) {
    scale = Math.min(1, Math.max(0.5, v || 0.95));
    document.documentElement.style.setProperty('--scale', scale);
    grip.setAttribute('aria-valuenow', Math.round(scale * 100));
  }
  const keepScale = () => {
    try {
      localStorage.setItem('bsize', scale);
    } catch {}
  };
  let saved = 0.95;
  try {
    saved = +localStorage.getItem('bsize') || 0.95;
  } catch {}
  setScale(saved);
  grip.onpointerdown = (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    from = { x: e.clientX, y: e.clientY, s: scale, w: $('#board').offsetWidth };
  };
  grip.onpointermove = (e) => {
    if (from) setScale((from.s * (from.w + e.clientX - from.x + e.clientY - from.y)) / from.w);
  };
  grip.onpointerup = grip.onpointercancel = () => {
    if (from) {
      from = null;
      keepScale();
    }
  };
  grip.ondblclick = () => {
    setScale(0.95);
    keepScale();
  };
  grip.onkeydown = (e) => {
    const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    setScale(scale + d * 0.05);
    keepScale();
  };
})();
