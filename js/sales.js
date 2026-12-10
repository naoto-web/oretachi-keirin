/* sales.js — 「実績」タブ＝note売上（2026-09-30 Naoto「note売上との連携」）
   ・中身＝GASの app=sales（人×記事の集計値）。全員分＝見てよい管理者だけ／🔄9/30 配信者＝本人の行だけ（scope=mine・GASのスイッチがONのとき）
   ・月＝レース日の月。出勤日数＝シフト（実際に誰が出た）。シートが無い月は「その枠の記事が売れた日」で数える
   ・全員＝人ごとの一覧（押すとその人）／個人＝売上（手数料の前・後）・出勤日数・1出勤あたり（昼・夜・グレード）＋記事ごとの一覧
   ・🔴人名・金額はGASが返す（このファイルに書かない＝公開リポジトリ）
   ・🆕11/3 速く＝前回の控えを即出す＋今の月と全部の月を同時に読む＋月切替は通信なし（load の上の説明） */
var SALES = (function () {
  var u = window.OKL.u;
  var st = { ym: '', who: '', data: {}, shift: {}, loading: false, err: '' };
  // 列＝GASの SALES_COLS と同じ並び
  //   🆕11/25 mail＝1：購入通知メールから作った行（速報＝CSVで確定する前・手数料は推定）
  var C = { who: 0, day: 1, slot: 2, waku: 3, place: 4, races: 5, g: 6, title: 7, n: 8, gross: 9, tip: 10, fee: 11, mail: 12 };
  var TIP_ONLY = '（チップ）';   // メールのチップは、どの記事に付いたか分からない＝この名前の1行で届く
  var WAKU = { 'モ': 'モーニング', 'デ': 'デイ', 'ナ': 'ナイター', 'ミ': 'ミッド' };
  var KC = { 'モ': 'kc-morning', 'デ': 'kc-day', 'ナ': 'kc-night', 'ミ': 'kc-mid' };
  var RANK = { 'モ': 0, 'デ': 1, 'ナ': 2, 'ミ': 3 };
  // 区分が分からない記事＝昼はデイの後ろ・夜はミッドの後ろ
  function wakuRank(r) { return r[C.waku] in RANK ? RANK[r[C.waku]] : r[C.slot] === '昼' ? 1.5 : 3.5; }

  function members() { return (SHIFT.state().members || []); }
  function colorOf(n) { var m = members().filter(function (x) { return x.name === n; })[0]; return (m && m.color) || '#9aa0aa'; }
  function yen(n) { return u.yen(n) + '円'; }
  function dateOf(ym, day) { return ym + '-' + ('0' + day).slice(-2); }
  function dayClass(date) { var dw = u.dow(date); return dw === 0 || u.holidayOf(date) ? 'sun' : dw === 6 ? 'sat' : ''; }

  /* 🆕11/3 読み込みを速く（Naoto「実績データの表示も遅い」）。以前は GAS を4回、順番に待っていた
       （今の月→その月のシフト→全部の月→各月のシフト＝1回2〜4秒なので全部そろうまで12秒前後）
     ①前回の控え（端末）があれば開いた瞬間に出し、裏で最新を取る（ホームの収支発表・シフトの月の控えと同じ型）
     ②控えが無いときは「今の月」と「全部の月」を同時に送る（順番に待たない）
     ③月を変えるときは通信しない＝全部の月（all）に各月の行が丸ごと入っているので、そこから組み立てる
     ④シフトはシフトタブの控え（SHIFT.cached）を先に使う＝同じ月を二度読まない
     控え＝鍵の頭6文字＋プレビュー中の人ごと（管理者の中身が配信者の画面に混ざらない）。10分以内の控えなら読み直さない */
  var SNAP_LS = 'gakuya:sales:snap:' + (CONFIG.KEY || '').slice(0, 6) + ':' + (CONFIG.AS || '');
  var SNAP_FRESH_MS = 10 * 60000;
  function readSnap() {
    try {
      var s = JSON.parse(localStorage.getItem(SNAP_LS) || 'null');
      if (!s || !s.all || !s.months || !s.months.length) return false;
      st.all = s.all; st.hits = s.hits || {}; st.buyers = s.buyers || []; st.months = s.months; st.asof = s.asof || '';
      st.mine = !!s.mine; st.me = s.me || ''; st.shift = s.shift || {}; st.snapAt = s.at || 0;
      if (st.mine) st.who = st.me;
      st.ym = s.months[s.months.length - 1].ym;   // 開いたときはいちばん新しい月（GASの既定と同じ）
      fillData();
      return true;
    } catch (e) { return false; }
  }
  function saveSnap() {
    if (!st.all || !st.months) return;
    try { localStorage.setItem(SNAP_LS, JSON.stringify({ at: st.snapAt || Date.now(), all: st.all, hits: st.hits, buyers: st.buyers, months: st.months, asof: st.asof, mine: st.mine, me: st.me, shift: st.shift })); }
    catch (e) { /* 端末に置けなくても表示は続く */ }
  }
  // どの返事にも入っている共通の情報（月の一覧・本人だけか・名前・「◯日まで」）
  //   配信者（scope=mine）＝GASが本人の行だけ返す。画面も本人の個人画面だけ（人選び・全員の表・全員の比較は出さない）
  function take(d) {
    st.months = d.months; st.mine = d.scope === 'mine'; st.me = d.me;
    if (st.mine) st.who = d.me;
    var asofs = (d.months || []).map(function (m) { return m.asof || ''; }).filter(Boolean).sort();
    if (asofs.length) st.asof = asofs[asofs.length - 1];   // いちばん新しい月の「◯日まで」（売上の無い月を見ていても消さない＝10/6）
  }
  // その月の d を all から組み立てる（GASの app=sales&ym=その月 と同じ中身。売上の無い月は予想の成績だけ）
  function synth(ym) {
    var m = (st.months || []).filter(function (x) { return x.ym === ym; })[0];
    if (!m) return null;
    var d = { ok: true, scope: st.mine ? 'mine' : 'all', me: st.me, ym: ym, months: st.months, asof: '', rows: [] };
    if (m.nosales) { d.nosales = true; d.hitsAsof = m.hitsAsof; return d; }
    if (!st.all || !st.all[ym]) return null;
    d.asof = m.asof; d.rows = st.all[ym];
    return d;
  }
  function fillData() {
    st.data = {};
    (st.months || []).forEach(function (m) { var d = synth(m.ym); if (d) st.data[m.ym] = d; });
  }
  // シフト＝出勤日数のため。undefined＝まだ／null＝その月のシートが無い（売れた日で数える）
  var shiftReq = {};
  function shiftMonths() {   // シフトのシートがある月（シフトタブの中身か、シフトの返事の months から）
    var a = (((SHIFT.state().data || {}).months) || []).map(function (m) { return m.ym; });
    return a.concat(st.shiftMonths || []);
  }
  function shiftOf(ym) {
    if (st.shift[ym] !== undefined) return st.shift[ym];
    var c = SHIFT.cached && SHIFT.cached(ym);   // シフトタブが読んだ控え＝同じ月を二度読まない
    if (c) { st.shift[ym] = c.rows && !c.namesHidden ? c : null; return st.shift[ym]; }
    return undefined;
  }
  function needShift(ym, force) {
    if (shiftReq[ym]) return shiftReq[ym];
    if (!force && shiftOf(ym) !== undefined) return Promise.resolve();
    return (shiftReq[ym] = API.shift(ym).then(function (s) {
      // 未公開の月（配信者には空のシフトが返る・10/1〜）は出勤に使わない＝売れた日で数える。シートが無い月は失敗する＝同じ
      st.shift[ym] = s.rows && !s.namesHidden ? s : null;
      if (s.months) st.shiftMonths = s.months.map(function (m) { return m.ym; });
    }, function () { st.shift[ym] = null; }).then(function () { delete shiftReq[ym]; }));
  }
  function redraw() { var y = window.scrollY; draw(); window.scrollTo(0, y); }   // 裏で届いた分を描き直しても見ていた位置のまま

  // 控えが無いとき＝今の月と全部の月を同時に送る（今の月＋そのシフトがそろったら描く。全部の月は届いたら描き足す）
  //   force＝「最新にする」（シフトタブの控えも使わずその月のシフトを読み直す）
  function load(ym, force) {
    st.loading = true; st.err = ''; draw();
    loadAll(force);
    API.sales(ym).then(function (d) {
      take(d);
      st.data[d.ym] = d; st.ym = d.ym;
      if (!d.ym || d.nosales) return;      // 売上の無い月はシフトを読まない（出勤日数は売上の画面でしか使わない）
      return needShift(d.ym, force);
    }).catch(function (e) { st.err = e.code === 'notyet' ? 'notyet' : 'net'; })
      .then(function () { st.loading = false; draw(); });
  }
  // 控えを出したあと、裏で最新を取る（全部の月＋見ている月と今月のシフト）。10分以内の控えなら取らない
  function refresh() {
    if (st.refreshing) return;
    if (st.snapAt && Date.now() - st.snapAt < SNAP_FRESH_MS) return;
    st.refreshing = true; draw();
    var yms = [st.ym, u.ymd(new Date()).slice(0, 7)].filter(function (v, i, a) { return v && a.indexOf(v) === i; });
    Promise.all([loadAll(true)].concat(yms.filter(function (ym) { return shiftMonths().indexOf(ym) >= 0; }).map(function (ym) { return needShift(ym, true); })))
      .then(function () { st.refreshing = false; saveSnap(); redraw(); });
  }
  // 月を変える＝all から組み立てた d があれば通信しない。そのとき見ていた位置のまま
  function goYm(ym) {
    var y = window.scrollY; st.ym = ym;
    if (!st.data[ym]) { var s = synth(ym); if (s) st.data[ym] = s; }
    if (st.data[ym]) {
      draw(); window.scrollTo(0, y);
      // その月のシフトをまだ読んでいなければ裏で（出勤日数が「売れた日」→「シフト」に直る）
      if (!st.data[ym].nosales && shiftOf(ym) === undefined && shiftMonths().indexOf(ym) >= 0) needShift(ym).then(redraw);
    } else { st.keepY = y; load(ym); }   // 読み込み後に元の位置へ（draw の最後）
  }

  /* 🆕11/25 その月のデータが「どこまで入っているか」（購入通知メールの毎朝の反映から、人によって違う）
       転送を始めた人＝きのうまで（その日は丸1日ぶん）／まだの人＝CSVの最後の日まで
     ・GASが月ごとに by＝{ 名前: { asof, full, mail } } を返す（途中の人だけ。入っていない人＝月末までそろっている）
     ・who を渡す＝その人／渡さない＝全員のうちいちばん手前の日（チーム計を比べるとき＝全員そろっている日）
     ・by が無い月（前の送り方）＝今までどおり、いちばん新しい月の「◯日まで」を全員に使う
     返り値＝{ asof, full } か null（月末までそろっている） */
  function monthOf(ym) { return (st.months || []).filter(function (m) { return m.ym === ym; })[0] || null; }
  function asofInfo(ym, who) {
    var m = monthOf(ym);
    if (m && m.by) {
      if (who) return m.by[who] || null;
      var ks = Object.keys(m.by);
      if (!ks.length) return null;
      var min = ks.map(function (k) { return m.by[k].asof; }).sort()[0];
      return { asof: min, full: ks.every(function (k) { return m.by[k].asof !== min || m.by[k].full; }) ? 1 : 0 };
    }
    return st.asof && st.asof.slice(0, 7) === ym ? { asof: st.asof, full: 0 } : null;
  }
  // 見出しに出す「◯日まで」。全員の画面で人によって違うときは「11/15〜11/24」
  function asofLabel(ym, who) {
    var m = monthOf(ym);
    if (!who && m && m.by) {
      var as = Object.keys(m.by).map(function (k) { return m.by[k].asof; }).sort();
      if (as.length && as[0] !== as[as.length - 1]) return u.mdShort(as[0]) + '〜' + u.mdShort(as[as.length - 1]);
    }
    var a = asofInfo(ym, who);
    return a ? u.mdShort(a.asof) : '';
  }
  // その人のその月に、メールから作った行（速報）があるか
  function hasMail(rows, who) { return rows.some(function (r) { return r[C.mail] && (!who || r[C.who] === who); }); }

  // 人ごとの数字。シフトがあれば出勤日＝シフト、無ければ売れた日
  // maxDay＝その日までで数える（前月比で「先月の同じ日まで」とそろえるとき・9/30）
  function stats(rows, who, shift, ym, maxDay) {
    var mine = rows.filter(function (r) { return r[C.who] === who && (!maxDay || r[C.day] <= maxDay); });
    // 記事の本数＝売れた記事（メールのチップだけの行は記事に数えない）
    var s = { gross: 0, tip: 0, fee: 0, n: 0, arts: mine.filter(function (r) { return r[C.title] !== TIP_ONLY; }).length, mail: 0, by: { '昼': 0, '夜': 0, G: 0 }, days: {}, dayD: {}, dayN: {}, dayG: {}, basis: shift ? 'shift' : 'sold' };
    mine.forEach(function (r) {
      var v = r[C.gross] + r[C.tip];
      if (r[C.mail]) s.mail++;
      s.gross += r[C.gross]; s.tip += r[C.tip]; s.fee += r[C.fee]; s.n += r[C.n];
      s.by[r[C.slot]] += v;
      if (r[C.g]) s.by.G += v;
      if (!shift) {
        s.days[r[C.day]] = 1;
        (r[C.slot] === '昼' ? s.dayD : s.dayN)[r[C.day]] = 1;
        if (r[C.g]) s.dayG[r[C.day]] = 1;
      }
    });
    if (shift) {
      // noteのデータが途中までの月（例：9/18まで）は、その日までの出勤だけ数える（1出勤あたりが薄まらないように）
      //   🆕11/25 「その日」は人ごと（asofInfo）
      var ai = asofInfo(ym, who), upto = ai ? ai.asof : '9999';
      shift.rows.forEach(function (r) {
        if (r.date > upto || (maxDay && +r.date.slice(8) > maxDay)) return;
        var d = +r.date.slice(8), inD = r.day.indexOf(who) >= 0, inN = r.night.indexOf(who) >= 0;
        if (inD || inN) s.days[d] = 1;
        if (inD) s.dayD[d] = 1;
        if (inN) s.dayN[d] = 1;
        [r.grade, r.grade2].forEach(function (g) { if (g && ((g.slot === '夜' && inN) || (g.slot !== '夜' && inD))) s.dayG[d] = 1; });   // 10/1 昼夜両方の日は grade2
      });
    }
    s.total = s.gross + s.tip;
    s.net = s.total - s.fee;
    s.nd = Object.keys(s.days).length; s.nD = Object.keys(s.dayD).length; s.nN = Object.keys(s.dayN).length; s.nG = Object.keys(s.dayG).length;
    return s;
  }
  function per(v, n) { return n ? yen(v / n) : '—'; }

  // ── 前月比（9/30 Naoto②）。途中までの月（9/18まで等）は、先月も同じ日までで比べる＝「先月同期比」 ──
  function prevYm(ym) { var ks = Object.keys(st.all || {}).sort(), i = ks.indexOf(ym); return i > 0 ? ks[i - 1] : ''; }
  // 10/6 月末までそろった月（9/30まで等）は途中の月にしない＝「先月比」
  //   🆕11/25 who＝その人の「◯日まで」（渡さない＝全員そろっている日）
  function partialDay(ym, who) { var a = asofInfo(ym, who); return a && a.asof.slice(0, 7) === ym && +a.asof.slice(8) < u.daysIn(ym) ? +a.asof.slice(8) : 0; }
  /* ── 先月ペース比（10/16 Naoto「先月の1日平均×今月の出勤で比べた方がよくない？」→ 月末の月も途中の月もこれだけ）──
     ・物差し＝先月まるごとの「昼1出勤あたり」×今月の昼出勤日数＋「夜1出勤あたり」×今月の夜出勤日数
       ＝今月の出勤のしかたで先月と同じペースだったら、ここまでにいくらか。前半・後半に出勤が偏っても比べられる
       🔑昼・夜を分ける＝夜の方が売れるので、1日平均でまとめると「今月は夜が多い人」が上がって見える
     ・今月が途中のとき＝最後の日（noteを書き出した日）は途中までしか入っていない＝その前日までで比べる
     ・手取り＝物差しの売上×先月の手取りの割合／出勤日数＝先月の出勤日数×経過日数÷先月の日数／記事＝先月の1出勤あたりの本数×今月の出勤
     ・1出勤あたり・1記事あたり＝先月まるごとの値と比べる
     ⚠️グレード開催の多い少ないはそろえていない（先月にGが多いと今月が低めに出る） */
  // 🔄11/20 Naoto「毎月、15日までの比較と1月分の比較でそれぞれやりたい」＝16日以降まで入った途中の月も15日で切る（取り込みが遅れても数字がぶれない）
  //   送る側（売上データ作り.py の cut15）が15日で切るので、15日までのデータは15日が丸ごと入っている＝前日に戻さない
  //   🆕11/25 メールでつながっている人＝最後の日（きのう）も丸1日ぶん入っている（full）＝前日に戻さない
  function cutDay(ym, who) {
    var p = partialDay(ym, who), a = asofInfo(ym, who);
    return !p ? 0 : p >= 15 ? 15 : a && a.full ? p : p - 1;
  }
  function paceOf(who, ym, rows, shift) {
    var pym = prevYm(ym);
    if (!pym || !cutDay(ym, who) && partialDay(ym, who)) return null;   // 途中の月で、比べられる日が1日も無い
    var prev = stats(st.all[pym], who, st.shift[pym] || null, pym);
    if (!prev.nd || !prev.total) return null;
    var cut = cutDay(ym, who);
    var cur = stats(rows, who, shift, ym, cut || undefined);
    var all = prev.total / prev.nd;
    var rD = prev.nD ? prev.by['昼'] / prev.nD : all, rN = prev.nN ? prev.by['夜'] / prev.nN : all;
    var expTotal = rD * cur.nD + rN * cur.nN;
    var days = cut || u.daysIn(ym);
    return { prev: prev, cur: cur, expTotal: expTotal, expNet: expTotal * prev.net / prev.total,
             expNd: prev.nd * days / u.daysIn(pym), expArts: prev.arts / prev.nd * cur.nd };
  }
  // チーム計＝毎日どの枠も誰かが出ている＝出勤の偏りは無い。先月の1日あたり×今月の日数と比べる
  function teamPace(ym, rows, shift) {
    var pym = prevYm(ym);
    if (!pym || !cutDay(ym) && partialDay(ym)) return null;
    var cut = cutDay(ym), days = cut || u.daysIn(ym), pd = u.daysIn(pym);
    var t = { total: 0, net: 0, pt: 0, pn: 0 };
    members().forEach(function (m) {
      var c = stats(rows, m.name, shift, ym, cut || undefined), p = stats(st.all[pym], m.name, st.shift[pym] || null, pym);
      t.total += c.total; t.net += c.net; t.pt += p.total; t.pn += p.net;
    });
    if (!t.pt) return null;
    return { total: t.total, net: t.net, expTotal: t.pt / pd * days, expNet: t.pn / pd * days };
  }
  // 変化の札：▲▼＋数字（色は「上がる＝よい」前提で緑・赤。矢印があるので色だけに頼らない）
  function delta(cur, prev, kind) {
    if (prev == null || cur == null || (kind !== 'day' && kind !== 'pt' && !prev)) return '';
    var d = kind === 'pct' ? (cur / prev - 1) * 100 : cur - prev;
    if (!isFinite(d)) return '';
    var txt = kind === 'pct' ? Math.abs(d).toFixed(0) + '%' : kind === 'pt' ? Math.abs(d).toFixed(1) + 'pt' : Math.abs(d) + (kind === 'day' ? '日' : kind === 'person' ? '人' : '');
    if (Math.abs(d) < (kind === 'pct' ? 0.5 : kind === 'pt' ? 0.05 : 1)) return '<span class="dl-flat">±0</span>';
    return '<span class="' + (d > 0 ? 'dl-up' : 'dl-down') + '">' + (d > 0 ? '▲' : '▼') + txt + '</span>';
  }
  // 🔄10/16 Naoto：表記は月の途中＝先月同期比／月末までそろった月＝先月比（中身はどちらもペース比・注意書きは出さない）
  function deltaLabel(ym, who) { return !partialDay(ym, who) ? '先月比' : cutDay(ym, who) === 15 ? '先月同期比(〜15日)' : '先月同期比'; }

  // ── 的中（9/30 Naoto①）＝配信コンソールの予想を配信画面と同じ判定にかけた数字。8/14〜 ──
  var H = { who: 0, day: 1, slot: 2, waku: 3, note: 4, settled: 5, hit: 6, inv: 7, ref: 8, g: 9, kind: 10 };   // 10/1〜 g＝グレード開催のレース／kind＝チャレンジ・ガールズ
  function hitStats(ym, who, maxDay) {
    var rows = ((st.hits || {})[ym] || []).filter(function (r) { return r[H.who] === who && (!maxDay || r[H.day] <= maxDay); });
    if (!rows.length) return null;
    var s = { settled: 0, hit: 0, inv: 0, ref: 0, nSettled: 0, nHit: 0, nInv: 0, nRef: 0, last: 0 };
    rows.forEach(function (r) {
      s.settled += r[H.settled]; s.hit += r[H.hit]; s.inv += r[H.inv]; s.ref += r[H.ref];
      if (r[H.note]) { s.nSettled += r[H.settled]; s.nHit += r[H.hit]; s.nInv += r[H.inv]; s.nRef += r[H.ref]; }
      s.last = Math.max(s.last, r[H.day]);
    });
    s.rate = s.settled ? s.hit / s.settled * 100 : null;
    s.back = s.inv ? s.ref / s.inv * 100 : null;
    s.nRate = s.nSettled ? s.nHit / s.nSettled * 100 : null;
    s.nBack = s.nInv ? s.nRef / s.nInv * 100 : null;   // 10/1 Yの要望「note回収率」
    // 🆕10/3 配信者の要望（共有タブ）「ライブ予想とnote予想は別で」＝ライブ予想＝note記事でない予想（全部−note）
    s.lSettled = s.settled - s.nSettled; s.lHit = s.hit - s.nHit; s.lInv = s.inv - s.nInv; s.lRef = s.ref - s.nRef;
    s.lRate = s.lSettled ? s.lHit / s.lSettled * 100 : null;
    s.lBack = s.lInv ? s.lRef / s.lInv * 100 : null;
    return s;
  }
  // 見出しの期間＝その月に予想データがある最初の日〜最後の日（チーム全体）。🔄9/30 Naoto「9月なのにスタートが8/14」
  //   ＝以前は「8/14〜」（データが残っている始まり）を全部の月に出していて、9月の成績が8/14からに読めた
  function hitRangeLabel(ym) {
    var rows = (st.hits || {})[ym] || [];
    if (!rows.length) return '・予想データは8/14から';
    var days = rows.map(function (r) { return r[H.day]; });
    var a = Math.min.apply(null, days), b = Math.max.apply(null, days), m = +ym.slice(5);
    var first = Object.keys(st.hits).filter(function (k) { return (st.hits[k] || []).length; }).sort()[0] === ym;
    return '・' + m + '/' + a + '〜' + m + '/' + b + (first && a > 1 ? '（予想データは' + m + '/' + a + 'から）' : '');
  }
  // 購入者を数えた期間（例 10/1〜10/16）。途中の月は最終決済日まで・丸ごとの月は月末まで
  function buyRange(ym, who) {
    var m = +ym.slice(5), end = partialDay(ym, who) || u.daysIn(ym);
    return m + '/1〜' + m + '/' + end;
  }
  function pct1(v) { return v == null ? '—' : v.toFixed(1) + '%'; }
  // 🆕10/1 Naoto「時間帯別の的中率・回収率」＝区分ごとに分けた成績の表（グレード・チャレンジ・ガールズもあとで同じ表に足す）
  //   keyOf(行)→区分の名前（null＝数えない）。order＝表の並び
  var WAKU_NAME = { 'モ': 'モーニング', 'デ': 'デイ', 'ナ': 'ナイター', 'ミ': 'ミッド' };
  // keepEmpty＝実績の無い区分も行を出す（数字は「—」）＝10/2 Naoto「グレードの実績が無い人もグレードの行は出す」
  // ※旧 hitBy・hitTable・wakuTable・kindTable（種類別・時間帯別の別々の枠）は 10/19 に1つの表（hitCards）へまとめた

  // ── 購入者数（9/30 Naoto③）＝人数だけ（名前は持っていない）。🔄同日 配信者にも本人分は見せる（本人のnoteから数えた本人の客の人数）＝GASが本人の行だけ返す ──
  function buyerOf(who, ym) { return (st.buyers || []).filter(function (r) { return r[0] === who && r[1] === ym; })[0] || null; }

  // 月の矢印「‹ 10月 ›」。左＝前の月・右＝次の月（無ければ押せない）
  function ymNav() {
    var ms = (st.months || []).map(function (m) { return m.ym; }), i = ms.indexOf(st.ym);
    var prev = i > 0 ? ms[i - 1] : '', next = i >= 0 && i < ms.length - 1 ? ms[i + 1] : '';
    var thisYear = String(new Date().getFullYear());
    return '<div class="s-ymnav"><button type="button" class="s-ymgo" data-ymgo="' + prev + '"' + (prev ? '' : ' disabled') + ' aria-label="前の月">‹</button>' +
      '<b>' + (st.ym.slice(0, 4) === thisYear ? '' : '<small>' + st.ym.slice(0, 4) + '年</small>') + u.monthLabel(st.ym) + '</b>' +
      '<button type="button" class="s-ymgo" data-ymgo="' + next + '"' + (next ? '' : ' disabled') + ' aria-label="次の月">›</button></div>';
  }
  function head(d) {
    var months = (st.months || []).slice().reverse();
    // 🆕11/25 「◯日までのnote」は人ごと（全員の画面で人によって違うときは「11/15〜11/24」）。月末までそろった月は今までどおり送ったときの日付
    var upto = d && !d.nosales ? (asofLabel(st.ym, st.who) || (d.asof ? u.mdShort(d.asof) : '')) : '';
    return '<div class="title-row"><h1 class="screen-title">実績</h1>' + (window.PRESENCE ? PRESENCE.seg() : '') + '<span class="title-aside">' + (st.loading ? '読み込み中…' : upto ? upto + 'までのnote' : d && d.nosales && d.hitsAsof ? u.mdShort(d.hitsAsof) + 'までの予想' : '') +
      ' <button type="button" class="link-btn" id="s-reload"' + (st.refreshing ? ' disabled' : '') + '>' + (st.refreshing ? '更新中…' : '最新にする') + '</button></span></div>' +
      // 🔄10/19 Naoto「←10月→みたいなのが見やすい」＝月は矢印で前後に。行ごと画面の上に貼り付く（下の枠を見ながら月を変えられる）
      //   どの枠も同じ月で動く（枠ごとに別の月にはしない＝同じ画面に違う月が混ざると読み違えるため）
      '<div class="s-pick s-pick-nav">' + ymNav() +      (st.mine ? '' : '<select id="s-who" class="date-input" aria-label="人"><option value="">全員</option>' + members().map(function (m) {
        return '<option value="' + u.esc(m.name) + '"' + (m.name === st.who ? ' selected' : '') + '>' + u.esc(m.name) + '</option>';
      }).join('') + '</select>') + '</div>';
  }

  // 🆕10/1 月ごとの数字（全員×直近6か月）＝PDFの「チーム全体（配信者別×月）」の表。［売上｜手取り｜出勤］で切り替え・金額は万円
  //   途中の月（noteのデータが月の途中まで）は列の見出しに「〜18日」
  function monthTable() {
    if (!st.all) return '';
    var K = st.mtKind || 'total';
    var yms = Object.keys(st.all).sort().slice(-6);
    var val = function (s) { return K === 'nd' ? s.nd : s[K]; };
    var fmt = function (v) { return K === 'nd' ? (v ? v + '' : '－') : (v ? u.man(v) : '－'); };
    var rows = members().map(function (m) {
      return { m: m, v: yms.map(function (ym) { var s = stats(st.all[ym], m.name, st.shift[ym] || null, ym); return s.arts || s.nd ? val(s) : 0; }) };
    }).filter(function (x) { return x.v.some(Boolean); });
    var team = yms.map(function (ym, i) {
      if (K !== 'nd') return rows.reduce(function (a, x) { return a + x.v[i]; }, 0);
      // 出勤のチーム計＝誰かが出た日（PDFと同じ）
      var days = {};
      rows.forEach(function (x) { var s = stats(st.all[ym], x.m.name, st.shift[ym] || null, ym); Object.keys(s.days).forEach(function (d) { days[d] = 1; }); });
      return Object.keys(days).length;
    });
    var head = function (ym) { var p = partialDay(ym); return '<span>' + u.monthLabel(ym) + (p ? '<small>〜' + p + '日</small>' : '') + '</span>'; };
    var cols = 'grid-template-columns:64px repeat(' + yms.length + ',1fr)';
    return '<div class="card s-mt"><div class="ch-title">月ごとの数字<small>' + (K === 'nd' ? '日' : '万円') + '</small>' +
      '<span class="seg seg-sm s-mt-seg" role="group" aria-label="中身">' + [['total', '売上'], ['net', '手取り'], ['nd', '出勤']].map(function (k) {
        return '<button type="button" data-mt="' + k[0] + '" aria-pressed="' + (K === k[0]) + '">' + k[1] + '</button>';
      }).join('') + '</span></div>' +
      '<div class="s-mt-row s-mt-head" style="' + cols + '"><span></span>' + yms.map(head).join('') + '</div>' +
      rows.map(function (x) {
        return '<div class="s-mt-row" style="' + cols + '"><span class="wa-who" style="--mc:' + colorOf(x.m.name) + '">' + u.esc(x.m.name) + '</span>' +
          x.v.map(function (v) { return '<span class="num">' + fmt(v) + '</span>'; }).join('') + '</div>';
      }).join('') +
      '<div class="s-mt-row is-sum" style="' + cols + '"><span>チーム計</span>' + team.map(function (v) { return '<span class="num">' + fmt(v) + '</span>'; }).join('') + '</div>' +
      (K === 'nd' ? '<p class="fresh s-note">出勤＝シフト（シートがある月）か、その枠の記事が売れた日。チーム計＝誰かが出た日</p>' : '') + '</div>';
  }

  // 全員＝人ごとに1行（押すとその人）
  function allView(d, shift) {
    var list = members().map(function (m) { return { m: m, s: stats(d.rows, m.name, shift, st.ym), pc: st.all ? paceOf(m.name, st.ym, d.rows, shift) : null }; }).filter(function (x) { return x.s.arts || x.s.nd; });
    var sum = list.reduce(function (a, x) { a.total += x.s.total; a.net += x.s.net; return a; }, { total: 0, net: 0 });
    var tp = st.all ? teamPace(st.ym, d.rows, shift) : null;
    var hasPrev = !!(st.all && prevYm(st.ym));
    // 🆕10/1 Yへの半月報告（PDF）をアプリで置き換える準備＝PDFの「チーム全体」と同じ中身：前月比（途中の月は先月同期比）・出勤の昼夜の内訳・チーム計の前月比
    var dl = function (c, p) { return hasPrev && p ? '<small class="s-dl">' + (delta(c, p, 'pct') || '—') + '</small>' : ''; };
    return '<div class="card s-all"><div class="s-all-head"><span></span><span>売上</span><span>手取り</span><span>出勤</span><span>1出勤</span></div>' +
      list.map(function (x) {
        return '<button type="button" class="s-all-row" data-swho="' + u.esc(x.m.name) + '">' +
          '<span class="wa-who" style="--mc:' + colorOf(x.m.name) + '">' + u.esc(x.m.name) + '</span>' +
          '<span class="num">' + u.yen(x.s.total) + dl(x.pc && x.pc.cur.total, x.pc && x.pc.expTotal) + '</span><span class="num">' + u.yen(x.s.net) + dl(x.pc && x.pc.cur.net, x.pc && x.pc.expNet) + '</span>' +
          '<span class="num">' + x.s.nd + '日<small class="s-dl">' + (x.s.nD || x.s.nN ? '昼' + x.s.nD + '/夜' + x.s.nN : '') + '</small></span>' +
          '<span class="num">' + (x.s.nd ? u.yen(x.s.total / x.s.nd) : '—') + (x.pc && x.pc.cur.nd ? dl(x.pc.cur.total / x.pc.cur.nd, x.pc.prev.total / x.pc.prev.nd) : '') + '</span></button>';
      }).join('') +
      '<div class="s-all-row is-sum"><span>合計</span><span class="num">' + u.yen(sum.total) + dl(tp && tp.total, tp && tp.expTotal) + '</span><span class="num">' + u.yen(sum.net) + dl(tp && tp.net, tp && tp.expNet) + '</span><span></span><span></span></div>' +
      (hasPrev ? '<p class="fresh s-note">小さい数字＝' + deltaLabel(st.ym) + '。出勤の昼/夜は両方出た日をそれぞれに数える</p>' : '') + '</div>' +
      monthTable() +
      // 的中率・回収率・購入者（9/30）。全員の表は管理者の画面だけ
      (st.all ? '<div class="card s-all"><div class="s-all-head"><span></span><span>的中率</span><span>回収率</span><span>購入者</span><span>リピート</span></div>' +
        list.map(function (x) {
          var h = hitStats(st.ym, x.m.name), b = buyerOf(x.m.name, st.ym), bp = prevYm(st.ym) ? buyerOf(x.m.name, prevYm(st.ym)) : null;
          return '<button type="button" class="s-all-row" data-swho="' + u.esc(x.m.name) + '">' +
            '<span class="wa-who" style="--mc:' + colorOf(x.m.name) + '">' + u.esc(x.m.name) + '</span>' +
            '<span class="num">' + (h ? pct1(h.rate) : '—') + '</span><span class="num">' + (h ? pct1(h.back) : '—') + '</span>' +
            '<span class="num">' + (b ? u.yen(b[2]) + '人' : '—') + '</span><span class="num">' + (b && bp ? Math.round(b[4] / bp[2] * 100) + '%' : '—') + '</span></button>';
        }).join('') + '<p class="fresh s-note">的中率・回収率＝配信コンソールの予想（8/14〜）。リピート＝先月買った人のうち今月も買った割合' +
        (partialDay(st.ym) ? '（今月は' + asofLabel(st.ym) + 'までなので低めに出ます）' : '') +
        '。ゲスト購入（noteにログインせずに買ったもの）は誰が買ったか分からないため、購入者数に含めていません</p></div>' : '') +
      // 全員の比較＝人ごとに1段ずつの小さなグラフ（同じ目盛り）。メンバーカラー6色は1枚に重ねると見分けにくい（赤⇔橙・黄⇔緑）ので段に分ける
      '<div class="card ch-card"><div class="ch-title">全員の比較<small>月ごとの売上（手数料の前）</small></div><div id="ch-all">' + (st.all ? '' : '<p class="sub">読み込み中…</p>') + '</div></div>';
  }

  // ── グラフ（chart.js）。昼＝黄・夜＝藍（色の見分けは検査済み）・手数料＝灰 ──
  var DAY_C = '#c9a227', NIGHT_C = '#4f5aa8', FEE_C = '#cfcac0', G_C = '#23252a';
  var DAY_L = '#ead9a0', NIGHT_L = '#aab1dd';   // 🆕11/25 速報の日（メールから・確定前）＝同じ色みの薄い方
  // 全部の月（グラフ用）を1回だけ読む。出勤日数のため、シートがある月のシフトも読む（まだ無い月だけ・同時に）
  //   force＝あっても読み直す（裏の最新取り・「最新にする」）。読んでいる途中なら同じ約束を返す＝二重に送らない
  function loadAll(force) {
    if (st.allP) return st.allP;
    if (st.all && !force) return Promise.resolve();
    st.allErr = false;
    st.allP = API.sales('all').then(function (d) {
      take(d);
      st.all = d.all; st.hits = d.hits || {}; st.buyers = d.buyers || [];
      st.snapAt = Date.now();
      fillData();   // 月を変えたときのために、各月の d をここから組み立てる（通信しない）
      saveSnap();
      var hv = shiftMonths();
      return Promise.all(Object.keys(d.all).filter(function (ym) { return hv.indexOf(ym) >= 0; }).map(function (ym) { return needShift(ym); }))
        .then(saveSnap);
    }).catch(function () { st.allErr = true; }).then(function () { st.allP = null; redraw(); });
    return st.allP;
  }
  function trend(who) {
    return Object.keys(st.all).sort().map(function (ym) { return { ym: ym, s: stats(st.all[ym], who, st.shift[ym] || null, ym) }; });
  }
  function monthTip(ym, who) { var a = asofInfo(ym, who); return u.monthLabel(ym) + (a ? '（' + u.mdShort(a.asof) + 'まで）' : ''); }

  function drawCharts(el, d) {
    var box = function (id) { return el.querySelector('#' + id); };
    if (st.who) {
      var who = st.who, mine = d.rows.filter(function (r) { return r[C.who] === who; });
      var n = u.daysIn(st.ym), cols = [], anyMail = false;
      for (var day = 1; day <= n; day++) {
        var rs = mine.filter(function (r) { return r[C.day] === day; });
        var dv = 0, nv = 0, g = false, ml = false;
        rs.forEach(function (r) { var v = r[C.gross] + r[C.tip]; if (r[C.slot] === '昼') dv += v; else nv += v; if (r[C.g]) g = true; if (r[C.mail]) ml = true; });
        var date = dateOf(st.ym, day);
        if (ml) anyMail = true;
        // 🆕11/25 メールから作った日（速報）は薄い色
        cols.push({ tick: [1, 5, 10, 15, 20, 25, 30].indexOf(day) >= 0 ? String(day) : '', mark: g ? G_C : null,
          segs: [{ v: dv, color: ml ? DAY_L : DAY_C }, { v: nv, color: ml ? NIGHT_L : NIGHT_C }],
          tip: '<b>' + u.md(date) + (ml ? '（速報）' : '') + '</b>' + (dv + nv ? (dv ? '<br>昼 ' + yen(dv) : '') + (nv ? '<br>夜 ' + yen(nv) : '') + (g ? '<br>グレードあり' : '') : '<br>売上なし') });
      }
      CHART.columns(box('ch-day'), cols, { title: '日ごとの売上', legend: [{ name: '昼', color: DAY_C }, { name: '夜', color: NIGHT_C }, { name: 'グレードの記事がある日', color: G_C, dot: true }]
        .concat(anyMail ? [{ name: '薄い色＝速報', color: NIGHT_L }] : []) });
      if (!st.all) { if (st.allErr) box('ch-mon').innerHTML = '<p class="sub">読み込めませんでした</p>'; else loadAll(); return; }
      var tr = trend(who), mc = colorOf(who);
      CHART.columns(box('ch-mon'), tr.map(function (x) {
        return { tick: u.monthLabel(x.ym), segs: [{ v: x.s.net, color: mc }, { v: x.s.fee, color: FEE_C }],
          tip: '<b>' + monthTip(x.ym, who) + '</b><br>売上 ' + yen(x.s.total) + '<br>手取り ' + yen(x.s.net) + '<br>出勤 ' + x.s.nd + '日' };
      }), { title: '月ごとの売上', legend: [{ name: '手取り', color: mc }, { name: '手数料（積むと売上）', color: FEE_C }] });
      CHART.lines(box('ch-per'), tr.map(function (x) { return u.monthLabel(x.ym); }), [
        { name: '昼', color: DAY_C, values: tr.map(function (x) { return x.s.nD ? Math.round(x.s.by['昼'] / x.s.nD) : null; }) },
        { name: '夜', color: NIGHT_C, values: tr.map(function (x) { return x.s.nN ? Math.round(x.s.by['夜'] / x.s.nN) : null; }) }
      ], { title: '1出勤あたり', tips: tr.map(function (x) {
        return '<b>' + monthTip(x.ym, who) + '</b><br>昼 ' + per(x.s.by['昼'], x.s.nD) + '（' + x.s.nD + '日）<br>夜 ' + per(x.s.by['夜'], x.s.nN) + '（' + x.s.nN + '日）';
      }) });
      return;
    }
    // 全員の比較
    var all = box('ch-all');
    if (!st.all) { if (st.allErr) all.innerHTML = '<p class="sub">読み込めませんでした</p>'; else loadAll(); return; }
    var rowsBy = members().map(function (m) { return { m: m, tr: trend(m.name) }; }).filter(function (x) { return x.tr.some(function (t) { return t.s.total; }); });
    var max = Math.max.apply(null, rowsBy.map(function (x) { return Math.max.apply(null, x.tr.map(function (t) { return t.s.total; })); }).concat([0]));
    // 🔄10/16 Naoto「目盛りが大きすぎて、売上の小さい人の増減が分かりづらい」
    //   ＝既定は「人ごとの目盛り」（その人の増減が見える）。「全員そろえる」に切り替えると人どうしの大きさを比べられる（この端末が覚える）
    var own = scaleMode() === 'own';
    all.innerHTML = '<div class="sm-scale" role="group" aria-label="目盛り">' +
        '<button type="button" class="sm-sc' + (own ? ' is-on' : '') + '" data-scale="own">目盛り：人ごと</button>' +
        '<button type="button" class="sm-sc' + (own ? '' : ' is-on') + '" data-scale="same">全員そろえる</button></div>' +
      '<p class="fresh">' + (own ? '人ごとに目盛りが違います（その人の増減を見る用）。人どうしの大きさは目盛りの数字か右上の金額で比べてください。' : '全員同じ目盛りです（人どうしの大きさを比べる用）。') + '</p>' +
      rowsBy.map(function (x, i) {
      var last = x.tr[x.tr.length - 1];
      return '<div class="sm-row"><div class="sm-head"><span class="wa-who" style="--mc:' + colorOf(x.m.name) + '">' + u.esc(x.m.name) + '</span>' +
        '<small>' + monthTip(last.ym, x.m.name) + ' ' + yen(last.s.total) + '</small></div><div id="sm-' + i + '"></div></div>';
    }).join('');
    rowsBy.forEach(function (x, i) {
      CHART.columns(all.querySelector('#sm-' + i), x.tr.map(function (t) {
        return { tick: u.monthLabel(t.ym), segs: [{ v: t.s.total, color: colorOf(x.m.name) }],
          tip: '<b>' + u.esc(x.m.name) + ' ' + monthTip(t.ym, x.m.name) + '</b><br>売上 ' + yen(t.s.total) + '<br>出勤 ' + t.s.nd + '日' };
      }), { h: 86, max: own ? 0 : max, title: x.m.name + 'の月ごとの売上' });
    });
    all.querySelectorAll('[data-scale]').forEach(function (b) {
      b.addEventListener('click', function () {
        try { localStorage.setItem(SCALE_LS, b.dataset.scale); } catch (e) { /* 覚えられなくてもこの回は切り替える */ }
        st.scale = b.dataset.scale;
        var y = window.scrollY; draw(); window.scrollTo(0, y);   // 描き直しても見ていた位置のまま
      });
    });
  }
  var SCALE_LS = 'gakuya:sales:scale';
  function scaleMode() {
    if (st.scale) return st.scale;
    try { return localStorage.getItem(SCALE_LS) || 'own'; } catch (e) { return 'own'; }
  }

  // 予想の成績（配信コンソールの予想・8/14〜）＝個人の画面と、売上がまだ無い月の画面（10/6）で使う
  // 🔄10/1 Yの要望＝note回収率を足して2×2（上＝全部の予想／下＝note記事だけ）
  // 🔄10/3 配信者の要望（共有タブ）＝間にライブ予想（noteでない予想）の段を足して3段（全部／ライブ／note）
  function hitPrevYm(ym) {   // 予想データのある前の月（売上の有無と関係なく比べる・10/6）
    var ks = Object.keys(st.hits || {}).filter(function (k) { return (st.hits[k] || []).length; }).sort(), i = ks.indexOf(ym);
    return i > 0 ? ks[i - 1] : '';
  }
  /* 🔄10/19 予想の成績を1つの表に（Naoto・配信者Aの要望「グレードのnoteとライブの回収率をそれぞれ」）
     ・横＝全体・ライブ・note／縦＝合計 → レースの種類（グレード・チャレンジ・ガールズ・それ以外）→ 時間帯（モーニング〜ミッド）
       1レースはどの区切りでも1つの行にだけ入る（種類＝ガールズ→チャレンジ→グレード→それ以外の順・時間帯の分からないレースは時間帯の段に入れない）
     ・［回収率｜的中率］のタブで切り替え（既定＝回収率・端末が覚える）。マス＝大きい数字が率・下にレース数（母数）
     ・先月との比較は合計の行だけ（先月まるごとと比べる・表記は月の途中＝先月同期比／月末までそろった＝先月比） */
  var HIT_TAB_LS = 'gakuya:sales:hittab';
  function hitTab() {
    if (st.hitTab) return st.hitTab;
    try { return localStorage.getItem(HIT_TAB_LS) || 'back'; } catch (e) { return 'back'; }
  }
  function hitCell(rows, col) {
    var s = { settled: 0, hit: 0, inv: 0, ref: 0 };
    rows.forEach(function (r) {
      if (col === 'live' && r[H.note]) return;
      if (col === 'note' && !r[H.note]) return;
      s.settled += r[H.settled]; s.hit += r[H.hit]; s.inv += r[H.inv]; s.ref += r[H.ref];
    });
    s.rate = s.settled ? s.hit / s.settled * 100 : null;
    s.back = s.inv ? s.ref / s.inv * 100 : null;
    return s;
  }
  /* 🆕10/19 スランプグラフ（配信者Aの要望「回収率のスランプグラフ」）
     ・中身＝その日までの収支（回収−投資）の累計。全体・ライブ・note の3本。吹き出しにその日までの回収率も
     ・期間＝［この月｜通算（8/14〜）］。1日1点（予想データは人×日×区分でまとまっているので1レースごとではない） */
  var SL_C = { all: '#23252a', live: '#0f7f87', note: '#c2410c' };
  function slumpMode() {
    if (st.slump) return st.slump;
    return 'month';   // 🔄10/19 Naoto「デフォルトは日ごと・この月」＝端末に覚えない（開くたびにこの月から・開いている間の切り替えは st に保つ）
  }
  // 🔄10/19 Naoto「累積だとショックを受けそう」→「両方出そう」＝［日ごと｜累計］・開くたびに日ごと・この月から
  function slumpView() {
    if (st.slv) return st.slv;
    return 'day';
  }
  function drawSlump(el) {
    var box = el.querySelector('#ch-slump');
    if (!box || !window.CHART || !CHART.slump) return;
    var who = box.getAttribute('data-who'), mode = slumpMode();
    var yms = mode === 'all' ? Object.keys(st.hits || {}).filter(function (k) { return k <= st.ym; }).sort() : [st.ym];
    var days = {}, order = [];
    yms.forEach(function (ym) {
      ((st.hits || {})[ym] || []).forEach(function (r) {
        if (r[H.who] !== who) return;   // 表（hitCards）と同じ行を数える＝合計の回収率と吹き出しの最後が一致する
        var k = ym + '-' + ('0' + r[H.day]).slice(-2);
        var dd = days[k];
        if (!dd) { dd = days[k] = { all: [0, 0], live: [0, 0], note: [0, 0] }; order.push(k); }
        var c = r[H.note] ? 'note' : 'live';
        dd.all[0] += r[H.inv]; dd.all[1] += r[H.ref]; dd[c][0] += r[H.inv]; dd[c][1] += r[H.ref];
      });
    });
    order.sort();
    if (!order.length) { box.innerHTML = '<p class="sub">確定したレースがまだありません</p>'; return; }
    var cum = { all: [0, 0], live: [0, 0], note: [0, 0] }, vals = { all: [], live: [], note: [] }, tips = [], labels = [], daily = [], dtips = [];
    var every = Math.max(1, Math.ceil(order.length / 6));
    order.forEach(function (k, i) {
      ['all', 'live', 'note'].forEach(function (c) { cum[c][0] += days[k][c][0]; cum[c][1] += days[k][c][1]; vals[c].push(cum[c][1] - cum[c][0]); });
      var dd2 = days[k], md = (+k.slice(5, 7)) + '/' + (+k.slice(8));
      daily.push(dd2.all[1] - dd2.all[0]);
      dtips.push('<b>' + md + '</b>' + [['all', '全体'], ['live', 'ライブ'], ['note', 'note']].map(function (c) {
        var inv = dd2[c[0]][0], ref = dd2[c[0]][1], bal = ref - inv;
        return '<br>' + c[1] + ' ' + (inv ? (bal >= 0 ? '+' : '−') + u.yen(Math.abs(bal)) + '円（' + (ref / inv * 100).toFixed(1) + '%）' : '—');
      }).join(''));
      labels.push(i % every === 0 || (i === order.length - 1 && i % every >= every / 2) ? (+k.slice(5, 7)) + '/' + (+k.slice(8)) : '');
      tips.push('<b>' + (+k.slice(5, 7)) + '/' + (+k.slice(8)) + 'まで</b>' + [['all', '全体'], ['live', 'ライブ'], ['note', 'note']].map(function (c) {
        var inv = cum[c[0]][0], ref = cum[c[0]][1], bal = ref - inv;
        return '<br>' + c[1] + ' ' + (inv ? (bal >= 0 ? '+' : '−') + u.yen(Math.abs(bal)) + '円（' + (ref / inv * 100).toFixed(1) + '%）' : '—');
      }).join(''));
    });
    if (slumpView() === 'day') { CHART.posneg(box, labels, daily, { title: '日ごとの収支', tips: dtips }); return; }
    CHART.slump(box, labels, [
      { name: '全体', color: SL_C.all, values: vals.all },
      { name: 'ライブ', color: SL_C.live, values: vals.live },
      { name: 'note', color: SL_C.note, values: vals.note }
    ], { title: '収支の推移', tips: tips });
  }
  function hitCards(who) {
    var hs = st.all ? hitStats(st.ym, who) : null;
    var title = '<div class="s-k3-title">予想の成績<small>配信コンソールの予想' + hitRangeLabel(st.ym) + '</small></div>';
    if (!hs) return '<div class="card s-hm" style="--mc:' + colorOf(who) + '">' + title + '<p class="sub">' + (st.all ? 'この月の予想データはありません（8/14から）' : '読み込み中…') + '</p></div>';
    var tab = hitTab(), isBack = tab === 'back';
    var rows = ((st.hits || {})[st.ym] || []).filter(function (r) { return r[H.who] === who; });
    var hPart = hs.last < u.daysIn(st.ym);
    var hp = hitPrevYm(st.ym) ? hitStats(hitPrevYm(st.ym), who) : null;
    var COLS = [['all', '全体'], ['live', 'ライブ'], ['note', 'note']];
    var PREV = { all: ['rate', 'back'], live: ['lRate', 'lBack'], note: ['nRate', 'nBack'] };
    var line = function (label, rs, cls, withDelta) {
      return '<div class="s-hm-row' + (cls ? ' ' + cls : '') + '"><span class="s-hm-k">' + label + '</span>' + COLS.map(function (c) {
        var s = hitCell(rs, c[0]);
        if (!s.settled) return '<span class="s-hm-v is-none">—</span>';
        var v = isBack ? s.back : s.rate;
        var sub = isBack ? s.settled + 'R' : s.hit + '/' + s.settled;
        var dl = '';
        if (withDelta && hp) { var pv = hp[PREV[c[0]][isBack ? 1 : 0]]; var dd = delta(v, pv, 'pt'); if (dd) dl = '<small class="s-dl">' + dd + '</small>'; }
        return '<span class="s-hm-v"><b class="num">' + pct1(v) + '</b><small>' + sub + '</small>' + dl + '</span>';
      }).join('') + '</div>';
    };
    var group = function (keyOf, order) {
      var by = {};
      rows.forEach(function (r) { var k = keyOf(r); if (k) (by[k] = by[k] || []).push(r); });
      return order.map(function (k) { return line(k, by[k] || [], by[k] ? '' : 'is-empty'); }).join('');
    };
    var hasG = rows.length && rows[0].length > H.g, hasKind = rows.length && rows[0].length > H.kind;
    var kindRows = hasG ? group(function (r) { return hasKind && r[H.kind] ? r[H.kind] : r[H.g] === 'G' ? 'グレード' : 'それ以外'; }, ['グレード', 'チャレンジ', 'ガールズ', 'それ以外']) : '';
    var miss = rows.reduce(function (a, r) { return a + (WAKU_NAME[r[H.waku]] ? 0 : r[H.settled]); }, 0);
    var wakuRows = group(function (r) { return WAKU_NAME[r[H.waku]] || null; }, ['モーニング', 'デイ', 'ナイター', 'ミッド']);
    return '<div class="card s-hm" style="--mc:' + colorOf(who) + '">' + title +
      '<div class="sm-scale s-hm-tab" role="group" aria-label="中身">' +
        '<button type="button" class="sm-sc' + (isBack ? ' is-on' : '') + '" data-hittab="back">回収率</button>' +
        '<button type="button" class="sm-sc' + (isBack ? '' : ' is-on') + '" data-hittab="rate">的中率</button></div>' +
      '<div class="s-hm-row s-hm-head"><span></span>' + COLS.map(function (c) { return '<span>' + c[1] + '</span>'; }).join('') + '</div>' +
      line('合計', rows, 'is-sum', true) +
      (kindRows ? '<div class="s-hm-cap">レースの種類</div>' + kindRows : '') +
      '<div class="s-hm-cap">時間帯</div>' + wakuRows +
      '<p class="fresh s-note">' + (isBack ? '下の小さい数字＝確定したレース数' : '下の小さい数字＝的中/確定したレース') +
        (hp ? '。合計の行の▲▼＝' + (hPart ? '先月同期比' : '先月比') : '') +
        '。グレード＝G3以上の開催（その中のガールズはガールズ）' + (miss > 0 ? '。時間帯の分からない' + miss + 'レースは時間帯の段に入れていない' : '') + '</p></div>' +
      // 🆕10/19 スランプグラフ（配信者Aの要望）＝描くのは drawSlump（画面に置いてから）
      '<div class="card ch-card" style="--mc:' + colorOf(who) + '"><div class="ch-title">収支の推移（スランプグラフ）<small>回収−投資・押すと内訳</small></div>' +
        '<div class="s-sl-tabs"><div class="sm-scale s-hm-tab" role="group" aria-label="見せ方"><button type="button" class="sm-sc' + (slumpView() === 'day' ? ' is-on' : '') + '" data-slv="day">日ごと</button>' +
        '<button type="button" class="sm-sc' + (slumpView() === 'cum' ? ' is-on' : '') + '" data-slv="cum">累計</button></div>' +
        '<div class="sm-scale s-hm-tab" role="group" aria-label="期間"><button type="button" class="sm-sc' + (slumpMode() === 'month' ? ' is-on' : '') + '" data-slump="month">この月</button>' +
        '<button type="button" class="sm-sc' + (slumpMode() === 'all' ? ' is-on' : '') + '" data-slump="all">通算（8/14〜）</button></div></div>' +
        '<div id="ch-slump" data-who="' + u.esc(who) + '"></div></div>';
  }
  // 🆕10/6 noteの売上がまだ無い月（Naoto「売上がまだ無い月も出す」）＝予想の成績だけ先に出す
  //   noteの販売履歴は月2回（16日ごろ＝1〜15日分／翌月3日ごろ＝月末まで）取り込む
  function nosalesView(d) {
    var today = u.ymd(new Date());
    var next = today.slice(0, 7) === st.ym && +today.slice(8) < 16 ? '16日ごろ（1〜15日分）' : '翌月3日ごろ';
    var note = '<div class="card"><span class="pill dim" style="justify-self:start">note売上は取り込み前</span>' +
      '<p>この月のnote売上はまだ入っていません。次の取り込みは' + next + 'です。先に予想の成績だけ出しています。</p></div>';
    if (st.who) return note + hitCards(st.who);
    var list = members().map(function (m) { return { m: m, h: st.all ? hitStats(st.ym, m.name) : null }; }).filter(function (x) { return x.h; });
    return note + '<div class="card s-all"><div class="s-all-head"><span></span><span>的中率</span><span>回収率</span><span>ライブ</span><span>note</span></div>' +
      (st.all ? (list.length ? list.map(function (x) {
        return '<button type="button" class="s-all-row" data-swho="' + u.esc(x.m.name) + '">' +
          '<span class="wa-who" style="--mc:' + colorOf(x.m.name) + '">' + u.esc(x.m.name) + '</span>' +
          '<span class="num">' + pct1(x.h.rate) + '<small class="s-dl">' + x.h.hit + '/' + x.h.settled + '</small></span><span class="num">' + pct1(x.h.back) + '</span>' +
          '<span class="num">' + pct1(x.h.lBack) + '</span><span class="num">' + pct1(x.h.nBack) + '</span></button>';
      }).join('') : '<p class="sub">この月の予想データはまだありません</p>') : '<p class="sub">読み込み中…</p>') +
      '<p class="fresh s-note">配信コンソールの予想' + hitRangeLabel(st.ym) + '。ライブ・note＝それぞれの回収率。押すとその人の区分別の成績</p></div>';
  }

  // 個人＝数字のまとめ＋昼・夜・グレード＋記事ごと（1日が上・その日の中はモ→デ→ナ→ミ）
  function oneView(d, shift, who) {
    var s = stats(d.rows, who, shift, st.ym);
    var mine = d.rows.filter(function (r) { return r[C.who] === who; });
    var byDay = {};
    mine.forEach(function (r) { (byDay[r[C.day]] = byDay[r[C.day]] || []).push(r); });
    // 1日が上（9/30 Naoto）＝上の「日ごとの売上」グラフ（左が1日）と向きをそろえる
    var days = Object.keys(byDay).map(Number).sort(function (a, b) { return a - b; });
    var line = function (label, cls, v, n) {
      return '<div class="s-br"><span class="lg ' + cls + '">' + label + '</span><span class="num">' + yen(v) + '</span><span class="num">' + n + '日</span><span class="num">' + per(v, n) + '</span></div>';
    };
    // 🔄10/16 売上まわりは先月ペース比（paceOf）。購入者は人数なので先月比のまま（月が丸ごとそろったときだけ）
    var pc = st.all ? paceOf(who, st.ym, d.rows, shift) : null, pv = pc && pc.prev, cu = pc && pc.cur;
    var dl = function (html) { return html ? '<small class="s-dl">' + deltaLabel(st.ym, who) + ' ' + html + '</small>' : ''; };
    var dlb = function (html) { return html ? '<small class="s-dl">先月比 ' + html + '</small>' : ''; };
    var b = st.all ? buyerOf(who, st.ym) : null, bp = b && prevYm(st.ym) ? buyerOf(who, prevYm(st.ym)) : null;
    var firstMonth = Object.keys(st.all || {}).sort()[0] === st.ym;
    // 購入者の前月比（9/30 Naoto「新規・リピート・ヘビーも前月比」）。月単位でしか数えていないので、途中までの月は比べない。
    //   データの始まりの月（2月）と比べる月も出さない（2月は全員が新規＝比べる意味がない）
    var bOk = b && bp && !partialDay(st.ym, who) && prevYm(st.ym) !== Object.keys(st.all || {}).sort()[0];
    var bpp = bOk && prevYm(prevYm(st.ym)) ? buyerOf(who, prevYm(prevYm(st.ym))) : null;
    var rep = b && bp ? b[4] / bp[2] * 100 : null, repPrev = bp && bpp ? bp[4] / bpp[2] * 100 : null;
    return '<div class="card s-kpi" style="--mc:' + colorOf(who) + '">' +
      '<div class="s-k"><small>売上（手数料の前）</small><b class="num">' + yen(s.total) + '</b>' + (s.tip ? '<small>うちチップ ' + yen(s.tip) + '</small>' : '') + dl(pc && delta(cu.total, pc.expTotal, 'pct')) + '</div>' +
      // 🆕11/25 メールには決済方法が無い＝速報の分の手数料は、直近の確定月の割合からの推定
      '<div class="s-k"><small>手取り（手数料の後）' + (s.mail ? '<i class="sk">推定</i>' : '') + '</small><b class="num">' + yen(s.net) + '</b><small>手数料 ' + yen(s.fee) + (s.mail ? '（速報の分は推定）' : '') + '</small>' + dl(pc && delta(cu.net, pc.expNet, 'pct')) + '</div>' +
      '<div class="s-k"><small>出勤日数</small><b class="num">' + s.nd + '日</b><small>昼' + s.nD + '・夜' + s.nN + '・G' + s.nG + '</small>' + dl(pc && delta(cu.nd, Math.round(pc.expNd), 'day')) + '</div>' +
      '<div class="s-k"><small>1出勤あたり</small><b class="num">' + per(s.total, s.nd) + '</b>' + dl(pc && cu.nd && delta(cu.total / cu.nd, pv.total / pv.nd, 'pct')) + '</div>' +
      // 🔄10/1 Yの要望「1記事あたりの売上」＝売上（チップ込み）÷売れた記事の本数（0件の記事は明細に無い＝確認した範囲では出した記事とほぼ同じ）
      '<div class="s-k"><small>記事</small><b class="num">' + u.yen(s.arts) + '本</b><small>' + u.yen(s.n) + '件売れた</small>' + dl(pc && delta(cu.arts, pc.expArts, 'pct')) + '</div>' +
      '<div class="s-k"><small>1記事あたり</small><b class="num">' + per(s.total, s.arts) + '</b><small>' + (s.arts ? (s.n / s.arts).toFixed(1) + '件/本' : '') + '</small>' + dl(pc && cu.arts && pv.arts && delta(cu.total / cu.arts, pv.total / pv.arts, 'pct')) + '</div>' + '</div>' +
      hitCards(who) +
      // 購入者数（配信者には本人分だけ）
      (st.all ? '<div class="card s-kpi s-kpi3 s-kpi2x2" style="--mc:' + colorOf(who) + '"><div class="s-k3-title">買ってくれた人<small>' + buyRange(st.ym, who) + '</small></div>' +
        // 🔄10/16 Naoto：見出しの横を期間（例 10/1〜10/16）に＝購入者の下の「◯/◯まで」はやめた
        (b ? '<div class="s-k"><small>購入者</small><b class="num">' + u.yen(b[2]) + '人</b><small>この月に買った人</small>' + (partialDay(st.ym, who) ? '' : dlb(bp && delta(b[2], bp[2], 'pct'))) + '</div>' +
          '<div class="s-k"><small>新規</small><b class="num">' + (firstMonth ? '—' : u.yen(b[3]) + '人') + '</b><small>' + (firstMonth ? 'データの始まりの月' : 'はじめて買った人') + '</small>' + dlb(bOk && delta(b[3], bp[3], 'pct')) + '</div>' +
          '<div class="s-k"><small>リピート客</small><b class="num">' + (firstMonth ? '—' : u.yen(b[4]) + '人') + '</b><small>' + (bp && !firstMonth ? '先月の' + u.yen(bp[2]) + '人のうち' + Math.round(rep) + '%' : '前の月も買った人') + '</small>' +
            (bOk && repPrev != null ? '<small class="s-dl">率の先月比 ' + delta(rep, repPrev, 'pt') + '</small>' : '') + '</div>' +
          // 🔄9/30 Naoto「ヘビーは太客の方がいい」
          '<div class="s-k"><small>太客</small><b class="num">' + u.yen(b[5]) + '人</b><small>この月に10本以上</small>' + dlb(bOk && delta(b[5], bp[5], 'pct')) + '</div>' +
          // 🆕10/16 Naoto「ゲスト購入件数はリピート客の下に」（2×2の次の段の左＝リピート客の真下）
          (b[6] != null ? '<div class="s-k"><small>ゲスト購入</small><b class="num">' + u.yen(b[6]) + '件</b><small>ログインせずに買った分</small>' + dlb(bOk && bp[6] != null && delta(b[6], bp[6], 'pct')) + '</div>' : '') +
          '<p class="fresh s-k3-note">ゲスト購入（noteにログインせずに買ったもの）は誰が買ったか分からないため、購入者・新規・リピート客・太客の人数には含めていません。</p>'
          : '<p class="sub">この月の購入者データはありません</p>') + '</div>' : '') +
      '<div class="card s-brk"><div class="s-br s-br-head"><span></span><span>売上</span><span>出勤</span><span>1出勤あたり</span></div>' +
      line('昼', 'lg-day', s.by['昼'], s.nD) + line('夜', 'lg-night', s.by['夜'], s.nN) + line('G', 'gb gb-day', s.by.G, s.nG) + '</div>' +
      '<div class="card ch-card"><div class="ch-title">日ごとの売上<small>' + u.monthLabel(st.ym) + '・押すと金額</small></div><div id="ch-day"></div></div>' +
      '<div class="card ch-card"><div class="ch-title">月ごとの売上</div><div id="ch-mon">' + (st.all ? '' : '<p class="sub">読み込み中…</p>') + '</div></div>' +
      '<div class="card ch-card"><div class="ch-title">1出勤あたりの売上<small>昼・夜</small></div><div id="ch-per">' + (st.all ? '' : '<p class="sub">読み込み中…</p>') + '</div></div>' +
      '<div class="card s-arts">' + (days.length ? days.map(function (day) {
        var date = dateOf(st.ym, day);
        // 並び＝発走が早い順（9/30 Naoto）＝モーニング→デイ→ナイター→ミッド。同じ区分の中は場の名前順（シフトの詳細と同じ）
        var rs = byDay[day].sort(function (a, b) { return (wakuRank(a) - wakuRank(b)) || (a[C.place] < b[C.place] ? -1 : a[C.place] > b[C.place] ? 1 : 0) || b[C.gross] - a[C.gross]; });
        var dayTot = rs.reduce(function (a, r) { return a + r[C.gross] + r[C.tip]; }, 0);
        return '<div class="s-day"><div class="s-day-head"><b class="' + dayClass(date) + '">' + u.md(date) + '</b><span class="num">' + yen(dayTot) + '</span></div>' +
          rs.map(function (r) {
            // 札＝開催区分の色（シフトの詳細の場の札と同じ・9/30 Naoto「バッジは色分け」）。区分が分からない記事だけ昼・夜の札
            // 🆕11/25 メールから作った行＝「速報」の札。メールのチップは記事が分からない＝「チップ」の1行
            var sk = r[C.mail] ? ' <i class="sk">速報</i>' : '', tipOnly = r[C.title] === TIP_ONLY;
            return '<div class="s-art">' + (KC[r[C.waku]] ? '<span class="kb ' + KC[r[C.waku]] + '" title="' + WAKU[r[C.waku]] + '">' + r[C.waku] + '</span>'
              : '<span class="lg ' + (r[C.slot] === '昼' ? 'lg-day' : 'lg-night') + '">' + r[C.slot] + '</span>') +
              '<span class="s-art-t"><b>' + (tipOnly ? 'チップ' : u.esc(r[C.place] || '—') + (r[C.g] ? ' <i class="gb ' + (r[C.slot] === '夜' ? 'gb-night' : 'gb-day') + '">G</i>' : '') + ' <small>' + u.esc(String(r[C.races] || '')) + 'R</small>') + sk + '</b>' +
              '<small class="s-art-full">' + (tipOnly ? 'どの記事に付いたかは、月初めの確定で分かります' : u.esc(r[C.title])) + '</small></span>' +
              '<span class="s-art-n num">' + r[C.n] + '件</span><span class="s-art-v num">' + u.yen(r[C.gross] + r[C.tip]) + (r[C.tip] ? '<small>チップ' + u.yen(r[C.tip]) + '</small>' : '') + '</span></div>';
          }).join('') + '</div>';
      }).join('') : '<p class="sub">この月の記事はありません。</p>') + '</div>';
  }

  /* ── 🆕11/25 「今日」のカード（noteの購入通知メールの速報・GASの app=salestoday）──
     ・一番上に置く。「今日 11/25（水） 速報・14:20時点　42件　25,200円」
     ・配信者＝本人の分だけ（転送の設定が済んでメールが届いた人にだけ出る）／管理者＝6人分とチーム計
     ・「今日」＝注文した日が今日の分（明日のレースの前売りも今日に入る）。金額はチップ込み・チップの件数は別に小さく
     ・時刻＝集める仕組みが最後に集め終わった時刻（10分おき）。画面は3分より古ければ取り直す
     ・🔴人名・金額はGASが返す（このファイルに書かない） */
  var TD_LS = 'gakuya:sales:today:' + (CONFIG.KEY || '').slice(0, 6) + ':' + (CONFIG.AS || '');
  var TD_FRESH_MS = 3 * 60000;
  var td = { d: null, at: 0, loading: false };
  try { var t0 = JSON.parse(localStorage.getItem(TD_LS) || 'null'); if (t0 && t0.d) { td.d = t0.d; td.at = t0.at || 0; } } catch (e) { /* 控えが無くても読む */ }
  function loadToday(force) {
    if (td.loading || (!force && td.at && Date.now() - td.at < TD_FRESH_MS)) return;
    td.loading = true;
    API.salesToday().then(function (d) {
      td.d = d; td.at = Date.now();
      try { localStorage.setItem(TD_LS, JSON.stringify({ d: d, at: td.at })); } catch (e) { /* 控えなしでも続ける */ }
    }, function () { /* 取れなくても実績の画面は出す */ }).then(function () {
      td.loading = false;
      var el = document.getElementById('td-card');
      if (el) el.outerHTML = todayCard();
    });
  }
  // 実績タブを開いたままでも10分おきの更新に付いていく（1分ごとに見て、3分より古ければ取り直す）
  setInterval(function () { if (APP.current() === 'stats' && !document.hidden) loadToday(); }, 60000);
  function todayCard() {
    var d = td.d;
    // きのうの控えは出さない（日付が変わったら、新しく取れるまで隠す）
    if (!d || !d.show || d.date !== u.ymd(new Date())) return '<div id="td-card" hidden></div>';
    var at = d.beat ? d.beat.slice(11, 16) + '時点' : '';
    var cap = '<div class="pr-cap">今日 ' + u.md(d.date) + '<small>速報' + (at ? '・' + at : '') + '</small></div>';
    // 🆕12/10 販売先がnote→pageに移った＝この速報はnoteの分だけ（pageの分を数える仕組みができたら外す）
    if (d.date >= '2026-12-10') cap += '<p class="pl-warn">page移行中：12/10からpageでの販売に変わりました。ここに出ているのはnoteの分だけです（pageの分は準備中）。</p>';
    var big = function (n, amt, label) {
      return '<div class="td-big">' + (label ? '<small>' + label + '</small>' : '') + '<b class="num">' + u.yen(n) + '件</b><b class="num">' + yen(amt) + '</b></div>';
    };
    var tipLine = function (p) { return p.tipN ? 'うちチップ ' + p.tipN + '件 ' + yen(p.tipAmt) : ''; };
    var note = '<p class="fresh">noteの購入通知メールを10分おきに数えています。注文した日で数えるので、明日のレースの前売りも今日に入ります。金額はチップ込みです。</p>';
    // 🆕11/25 きのうの分（GASが y を付けた人だけ＝メールがきのうより前から届いている人）
    var yLine = function (n, amt, tipN, tipAmt) {
      return '<div class="td-y"><span>きのう ' + (d.ydate ? u.md(d.ydate) : '') + '</span><b class="num">' + u.yen(n) + '件</b><b class="num">' + yen(amt) + '</b>' +
        (tipN ? '<small>うちチップ ' + tipN + '件 ' + yen(tipAmt) + '</small>' : '') + '</div>';
    };
    if (d.scope === 'mine') {
      var m = d.me;
      return '<div class="card td-card" id="td-card" style="--mc:' + colorOf(m.name) + '">' + cap + big(m.n, m.amt + m.tipAmt) +
        (m.tipN ? '<small class="td-sub">' + tipLine(m) + '</small>' : '') +
        (m.y ? yLine(m.y.n, m.y.amt + m.y.tipAmt, m.y.tipN, m.y.tipAmt) : '') + note + '</div>';
    }
    var on = d.people.filter(function (p) { return p.on; });
    var sum = on.reduce(function (a, p) { a.n += p.n; a.amt += p.amt + p.tipAmt; return a; }, { n: 0, amt: 0 });
    var yOn = d.people.filter(function (p) { return p.y; });
    var ySum = yOn.reduce(function (a, p) { a.n += p.y.n; a.amt += p.y.amt + p.y.tipAmt; return a; }, { n: 0, amt: 0 });
    return '<div class="card td-card" id="td-card">' + cap + big(sum.n, sum.amt, 'チーム計') +
      (yOn.length ? yLine(ySum.n, ySum.amt) : '') +
      '<div class="td-list">' + d.people.map(function (p) {
        return '<div class="td-row' + (p.on ? '' : ' is-off') + '"><span class="wa-who" style="--mc:' + colorOf(p.name) + '">' + u.esc(p.name) + '</span>' +
          (p.on ? '<span class="num">' + u.yen(p.n) + '件</span><span class="num"><b>' + yen(p.amt + p.tipAmt) + '</b>' + (p.tipN ? '<small>' + tipLine(p) + '</small>' : '') +
            (p.y ? '<small>きのう ' + u.yen(p.y.n) + '件 ' + yen(p.y.amt + p.y.tipAmt) + '</small>' : '') + '</span>'
            : '<span class="td-off">転送の設定がまだ</span>') + '</div>';
      }).join('') + '</div>' +
      (d.stale ? '<p class="pl-warn">⚠️ 集める仕組みが止まっているかもしれません（最後に集めたのは ' + u.esc(d.beat.slice(5, 16).replace('-', '/')) + '）</p>' : '') +
      (d.alert && d.alert.text ? '<p class="pl-warn">⚠️ ' + u.esc(d.alert.text) + '</p>' : '') +
      '<p class="fresh">チーム計＝メールが届いている' + on.length + '人の分。' + note.replace(/^<p class="fresh">|<\/p>$/g, '') + '</p></div>';
  }

  // 月の矢印で、まだ読んでいない月に移ったとき＝読み終わって描いたら、押したときの位置へ戻す（10/19）
  function keepScroll() { if (st.keepY != null) { var y = st.keepY; st.keepY = null; window.scrollTo(0, y); } }
  function draw() {
    if (APP.current() !== 'stats') return;
    if (window.PRESENCE && PRESENCE.active()) return;   // 出演を見ている間に売上の読み込みが終わっても上書きしない（10/1）
    var el = document.getElementById('view');
    var d = st.data[st.ym];
    if (st.err === 'notyet') {
      el.innerHTML = '<h1 class="screen-title">実績</h1><div class="card"><span class="pill dim" style="justify-self:start">準備中</span>' +
        '<p>自分のnote売上と的中率・回収率を見られるようになります（本人の分だけ）。</p></div>';
      return;
    }
    if (st.months && !st.months.length) {
      el.innerHTML = '<h1 class="screen-title">実績</h1><div class="card"><p>まだnoteの売上データがありません。</p></div>'; return;
    }
    if (!d) {
      el.innerHTML = head(null) + '<p class="sub">' + (st.err ? 'つながりませんでした。「最新にする」を押してください' : '読み込んでいます…') + '</p>';
      bind(el); return;
    }
    if (d.nosales) {
      el.innerHTML = head(d) + todayCard() + nosalesView(d);
      bind(el); drawSlump(el); keepScroll();
      if (!st.all && !st.allErr) loadAll();
      return;
    }
    var shift = st.shift[st.ym];
    // 注記。配信者には収支表（Yの集計）の話を出さない
    el.innerHTML = head(d) + todayCard() + (st.who ? oneView(d, shift, st.who) : allView(d, shift)) +
      '<p class="fresh">月＝レースの日の月' + (st.mine ? '（月末に前売りで売れた記事は、レースの日の月に入ります）' : '（収支表は決済日の月なので、月末の前売り分だけずれます）') + '。出勤日数＝' +
      (shift ? 'シフト（実際に出た人）' : (st.mine ? 'その枠の記事が売れた日で数えています' : 'この月はシフト表が無いので、その枠の記事が売れた日')) +
      (asofInfo(st.ym, st.who) ? '。この月はnoteのデータが' + asofLabel(st.ym, st.who) + 'までなので、出勤もその日まで数えています' + (!st.who && asofLabel(st.ym).indexOf('〜') > 0 ? '（人によって違います）' : '') : '') +
      '。手数料は決済方法ごとの推定' + (st.mine ? '（実際の入金と少しずれることがあります）' : '（収支表と±0.3%）') + '。' +
      // 🆕11/25 速報の説明（メールから作った行がある月だけ）
      (hasMail(d.rows, st.who) ? '「速報」＝noteの購入通知メールから毎朝入れている分です（グラフは薄い色）。毎月3日ごろの確定で正しい数字に置き換わります（返金・手数料はそのとき確定）。' : '') + '</p>';
    bind(el);
    drawCharts(el, d);
    drawSlump(el);
    keepScroll();
  }

  function bind(el) {
    var ym = el.querySelector('#s-ym'), who = el.querySelector('#s-who'), rl = el.querySelector('#s-reload');
    if (ym) ym.addEventListener('change', function () { goYm(ym.value); });
    el.querySelectorAll('[data-ymgo]').forEach(function (b) { b.addEventListener('click', function () { if (b.dataset.ymgo) goYm(b.dataset.ymgo); }); });
    // 月の行はロゴの行のすぐ下に貼り付ける（ロゴの行の高さは端末で違う＝測って入れる）
    var nav = el.querySelector('.s-pick-nav'), top = document.querySelector('.top');
    if (nav && top) nav.style.top = top.getBoundingClientRect().height + 'px';
    if (who) who.addEventListener('change', function () { st.who = who.value; draw(); window.scrollTo(0, 0); });
    // 最新にする＝控えを全部捨てて読み直す（全部の月＋この月のシフト。ほかの月のシフトはシフトタブの控えがあればそれ）
    if (rl) rl.addEventListener('click', function () { if (st.loading || st.refreshing) return; loadToday(true); st.data = {}; st.shift = {}; st.all = null; st.allErr = false; st.snapAt = 0; load(st.ym, true); });
    el.querySelectorAll('[data-mt]').forEach(function (b) { b.addEventListener('click', function () { st.mtKind = b.dataset.mt; draw(); }); });
    el.querySelectorAll('[data-slv]').forEach(function (b) { b.addEventListener('click', function () {
      st.slv = b.dataset.slv;
      el.querySelectorAll('[data-slv]').forEach(function (x) { x.classList.toggle('is-on', x === b); });
      drawSlump(el);
    }); });
    el.querySelectorAll('[data-slump]').forEach(function (b) { b.addEventListener('click', function () {
      st.slump = b.dataset.slump;
      el.querySelectorAll('[data-slv]').forEach(function (b) { b.addEventListener('click', function () {
      st.slv = b.dataset.slv;
      el.querySelectorAll('[data-slv]').forEach(function (x) { x.classList.toggle('is-on', x === b); });
      drawSlump(el);
    }); });
    el.querySelectorAll('[data-slump]').forEach(function (x) { x.classList.toggle('is-on', x === b); });
      drawSlump(el);
    }); });
    el.querySelectorAll('[data-hittab]').forEach(function (b) { b.addEventListener('click', function () {
      st.hitTab = b.dataset.hittab; try { localStorage.setItem(HIT_TAB_LS, st.hitTab); } catch (e) { /* 覚えられなくてもこの回は切り替える */ }
      var y = window.scrollY; draw(); window.scrollTo(0, y);
    }); });
    el.querySelectorAll('[data-swho]').forEach(function (b) { b.addEventListener('click', function () { st.who = b.dataset.swho; draw(); window.scrollTo(0, 0); }); });
  }

  return {
    // 🔄9/30 全員がこの画面に来る。見せてよいかはGASが決める（だめなら notyet＝準備中の案内）
    can: function (me) { return !!me; },
    // 初回＝控えがあればその場で出して裏で最新（10分以内なら取らない）・無ければ読む。2回目以降＝描くだけ（古ければ裏で最新）
    render: function () {
      loadToday();   // 🆕11/25 「今日」のカード（3分より古ければ取り直す）
      if (!st.ym && !st.loading && !st.err) { if (readSnap()) { draw(); refresh(); } else load(''); }
      else { draw(); if (st.all && !st.loading) refresh(); }
    }
  };
})();
