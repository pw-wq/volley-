const KEY = "volley-data";
let data = JSON.parse(localStorage.getItem(KEY) || '{"matches":[]}');

// 名簿と表示設定の初期化（古いデータには無いので補う）
if (!data.roster) {
  data.roster = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, num: String(i + 1), name: "", libero: false }));
}
if (!data.pref) data.pref = "name";      // "name" = 名前を大きく / "num" = 背番号を大きく

let cur = null;                  // 今開いている試合（配列内のオブジェクトへの参照）
let selPlayer = null;            // 選択中の選手のid
let selPt = null;                // 入力中のボール位置 { x, y }
let keep = false;                // 記録後も選手の選択を残すか
let statSet = 0;                 // 集計の対象セット（0 = 全体）
let mapPlayer = "all";           // コース図で絞り込む選手（idの文字列）
let mapAction = "attack";        // コース図で見るプレー
let redoStack = [];              // 取り消した記録（やり直し用）

const ACTIONS = { attack: "アタック", serve: "サーブ", receive: "レシーブ" };
const RESULTS = { kill: "決定", cont: "継続", c: "C", miss: "ミス" };
// プレーごとのボタンの種類と呼び方（保存するのは kill / cont / c / miss）
const RESULT_KEYS = {
  attack:  ["kill", "cont", "miss"],
  serve:   ["kill", "cont", "miss"],
  receive: ["kill", "cont", "c", "miss"]
};
const LABEL = {
  attack:  { kill: "決定",   cont: "継続",  miss: "ミス" },
  serve:   { kill: "エース", cont: "継続",  miss: "ミス" },
  receive: { kill: "Aパス",  cont: "Bパス", c: "Cパス", miss: "ミス" }
};
const COLOR = { kill: "#2b8a3e", cont: "#1971c2", c: "#e67700", miss: "#c92a2a" };
const POS_ORDER = [4, 3, 2, 5, 6, 1];   // コート図の並び（上段＝前衛、下段＝後衛）
const DEFAULT_FMT = { sets: 3, pts: 25, finalPts: 15 };

const $ = id => document.getElementById(id);

function esc(s) {                // 名前などをHTMLに入れるときのエスケープ
  return String(s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function label(action, r) { return (LABEL[action] || RESULTS)[r]; }

function save() {
  localStorage.setItem(KEY, JSON.stringify(data));
}

/* ===================== 小さなメッセージ ===================== */
let toastTimer = null;
function toast(text, ms) {
  const t = $("toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms || 1400);
}

/* ===================== 記録するプレーの選択 ===================== */
const ALL_PLAYS = ["attack", "serve", "receive"];
const PRESETS = {
  all:    { plays: ALL_PLAYS, course: true },
  attack: { plays: ["attack"], course: true },
  sr:     { plays: ["serve", "receive"], course: true },
  team:   { plays: [], course: false }
};

// 古い試合には mode がないので、「全部記録」として扱う
function getMode(m) {
  return Object.assign({ plays: ALL_PLAYS.slice(), course: true }, m.mode || {});
}
function readModes(p) {          // チェックボックス → データ（p は "s" か "m"）
  return { plays: ALL_PLAYS.filter(a => $(p + "-" + a).checked), course: $(p + "-course").checked };
}
function writeModes(p, mode) {   // データ → チェックボックス
  ALL_PLAYS.forEach(a => { $(p + "-" + a).checked = mode.plays.includes(a); });
  $(p + "-course").checked = mode.course;
}

document.querySelectorAll(".preset").forEach(b => {
  b.onclick = () => {
    writeModes(b.dataset.for, PRESETS[b.dataset.p]);
    if (b.dataset.for === "m") saveMatchCfg();      // 試合設定の中なら、すぐ反映する
  };
});

// 選んだプレーだけの表を作り、画面の形を切り替える
function applyMode() {
  const mode = getMode(cur);
  const box = $("matrix");
  box.innerHTML = "";
  mode.plays.forEach(a => {
    const row = document.createElement("div");
    row.className = "mrow";

    const l = document.createElement("div");
    l.className = "rowlabel";
    l.textContent = ACTIONS[a];
    row.appendChild(l);

    const keys = RESULT_KEYS[a];
    const grp = document.createElement("div");
    grp.className = "mbtns";
    grp.style.gridTemplateColumns = "repeat(" + keys.length + ", 1fr)";   // ボタンの数に合わせる
    keys.forEach(r => {
      const b = document.createElement("button");
      b.textContent = label(a, r);
      b.className = "res-" + r;
      b.onclick = () => record(a, r);
      grp.appendChild(b);
    });
    row.appendChild(grp);
    box.appendChild(row);
  });

  $("tab-rec").classList.toggle("teamonly", mode.plays.length === 0);
  $("tab-rec").classList.toggle("nocourt", !mode.course);
}

/* ===================== 名簿（名前と背番号・リベロ） ===================== */
// idは、最初の12人は 1〜12（昔の記録と同じ）、追加した選手は "p..." の文字列
function rosterEntry(id) {
  return data.roster.find(e => String(e.id) === String(id));
}

function getLiberoList() {
  return data.roster.filter(e => !!e.libero);
}

// 画面に出す名前。設定に応じて、名前か背番号を優先する
function pname(id) {
  const e = rosterEntry(id);
  if (!e) return "#" + id;
  const u = e.num ? "#" + e.num : "";
  return data.pref === "num" ? (u || e.name || "?") : (e.name || u || "?");
}

// 名前と背番号の両方（集計表用）
function pfull(id) {
  const e = rosterEntry(id);
  if (!e) return "#" + id;
  if (e.name) return e.name + (e.num ? "（" + e.num + "）" : "");
  return e.num ? "#" + e.num : "?";
}

function rIdx(id) {              // 名簿の中での並び順
  const i = data.roster.findIndex(e => String(e.id) === String(id));
  return i < 0 ? 999 : i;
}
function sortIds(ids) {
  return ids.slice().sort((a, b) => rIdx(a) - rIdx(b));
}
function parseId(v) {            // <select>の文字列から、元のidに戻す
  const e = rosterEntry(v);
  return e ? e.id : 0;
}

// リベロ選択<select>のHTMLを作る（もし現在の値がL解除済みでも選択肢に残す）
function buildLibSelectHtml(currentVal) {
  const libs = getLiberoList();
  let html = '<option value="0">Lなし</option>';
  let found = !currentVal || String(currentVal) === "0";
  libs.forEach(en => {
    if (String(en.id) === String(currentVal)) found = true;
    html += `<option value="${esc(String(en.id))}">${esc(pname(en.id))}</option>`;
  });
  if (!found && currentVal) {
    html += `<option value="${esc(String(currentVal))}">(L解除) ${esc(pname(currentVal))}</option>`;
  }
  return html;
}

function cleanAssign(assign) {
  const res = {};
  if (!assign) return res;
  Object.keys(assign).forEach(k => {
    const lid = assign[k];
    if (lid && String(lid) !== "0" && rosterEntry(k) && rosterEntry(lid)) {
      res[String(k)] = parseId(String(lid));
    }
  });
  return res;
}

function openRoster() {
  $("pref").value = data.pref;
  renderRoster();
  $("roster-dlg").showModal();
}
$("roster-btn").onclick = openRoster;
$("roster-btn2").onclick = openRoster;

function renderRoster() {
  const box = $("roster-list");
  box.innerHTML = "";
  data.roster.forEach(en => {
    const row = document.createElement("div");
    row.className = "rrow";

    const num = document.createElement("input");
    num.placeholder = "背番号";
    num.inputMode = "numeric";
    num.value = en.num || "";
    num.oninput = () => { en.num = num.value.trim(); save(); };

    const nm = document.createElement("input");
    nm.placeholder = "名前";
    nm.value = en.name || "";
    nm.oninput = () => { en.name = nm.value.trim(); save(); };

    const libLbl = document.createElement("label");
    libLbl.className = "libchk";
    const libChk = document.createElement("input");
    libChk.type = "checkbox";
    libChk.checked = !!en.libero;
    libChk.onchange = () => { en.libero = libChk.checked; save(); };
    libLbl.append(libChk, "L");

    const del = document.createElement("button");
    del.className = "sm";
    del.textContent = "✕";
    del.onclick = () => {
      const used = data.matches.some(m => m.events.some(e => String(e.player) === String(en.id)));
      const msg = used
        ? "この選手の記録が残っています。名簿から消しても記録は残りますが、表示が「#番号」になります。削除しますか？"
        : "この選手を名簿から削除しますか？";
      if (!confirm(msg)) return;
      data.roster = data.roster.filter(x => x !== en);
      if (selPlayer !== null && String(selPlayer) === String(en.id)) selPlayer = null;
      save();
      renderRoster();
    };

    row.append(num, nm, libLbl, del);
    box.appendChild(row);
  });
}

$("roster-add").onclick = () => {
  data.roster.push({ id: "p" + Date.now(), num: "", name: "", libero: false });
  save();
  renderRoster();
  const last = $("roster-list").lastChild;
  if (last) last.querySelector("input").focus();
};

$("pref").onchange = () => {
  data.pref = $("pref").value;
  save();
  if (cur) refresh();
};

$("roster-close").onclick = () => {
  // 背番号の順に並べる（番号がない選手は最後）
  data.roster.sort((a, b) => {
    const x = parseInt(a.num, 10), y = parseInt(b.num, 10);
    if (isNaN(x) && isNaN(y)) return 0;
    if (isNaN(x)) return 1;
    if (isNaN(y)) return -1;
    return x - y;
  });
  save();
  $("roster-dlg").close();
  if (cur) {
    refresh();
    if ($("sub-dlg").open) renderSubDialog();
  }
};

/* ===================== 画面の切り替え ===================== */
function showList() {
  cur = null;
  $("list-view").hidden = false;
  $("match-view").hidden = true;
  renderList();
}

function showTab(t) {
  $("tab-rec").hidden = (t !== "rec");
  $("tab-stat").hidden = (t !== "stat");
  $("tab-toggle").textContent = (t === "rec") ? "集計" : "記録に戻る";
  if (t === "stat") showStats();
}
$("tab-toggle").onclick = () => showTab($("tab-rec").hidden ? "rec" : "stat");

function setTitle() {
  $("title").textContent = "vs " + cur.opponent + "（" + cur.date + "）";
}

function openMatch(id) {
  cur = data.matches.find(m => m.id === id);
  if (!cur.set) cur.set = 1;
  selPlayer = null;
  selPt = null;
  statSet = 0;
  mapPlayer = "all";
  redoStack = [];
  setTitle();
  $("list-view").hidden = true;
  $("match-view").hidden = false;
  showTab("rec");
  refresh();
}

function refresh() {
  applyMode();
  showScore();
  showRot();
  showCourtIn();
  showLog();
  renderPlayers();
  if (!$("tab-stat").hidden) showStats();
}

// 記録を変えたあとの共通処理（保存 → 再描画 → セット終了の判定）
function afterChange(check) {
  save();
  refresh();
  if (check !== false) checkSetEnd();
}

/* ===================== セットとスコア ===================== */
function fmt(m) { return Object.assign({}, DEFAULT_FMT, m.format || {}); }

function eventsOf(m, s) { return m.events.filter(e => (e.set || 1) === s); }
function eventsOfSet(s) { return eventsOf(cur, s); }

// 自チームの得点 = レシーブ以外の「決定」、相手の得点 = 「ミス」
function pointWinner(e) {
  if (e.result === "kill" && e.action !== "receive") return "us";
  if (e.result === "miss") return "them";
  return null;                   // 得点にならない記録（継続・パス評価・ローテ調整・交代・L設定）
}

function calcScore(events) {
  let us = 0, them = 0;
  events.forEach(e => {
    const w = pointWinner(e);
    if (w === "us") us++;
    else if (w === "them") them++;
  });
  return [us, them];
}

// そのセットの目標点（最終セットだけ別の点数）
function setTarget(m, s) {
  const f = fmt(m);
  return s >= f.sets ? f.finalPts : f.pts;
}

// セットの勝者。目標点に届いて2点差がついたら決まる
function setWinnerOf(m, s) {
  const [u, t] = calcScore(eventsOf(m, s));
  const g = setTarget(m, s);
  if (u >= g && u - t >= 2) return "us";
  if (t >= g && t - u >= 2) return "them";
  return null;
}

// 取ったセット数 [自チーム, 相手]
function setCount(m) {
  let us = 0, them = 0;
  [...new Set(m.events.map(e => e.set || 1))].forEach(s => {
    const w = setWinnerOf(m, s);
    if (w === "us") us++;
    else if (w === "them") them++;
  });
  return [us, them];
}

function matchWinner(m) {
  const need = Math.floor(fmt(m).sets / 2) + 1;      // 3セット制なら2、5セット制なら3
  const [u, t] = setCount(m);
  return u >= need ? "us" : t >= need ? "them" : null;
}

function showScore() {
  const [u, t] = calcScore(eventsOfSet(cur.set));
  const sc = setCount(cur);
  $("set-label").textContent = "第" + cur.set + "セット";
  $("set-count").textContent = "セット " + sc[0] + "-" + sc[1] + " ・ " + setTarget(cur, cur.set) + "点";
  $("score").textContent = u + " - " + t;
  $("score").className = "score " + (setWinnerOf(cur, cur.set) || "");
}

// セットを移動する。まだ記録のない次のセットは、前のセットの開始配置と最新のリベロ設定を引き継ぐ
function goSet(n) {
  if (n < 1) return;
  if (n > 1 && eventsOf(cur, n).length === 0) {
    if (!cur.setInit) cur.setInit = {};
    if (!cur.setInit[n]) {
      const p = getInit(n - 1);
      const prevSt = replay(n - 1);
      cur.setInit[n] = {
        rot: p.rot,
        serve: p.serve === "us" ? "them" : "us",
        libAssign: cleanAssign(prevSt.libAssign),
        libAuto: prevSt.libAuto,
        libPos1: prevSt.libPos1
      };
      if (p.lineup) cur.setInit[n].lineup = p.lineup.slice();
    }
  }
  cur.set = n;
  redoStack = [];
  selPt = null;
  save();
  refresh();
  toast("第" + n + "セット");
}

$("set-minus").onclick = () => { if (cur.set > 1) goSet(cur.set - 1); };

$("set-plus").onclick = () => {
  const next = cur.set + 1;
  if (next > fmt(cur).sets) { toast("最終セットです（試合設定で変更できます）"); return; }
  const nextHas = eventsOf(cur, next).length > 0;
  if (!setWinnerOf(cur, cur.set) && !nextHas &&
      !confirm("第" + cur.set + "セットはまだ終了していません。次のセットに進みますか？")) return;
  goSet(next);
};

// セットが終わったら、ダイアログで知らせる（同じセットで何度も出さない）
function checkSetEnd() {
  const w = setWinnerOf(cur, cur.set);
  if (!w) { cur.asked = 0; return; }       // 取り消しなどで終了前に戻ったら、判定をリセット
  if (cur.asked === cur.set) return;
  cur.asked = cur.set;
  save();

  const [u, t] = calcScore(eventsOfSet(cur.set));
  const sc = setCount(cur);
  const mw = matchWinner(cur);
  $("end-title").textContent = mw
    ? "試合終了 " + (mw === "us" ? "勝ち" : "負け")
    : "第" + cur.set + "セット終了 " + (w === "us" ? "取った" : "取られた");
  $("end-score").textContent = u + " - " + t;
  $("end-score").className = "score big " + w;
  $("end-msg").textContent = "セットカウント " + sc[0] + "-" + sc[1];
  $("end-next").textContent = mw ? "試合を終了（一覧へ）" : "第" + (cur.set + 1) + "セットへ";
  $("end-next").onclick = () => {
    $("end-dlg").close();
    if (mw) showList(); else goSet(cur.set + 1);
  };
  $("end-dlg").showModal();
}
$("end-stay").onclick = () => $("end-dlg").close();

/* ----- 試合設定 ----- */
$("cfg-btn").onclick = () => {
  const f = fmt(cur);
  $("m-opp").value = cur.opponent;
  $("m-date").value = cur.date;
  $("m-sets").value = f.sets;
  $("m-pts").value = f.pts;
  $("m-final").value = f.finalPts;
  writeModes("m", getMode(cur));
  $("match-dlg").showModal();
};
function saveMatchCfg() {
  cur.opponent = $("m-opp").value.trim() || "相手チーム";
  cur.date = $("m-date").value;
  cur.format = { sets: Number($("m-sets").value), pts: Number($("m-pts").value),
                 finalPts: Number($("m-final").value) };
  cur.mode = readModes("m");
  save();
  setTitle();
  refresh();
}
["m-opp", "m-date", "m-sets", "m-pts", "m-final",
 "m-attack", "m-serve", "m-receive", "m-course"].forEach(id => { $(id).onchange = saveMatchCfg; });
$("m-opp").oninput = saveMatchCfg;
$("m-close").onclick = () => $("match-dlg").close();

/* ===================== 一覧画面 ===================== */
// 試合のセットごとのスコアを「25-20 / 18-25 勝ち 2-0」の形で返す
function matchSummary(m) {
  const sets = [...new Set(m.events.map(e => e.set || 1))].sort((a, b) => a - b);
  let txt = sets.map(s => calcScore(eventsOf(m, s)).join("-")).join(" / ");
  const w = matchWinner(m);
  if (w) {
    const sc = setCount(m);
    txt += " " + (w === "us" ? "勝ち" : "負け") + " " + sc[0] + "-" + sc[1];
  }
  return txt;
}

function renderList() {
  const box = $("match-list");
  box.innerHTML = "";
  if (data.matches.length === 0) {
    box.textContent = "まだ試合がありません";
    return;
  }
  data.matches.forEach(m => {
    const row = document.createElement("div");
    row.className = "card match-item";

    const info = document.createElement("div");
    info.className = "info";
    const name = document.createElement("b");
    name.textContent = "vs " + m.opponent;
    const sub = document.createElement("small");
    sub.textContent = m.date + " ・ " + (matchSummary(m) || "記録なし");
    info.append(name, document.createElement("br"), sub);
    info.onclick = () => openMatch(m.id);

    const del = document.createElement("button");
    del.textContent = "削除";
    del.onclick = () => {
      if (!confirm(m.opponent + " 戦を削除しますか？")) return;
      data.matches = data.matches.filter(x => x.id !== m.id);
      save();
      renderList();
    };

    row.append(info, del);
    box.appendChild(row);
  });
}

$("date").value = new Date().toISOString().slice(0, 10);

$("start").onclick = () => {
  const m = {
    id: Date.now(),
    opponent: $("opponent").value.trim() || "相手チーム",
    date: $("date").value,
    set: 1,
    format: Object.assign({}, DEFAULT_FMT),
    mode: readModes("s"),
    events: []
  };
  data.matches.unshift(m);
  save();
  $("opponent").value = "";
  openMatch(m.id);
};

$("back").onclick = showList;

/* ===================== 記録：選手（ローテ配置） → プレー×結果 ===================== */
function openLineup() {
  $("rot-dlg").querySelector("details").open = true;
  $("rot-dlg").showModal();
}
$("lineup-btn").onclick = openLineup;

// 選手ボタン1つを作る（リベロ代行中の元選手・担当リベロも表示）
function playerBtn(en, opts) {
  const info = opts || {};
  const nameFirst = data.pref === "name";
  const b = document.createElement("button");
  const main = nameFirst ? (en.name || en.num) : (en.num || en.name);
  const sub = nameFirst ? (en.name ? en.num : "") : (en.num ? en.name : "");

  const m = document.createElement("span");
  m.className = "pm";
  m.textContent = (en.libero ? "[L] " : "") + (main || "?");
  b.appendChild(m);

  let subTxt = sub ? (nameFirst ? "#" + sub : sub) : "";
  if (info.origId !== undefined && info.origId !== null) {
    subTxt = "←" + pname(info.origId);
  }
  if (subTxt) {
    const s = document.createElement("span");
    s.className = "ps";
    s.textContent = subTxt;
    b.appendChild(s);
  }

  if (info.assignedLibId !== undefined && info.assignedLibId !== null && rosterEntry(info.assignedLibId)) {
    const tag = document.createElement("span");
    tag.className = "ltag";
    tag.textContent = "L:" + pname(info.assignedLibId);
    b.appendChild(tag);
  }

  if (en.libero) b.classList.add("lib");
  if (en.id === selPlayer) b.classList.add("sel");
  b.onclick = () => { selPlayer = en.id; renderPlayers(); };
  return b;
}

// 配置が入っていれば、ローテ図の形（上段 4・3・2 ／ 下段 5・6・1）に並べる。
// コートにいない選手は、下の「ベンチ」に並べる。
function renderPlayers() {
  const box = $("players");
  box.innerHTML = "";
  box.classList.remove("courtmode");

  if (data.roster.length === 0) {
    box.innerHTML = '<div class="empty">名簿が空です。「名簿」から選手を追加してください。</div>';
    return;
  }

  const st = cur ? replay(cur.set) : null;
  const oc = st && st.court ? onCourt(cur.set) : null;
  const filled = oc && POS_ORDER.some(pos => rosterEntry(oc[pos]));

  if (!filled) {
    data.roster.forEach(en => box.appendChild(playerBtn(en)));
  } else {
    box.classList.add("courtmode");

    const net = document.createElement("div");
    net.className = "pnet";
    net.textContent = "ネット";
    box.appendChild(net);

    const court = document.createElement("div");
    court.className = "pcourt";
    const onIds = new Set();
    POS_ORDER.forEach(pos => {
      const en = rosterEntry(oc[pos]);
      const al = st.activeLib[pos];
      let b;
      if (en) {
        onIds.add(String(en.id));
        const assignedLibId = (!al && st.libAuto) ? st.libAssign[String(en.id)] : undefined;
        b = playerBtn(en, {
          origId: al ? al.baseId : undefined,
          assignedLibId: assignedLibId
        });
        if (pos === 1 && st.serve === "us") b.classList.add("srv");   // サーバー
      } else {
        b = document.createElement("button");
        b.className = "emptycell";
        b.textContent = "＋";
        b.onclick = openLineup;
      }
      const p = document.createElement("span");
      p.className = "pos";
      p.textContent = pos;
      b.appendChild(p);
      court.appendChild(b);
    });
    box.appendChild(court);

    const rest = data.roster.filter(en => !onIds.has(String(en.id)));
    if (rest.length) {
      const bench = document.createElement("div");
      bench.className = "bench";
      const t = document.createElement("b");
      t.textContent = "ベンチ";
      bench.appendChild(t);
      rest.forEach(en => bench.appendChild(playerBtn(en)));
      box.appendChild(bench);
    }
  }
  $("tab-rec").classList.toggle("noplayer", selPlayer === null);
}

$("keep-btn").onclick = () => {
  keep = !keep;
  $("keep-btn").textContent = "連続 " + (keep ? "ON" : "OFF");
  $("keep-btn").classList.toggle("sel", keep);
};

// 状態変化（ローテ移動・自動リベロ交代）の差分メッセージを作る
function diffToastSuffix(before, after) {
  const parts = [];
  if (before.rot !== after.rot) parts.push("🔄R" + after.rot);

  const bByBase = {};
  Object.keys(before.activeLib).forEach(pos => {
    const x = before.activeLib[pos];
    bByBase[String(x.baseId)] = x.libId;
  });
  const aByBase = {};
  Object.keys(after.activeLib).forEach(pos => {
    const x = after.activeLib[pos];
    aByBase[String(x.baseId)] = x.libId;
  });

  const allKeys = [...new Set([...Object.keys(bByBase), ...Object.keys(aByBase)])];
  allKeys.forEach(bk => {
    const bl = bByBase[bk];
    const al = aByBase[bk];
    if (bl === undefined && al !== undefined) {
      parts.push("L交代:" + pname(bk) + "→" + pname(al));
    } else if (bl !== undefined && al === undefined) {
      parts.push("L戻:" + pname(bl) + "→" + pname(bk));
    } else if (bl !== undefined && al !== undefined && String(bl) !== String(al)) {
      parts.push("L替:" + pname(bl) + "→" + pname(al));
    }
  });
  return parts.length ? " " + parts.join(" / ") : "";
}

function record(action, r) {
  if (selPlayer === null) { toast("先に選手を選んでください"); return; }
  const before = replay(cur.set);
  cur.events.push({ player: selPlayer, action: action, result: r,
                    pt: getMode(cur).course ? selPt : null,
                    set: cur.set, time: Date.now() });
  redoStack = [];
  const after = replay(cur.set);
  const suf = diffToastSuffix(before, after);
  toast(pname(selPlayer) + " " + ACTIONS[action] + " " + label(action, r) + suf, suf ? 2200 : 1400);
  if (!keep) selPlayer = null;
  selPt = null;
  afterChange();
}

function addTeam(result) {
  const before = replay(cur.set);
  cur.events.push({ player: null, action: "team", result: result,
                    set: cur.set, time: Date.now() });
  redoStack = [];
  const after = replay(cur.set);
  const suf = diffToastSuffix(before, after);
  toast((result === "kill" ? "チーム 得点" : "チーム 失点") + suf, suf ? 2200 : 1400);
  afterChange();
}
$("team-win").onclick = () => addTeam("kill");
$("team-lose").onclick = () => addTeam("miss");

/* ===================== 取り消し・やり直し・履歴 ===================== */
function lastIndexInSet() {
  for (let i = cur.events.length - 1; i >= 0; i--) {
    if ((cur.events[i].set || 1) === cur.set) return i;
  }
  return -1;
}

$("undo").onclick = () => {
  const i = lastIndexInSet();
  if (i < 0) { toast("取り消す記録がありません"); return; }
  const e = cur.events.splice(i, 1)[0];
  redoStack.push(e);
  toast("取り消し：" + logPlain(e));
  afterChange();
};

$("redo").onclick = () => {
  if (redoStack.length === 0) { toast("やり直す記録がありません"); return; }
  const e = redoStack.pop();
  cur.events.push(e);
  toast("やり直し：" + logPlain(e));
  afterChange();
};

$("hist-btn").onclick = () => { renderHist(); $("hist-dlg").showModal(); };
$("hist-close").onclick = () => $("hist-dlg").close();

function renderHist() {
  const evs = eventsOfSet(cur.set);
  $("hist-title").textContent = "第" + cur.set + "セットの記録（" + evs.length + "件）";
  const box = $("hist-list");
  box.innerHTML = "";
  if (evs.length === 0) { box.textContent = "記録がありません"; return; }
  evs.slice().reverse().forEach((e, i) => {
    const row = document.createElement("div");
    row.className = "hrow";
    const t = document.createElement("span");
    t.innerHTML = (evs.length - i) + ". " + logText(e);
    const del = document.createElement("button");
    del.textContent = "✕";
    del.onclick = () => {
      cur.events.splice(cur.events.indexOf(e), 1);
      redoStack = [];
      afterChange(false);
      renderHist();
    };
    row.append(t, del);
    box.appendChild(row);
  });
}

/* ===================== 直近の記録 ===================== */
function libCfgSummary(e) {
  if (e.auto === false) return "自動L：OFF";
  const entries = Object.keys(e.assign || {}).filter(k => e.assign[k]);
  if (entries.length === 0) return "割り当てなし";
  return entries.map(k => pname(k) + "→" + pname(e.assign[k])).join(" / ");
}

function logText(e) {            // HTML用（色つき）
  if (e.action === "rot") return "ローテ " + (e.delta > 0 ? "＋1" : "−1");
  if (e.action === "libcfg") {
    return "<span class='lib-badge'>L設定</span>" + esc(libCfgSummary(e));
  }
  if (e.action === "sub") {
    return (e.libero ? "<span class='lib-badge'>L交代</span>" : "交代 ") +
           esc(pname(e.out)) + " → " + esc(pname(e.in));
  }
  if (e.action === "team") {
    return "チーム <span class='" + (e.result === "kill" ? "k" : "e") + "'>" +
           (e.result === "kill" ? "得点" : "失点") + "</span>";
  }
  const cls = e.result === "kill" ? "k" : e.result === "cont" ? "c" : e.result === "c" ? "o" : "e";
  return esc(pname(e.player)) + " " + ACTIONS[e.action] +
         " <span class='" + cls + "'>" + label(e.action, e.result) + "</span>";
}

function logPlain(e) {           // メッセージ用（文字だけ）
  if (e.action === "rot") return "ローテ " + (e.delta > 0 ? "＋1" : "−1");
  if (e.action === "libcfg") return "L設定 " + libCfgSummary(e);
  if (e.action === "sub") return (e.libero ? "L交代 " : "交代 ") + pname(e.out) + "→" + pname(e.in);
  if (e.action === "team") return "チーム " + (e.result === "kill" ? "得点" : "失点");
  return pname(e.player) + " " + ACTIONS[e.action] + " " + label(e.action, e.result);
}

function showLog() {
  const last = eventsOfSet(cur.set).slice(-2).reverse();
  $("log").innerHTML = last.length
    ? last.map(e => "<div>" + logText(e) + "</div>").join("")
    : "<div class='none'>まだ記録がありません</div>";
}

/* ===================== ローテーション・自動リベロ再生 ===================== */
function getInit(s) {
  const raw = (cur.setInit && cur.setInit[s]) || {};
  return {
    rot: raw.rot || 1,
    serve: raw.serve || "us",
    lineup: raw.lineup ? raw.lineup.slice() : null,
    libAssign: cleanAssign(raw.libAssign || {}),
    libAuto: raw.libAuto !== false,
    libPos1: raw.libPos1 || "standard"
  };
}
function ensureInit(s) {
  if (!cur.setInit) cur.setInit = {};
  if (!cur.setInit[s]) {
    cur.setInit[s] = { rot: 1, serve: "us", libAssign: {}, libAuto: true, libPos1: "standard" };
  }
  if (!cur.setInit[s].libAssign) cur.setInit[s].libAssign = {};
  if (cur.setInit[s].libAuto === undefined) cur.setInit[s].libAuto = true;
  if (!cur.setInit[s].libPos1) cur.setInit[s].libPos1 = "standard";
  return cur.setInit[s];
}

// 後衛で自動リベロが入れるポジションかを判定
function isBackEligible(pos, serve, libPos1) {
  if (pos === 5 || pos === 6) return true;
  if (pos === 1) {
    if (libPos1 === "libserve") return true;
    if (libPos1 === "backonly") return false;
    return serve === "them";     // standard：相手サーブ時のみL（自サーブ時は元選手がサーブを打つ）
  }
  return false;                  // 前衛(4,3,2)は不可
}

// 本来の6人(base)とリベロ設定から、実際に表示するコート上の6人を算出する
function computeDisplayCourt(base, serve, libAssign, libAuto, libPos1, manualLib) {
  if (!base) return { court: null, activeLib: {}, origOfLib: {} };
  const court = base.slice();
  const activeLib = {};
  const origOfLib = {};
  const usedLibs = new Set();

  // 順番：pos 6, 5, 1（後衛のみチェック）
  [6, 5, 1].forEach(pos => {
    const idx = pos - 1;
    const baseId = base[idx];
    if (!baseId || !rosterEntry(baseId)) return;
    const bKey = String(baseId);
    const hasManual = Object.prototype.hasOwnProperty.call(manualLib, bKey);
    let candLibId = null;

    if (hasManual) {
      // 手動で外した（null）場合は入らない。手動で入れた場合は後衛の間そのまま維持
      candLibId = manualLib[bKey];
    } else if (libAuto && isBackEligible(pos, serve, libPos1)) {
      candLibId = libAssign[bKey];
    }

    if (candLibId && String(candLibId) !== "0" && rosterEntry(candLibId)) {
      const lKey = String(candLibId);
      const alreadyBase = base.some(x => x && String(x) === lKey);
      if (!usedLibs.has(lKey) && !alreadyBase) {
        court[idx] = parseId(lKey);
        usedLibs.add(lKey);
        activeLib[pos] = { libId: court[idx], baseId: baseId };
        origOfLib[lKey] = baseId;
      }
    }
  });

  return { court: court, activeLib: activeLib, origOfLib: origOfLib };
}

// セットの初期状態から記録を順に再生し、現在のローテ・サーブ権・コート上の6人・リベロ状態を求める
function replay(setNo) {
  const init = getInit(setNo);
  let rot = init.rot, serve = init.serve;
  const pts = [];
  let base = init.lineup ? init.lineup.slice() : null;
  let libAssign = cleanAssign(init.libAssign);
  let libAuto = init.libAuto;
  let libPos1 = init.libPos1;
  let manualLib = {};            // { baseIdStr: libId | null }（前衛に上がるかL設定変更でリセット）
  let hasLibCfg = false;

  function clearFrontManual() {
    if (!base) return;
    [1, 2, 3].forEach(idx => {   // idx 1,2,3 = ポジション2,3,4（前衛）
      const pid = base[idx];
      if (pid) delete manualLib[String(pid)];
    });
  }

  eventsOfSet(setNo).forEach(e => {
    if (e.action === "rot") {
      rot = ((rot - 1 + e.delta + 6) % 6) + 1;
      if (base) {
        const steps = (e.delta + 6) % 6;
        for (let i = 0; i < steps; i++) base.push(base.shift());
        clearFrontManual();
      }
      return;
    }
    if (e.action === "libcfg") {
      hasLibCfg = true;
      libAssign = cleanAssign(e.assign || {});
      libAuto = e.auto !== false;
      libPos1 = e.pos1Rule || "standard";
      manualLib = {};            // L設定を変更したら、一時的な手動上書きは解除して即反映
      return;
    }
    if (e.action === "sub") {
      if (e.libero) {
        const outEn = rosterEntry(e.out);
        const inEn = rosterEntry(e.in);
        const dispNow = computeDisplayCourt(base, serve, libAssign, libAuto, libPos1, manualLib);
        let targetBaseId = e.base !== undefined ? e.base : null;
        if (targetBaseId === null) {
          if (outEn && outEn.libero && dispNow.origOfLib[String(e.out)] !== undefined) {
            targetBaseId = dispNow.origOfLib[String(e.out)];
          } else if (base && base.some(id => String(id) === String(e.out))) {
            targetBaseId = e.out;
          }
        }
        if (targetBaseId !== null) {
          if (inEn && inEn.libero) {
            manualLib[String(targetBaseId)] = inEn.id;
          } else {
            manualLib[String(targetBaseId)] = null;
          }
        }
      } else {
        // 通常の選手交代（base配列内の out -> in）
        if (base) {
          const idx = base.findIndex(id => String(id) === String(e.out));
          if (idx >= 0) base[idx] = e.in;
        }
        const outKey = String(e.out);
        delete manualLib[outKey];
        if (e.transferLib && libAssign[outKey] !== undefined) {
          libAssign[String(e.in)] = libAssign[outKey];
          delete libAssign[outKey];
        }
      }
      return;
    }
    const w = pointWinner(e);
    if (w === null) return;
    pts.push({ rot: rot, serve: serve, winner: w });
    if (w === "us" && serve === "them") {
      rot = (rot % 6) + 1;
      if (base) {
        base.push(base.shift());
        clearFrontManual();
      }
    }
    serve = w;
  });

  const disp = computeDisplayCourt(base, serve, libAssign, libAuto, libPos1, manualLib);
  return {
    rot: rot,
    serve: serve,
    pts: pts,
    base: base,
    court: disp.court,
    activeLib: disp.activeLib,
    liberoMap: disp.origOfLib,
    libAssign: libAssign,
    libAuto: libAuto,
    libPos1: libPos1,
    hasLibCfg: hasLibCfg,
    manualLib: manualLib
  };
}

// 今、各ポジションにいる選手のidを返す。配置が未設定なら null
function onCourt(setNo) {
  const st = replay(setNo);
  if (!st.court) return null;
  const res = {};
  for (let pos = 1; pos <= 6; pos++) {
    res[pos] = st.court[pos - 1];
  }
  return res;
}

function renderRotDialog() {
  const st = replay(cur.set);
  const init = getInit(cur.set);
  const oc = st.court ? onCourt(cur.set) : null;
  const libs = getLiberoList();

  $("rot-steps").innerHTML = [1, 2, 3, 4, 5, 6]
    .map(r => `<span class="${r === st.rot ? "on" : ""}">${r}</span>`).join("");

  $("rot-court").innerHTML = '<div class="net">ネット</div>' +
    POS_ORDER.map(pos => {
      const p = oc ? oc[pos] : 0;
      const al = st.activeLib[pos];
      const cls = [(pos === 1 && st.serve === "us") ? "srv" : "", al ? "lib" : ""].filter(Boolean).join(" ");
      const labelName = p ? ((al ? "[L] " : "") + pname(p)) : "-";
      const origHtml = al ? `<span class="orig">元:${esc(pname(al.baseId))}</span>` : "";
      return `<div class="${cls}"><small>${pos}</small><b>${esc(labelName)}</b>${origHtml}</div>`;
    }).join("");

  $("rot-status").textContent = st.serve === "us" ? "自チームのサーブ" : "相手のサーブ";
  $("rot-status").className = "rstatus " + st.serve;

  $("rot-init").value = init.rot;
  $("serve-init").value = init.serve;
  $("lib-init-auto").checked = init.libAuto;
  $("lib-init-pos1").value = init.libPos1;

  $("lib-init-nolib").hidden = libs.length > 0;
  $("lib-init-note").textContent = st.hasLibCfg
    ? "※ このセットは途中でリベロ設定が変更されています。今の設定を変えるときは「交代・L」＞「リベロ設定」を使ってください。"
    : "※ 後衛（5・6・1）に回った瞬間に自動でリベロが入り、前衛（4）に上がると元の選手に自動で戻ります。";

  // 開始時の配置（6人）と、それぞれの担当リベロ
  const box = $("lineup");
  box.innerHTML = "";
  POS_ORDER.forEach(pos => {
    const cell = document.createElement("div");
    cell.className = "lineup-cell";

    const sp = document.createElement("span");
    sp.textContent = "ポジション" + pos;
    cell.appendChild(sp);

    const pid = (init.lineup && init.lineup[pos - 1]) || 0;
    const sel = document.createElement("select");
    sel.innerHTML = '<option value="0">-</option>' +
      data.roster.map(e => `<option value="${esc(String(e.id))}">${esc((e.libero ? "[L] " : "") + pname(e.id))}</option>`).join("");
    sel.value = String(pid);
    sel.onchange = () => {
      const i = ensureInit(cur.set);
      if (!i.lineup) i.lineup = [0, 0, 0, 0, 0, 0];
      i.lineup[pos - 1] = parseId(sel.value);
      save();
      refresh();
    };
    cell.appendChild(sel);

    const lSub = document.createElement("span");
    lSub.className = "lib-sub";
    lSub.textContent = "担当L";
    cell.appendChild(lSub);

    const lSel = document.createElement("select");
    const curLibVal = pid ? (init.libAssign[String(pid)] || 0) : 0;
    lSel.innerHTML = buildLibSelectHtml(curLibVal);
    lSel.value = String(curLibVal);
    lSel.disabled = !pid || !rosterEntry(pid);
    lSel.onchange = () => {
      const i = ensureInit(cur.set);
      const val = parseId(lSel.value);
      if (!val) delete i.libAssign[String(pid)];
      else i.libAssign[String(pid)] = val;
      save();
      refresh();
    };
    cell.appendChild(lSel);

    box.appendChild(cell);
  });
}

function showRot() {
  const st = replay(cur.set);
  const chip = $("rot-now");
  chip.textContent = "R" + st.rot + " " + (st.serve === "us" ? "● 自サーブ" : "○ 相手サーブ");
  chip.className = "chip " + st.serve;
  renderRotDialog();
}

$("rot-now").onclick = () => $("rot-dlg").showModal();
$("rot-close").onclick = () => $("rot-dlg").close();
$("lib-init-roster").onclick = openRoster;

$("rot-init").onchange = () => {
  ensureInit(cur.set).rot = Number($("rot-init").value);
  save(); refresh();
};
$("serve-init").onchange = () => {
  ensureInit(cur.set).serve = $("serve-init").value;
  save(); refresh();
};
$("lib-init-auto").onchange = () => {
  ensureInit(cur.set).libAuto = $("lib-init-auto").checked;
  save(); refresh();
};
$("lib-init-pos1").onchange = () => {
  ensureInit(cur.set).libPos1 = $("lib-init-pos1").value;
  save(); refresh();
};

// 記録漏れなどでずれたときの手動調整。記録として残すので、取り消しも効く
function adjustRot(delta) {
  const before = replay(cur.set);
  cur.events.push({ player: null, action: "rot", delta: delta,
                    set: cur.set, time: Date.now() });
  redoStack = [];
  const after = replay(cur.set);
  const suf = diffToastSuffix(before, after);
  if (suf) toast("ローテ調整" + suf, 2000);
  afterChange(false);
}
$("rot-back").onclick = () => adjustRot(-1);
$("rot-fwd").onclick = () => adjustRot(1);

/* ===================== 選手交代・リベロ設定ダイアログ ===================== */
let subTab = "sub";
let subOutPos = null;
let draftAssign = {};
let draftAuto = true;
let draftPos1 = "standard";

function switchSubTab(t) {
  subTab = t;
  $("sub-tab-sub").classList.toggle("on", t === "sub");
  $("sub-tab-lib").classList.toggle("on", t === "lib");
  $("sub-pane-sub").hidden = (t !== "sub");
  $("sub-pane-lib").hidden = (t !== "lib");
  renderSubDialog();
}
$("sub-tab-sub").onclick = () => switchSubTab("sub");
$("sub-tab-lib").onclick = () => switchSubTab("lib");

function commitSub(outId, inId, isLibero, transferLib, baseId) {
  const before = replay(cur.set);
  const ev = {
    player: inId, out: outId, in: inId, libero: !!isLibero,
    action: "sub", set: cur.set, time: Date.now()
  };
  if (baseId !== undefined && baseId !== null) ev.base = baseId;
  if (!isLibero && transferLib) ev.transferLib = true;
  cur.events.push(ev);
  redoStack = [];
  if (selPlayer !== null && String(selPlayer) === String(outId)) {
    selPlayer = inId;
  }
  const after = replay(cur.set);
  $("sub-dlg").close();
  const suf = diffToastSuffix(before, after);
  toast((isLibero ? "L交代：" : "交代：") + pname(outId) + " → " + pname(inId) + suf, 2000);
  afterChange(false);
}

function renderSubPane() {
  const st = replay(cur.set);
  const oc = onCourt(cur.set);
  const onIds = new Set(POS_ORDER.map(p => String(oc[p])).filter(v => v !== "0"));

  // コートにいるリベロをワンタップで元の選手に戻す（このローテの間は一時解除）
  const quick = $("sub-libero-quick");
  quick.innerHTML = "";
  Object.keys(st.activeLib).forEach(pos => {
    const info = st.activeLib[pos];
    const btn = document.createElement("button");
    btn.className = "wide quick-lib";
    btn.textContent = `↩ ${pname(info.libId)} を元の選手（${pname(info.baseId)}）に戻す（前衛まで）`;
    btn.onclick = () => commitSub(info.libId, info.baseId, true, false, info.baseId);
    quick.appendChild(btn);
  });

  // ① コート上の6人
  const cBox = $("sub-court");
  cBox.innerHTML = '<div class="net">ネット</div>';
  POS_ORDER.forEach(pos => {
    const pid = oc[pos];
    const al = st.activeLib[pos];
    const en = rosterEntry(pid);
    const b = document.createElement("button");
    if (!en) {
      b.disabled = true;
      b.innerHTML = `<small>${pos}</small><b>-</b>`;
    } else {
      if (subOutPos === pos) b.classList.add("sel");
      if (al) b.classList.add("lib");
      const origHtml = al ? `<span class="orig">元:${esc(pname(al.baseId))}</span>` : "";
      b.innerHTML = `<small>${pos}</small><b>${esc((al ? "[L] " : "") + pname(en.id))}</b>${origHtml}`;
      b.onclick = () => { subOutPos = pos; renderSubPane(); };
    }
    cBox.appendChild(b);
  });

  const outAl = subOutPos ? st.activeLib[subOutPos] : null;
  const outDispId = subOutPos ? oc[subOutPos] : null;
  const outBaseId = subOutPos ? st.base[subOutPos - 1] : null;
  const outBaseEn = outBaseId ? rosterEntry(outBaseId) : null;
  const outDispEn = outDispId ? rosterEntry(outDispId) : null;
  const isBackRow = subOutPos ? [5, 6, 1].includes(subOutPos) : false;

  const baseHasAssignedLib = !!(outBaseId && st.libAssign[String(outBaseId)]);
  $("sub-transfer-wrap").hidden = !baseHasAssignedLib;

  if (!outDispEn) {
    $("sub-guide").textContent = "① コートから出る選手をタップしてください";
  } else if (outAl) {
    $("sub-guide").textContent = `選択中：pos${subOutPos} ${pname(outDispEn.id)}（元：${pname(outBaseId)}）`;
  } else {
    $("sub-guide").textContent = `選択中：pos${subOutPos} ${pname(outDispEn.id)}（ベンチから入る選手を選択）`;
  }

  // ② ベンチの選手
  const bBox = $("sub-bench");
  bBox.innerHTML = "";
  const benchPlayers = data.roster.filter(en => !onIds.has(String(en.id)));
  if (benchPlayers.length === 0) {
    bBox.textContent = "ベンチに控え選手がいません";
    return;
  }

  benchPlayers.forEach(en => {
    const b = document.createElement("button");
    b.textContent = (en.libero ? "[L] " : "") + pname(en.id);
    if (en.libero) b.classList.add("lib");

    let canSub = false;
    if (outDispEn) {
      if (en.libero) {
        // リベロを入れる／リベロ同士の交代は後衛(5,6,1)のみ
        canSub = isBackRow;
      } else if (outAl) {
        // リベロがコートにいる時：元の選手か、別の通常選手（＝元の選手ごと交代）を選べる
        canSub = true;
      } else {
        // 通常選手同士の交代
        canSub = true;
      }
    }
    b.disabled = !canSub;
    b.onclick = () => {
      if (en.libero) {
        // 一時的なリベロ投入／リベロ同士の交代（前衛まで）
        commitSub(outDispEn.id, en.id, true, false, outBaseId);
      } else if (outAl && String(en.id) === String(outAl.baseId)) {
        // リベロを元の選手に戻す
        commitSub(outDispEn.id, en.id, true, false, outAl.baseId);
      } else if (outBaseEn) {
        // 通常の選手交代（リベロ代行中でも本来の選手と交代できる）
        commitSub(outBaseEn.id, en.id, false, $("sub-transfer").checked, outBaseId);
      }
    };
    bBox.appendChild(b);
  });
}

function renderLibPane() {
  const st = replay(cur.set);
  const libs = getLiberoList();

  $("lib-auto").checked = draftAuto;
  $("lib-pos1").value = draftPos1;
  $("lib-no-libero").hidden = libs.length > 0;

  // 2人以上のリベロがいるとき、担当をワンタップで一括切り替えするボタンを表示
  const swapBox = $("lib-swap-box");
  swapBox.innerHTML = "";
  const assignedLibIds = [...new Set(
    Object.values(draftAssign).filter(v => v && String(v) !== "0" && rosterEntry(v)).map(String)
  )];
  let showSwap = false;
  if (libs.length >= 2 && assignedLibIds.length > 0) {
    assignedLibIds.forEach(fromId => {
      libs.forEach(toEn => {
        if (String(toEn.id) === fromId) return;
        showSwap = true;
        const btn = document.createElement("button");
        btn.textContent = `🔁 ${pname(fromId)} の担当をすべて ${pname(toEn.id)} に変更`;
        btn.onclick = () => {
          Object.keys(draftAssign).forEach(k => {
            if (String(draftAssign[k]) === fromId) draftAssign[k] = toEn.id;
          });
          renderLibPane();
        };
        swapBox.appendChild(btn);
      });
    });
  }
  swapBox.hidden = !showSwap;

  // コート上の本来の6人ごとの担当L設定
  const cBox = $("lib-court-assign");
  cBox.innerHTML = '<div class="net">ネット</div>';
  const baseIds = new Set();
  POS_ORDER.forEach(pos => {
    const pid = st.base ? st.base[pos - 1] : 0;
    const en = pid ? rosterEntry(pid) : null;
    if (en) baseIds.add(String(en.id));
    const card = document.createElement("div");
    const curVal = en ? (draftAssign[String(en.id)] || 0) : 0;
    card.className = "lib-card" + (curVal && String(curVal) !== "0" ? " assigned" : "");

    const sm = document.createElement("small");
    sm.textContent = "pos" + pos;
    const nm = document.createElement("b");
    nm.textContent = en ? pname(en.id) : "-";

    const sel = document.createElement("select");
    sel.innerHTML = buildLibSelectHtml(curVal);
    sel.value = String(curVal);
    sel.disabled = !en;
    sel.onchange = () => {
      const v = parseId(sel.value);
      if (!v) delete draftAssign[String(en.id)];
      else draftAssign[String(en.id)] = v;
      renderLibPane();
    };

    card.append(sm, nm, sel);
    cBox.appendChild(card);
  });

  // ベンチの通常選手にもあらかじめ割り当てられるようにする
  const bBox = $("lib-bench-assign");
  bBox.innerHTML = "";
  const benchNonLib = data.roster.filter(en => !en.libero && !baseIds.has(String(en.id)));
  if (benchNonLib.length === 0) {
    bBox.innerHTML = '<span class="mu">ベンチに通常選手がいません</span>';
  } else {
    benchNonLib.forEach(en => {
      const row = document.createElement("div");
      row.className = "lib-bench-row";
      const sp = document.createElement("span");
      sp.textContent = pname(en.id);
      const sel = document.createElement("select");
      const curVal = draftAssign[String(en.id)] || 0;
      sel.innerHTML = buildLibSelectHtml(curVal);
      sel.value = String(curVal);
      sel.onchange = () => {
        const v = parseId(sel.value);
        if (!v) delete draftAssign[String(en.id)];
        else draftAssign[String(en.id)] = v;
        renderLibPane();
      };
      row.append(sp, sel);
      bBox.appendChild(row);
    });
  }

  $("lib-apply").textContent = eventsOfSet(cur.set).length === 0
    ? "開始時の設定に保存"
    : "この時点から反映（履歴に記録）";
}

function renderSubDialog() {
  if (subTab === "sub") renderSubPane();
  else renderLibPane();
}

$("lib-auto").onchange = () => { draftAuto = $("lib-auto").checked; };
$("lib-pos1").onchange = () => { draftPos1 = $("lib-pos1").value; };
$("lib-open-roster").onclick = openRoster;

$("lib-apply").onclick = () => {
  const before = replay(cur.set);
  const cleaned = cleanAssign(draftAssign);
  if (eventsOfSet(cur.set).length === 0) {
    const i = ensureInit(cur.set);
    i.libAssign = cleaned;
    i.libAuto = draftAuto;
    i.libPos1 = draftPos1;
  } else {
    cur.events.push({
      action: "libcfg",
      assign: cleaned,
      auto: draftAuto,
      pos1Rule: draftPos1,
      set: cur.set,
      time: Date.now()
    });
    redoStack = [];
  }
  const after = replay(cur.set);
  $("sub-dlg").close();
  const suf = diffToastSuffix(before, after);
  toast("リベロ設定を反映" + (suf || "しました"), suf ? 2200 : 1400);
  afterChange(false);
};

$("sub-btn").onclick = () => {
  const st = replay(cur.set);
  if (!st.base || !POS_ORDER.some(p => rosterEntry(st.base[p - 1]))) {
    toast("先に「配置」からスタートの6人を設定してください");
    openLineup();
    return;
  }
  subOutPos = null;
  draftAssign = cleanAssign(st.libAssign);
  draftAuto = st.libAuto;
  draftPos1 = st.libPos1;
  switchSubTab("sub");
  $("sub-dlg").showModal();
};
$("sub-close").onclick = () => $("sub-dlg").close();

function showRotStats() {
  const sets = statSet === 0
    ? [...new Set(cur.events.map(e => e.set || 1))]
    : [statSet];
  const t = Array.from({ length: 7 }, () => ({ sv: 0, svW: 0, rc: 0, rcW: 0 }));
  sets.forEach(s => {
    replay(s).pts.forEach(p => {
      const r = t[p.rot];
      if (p.serve === "us") { r.sv++; if (p.winner === "us") r.svW++; }
      else                  { r.rc++; if (p.winner === "us") r.rcW++; }
    });
  });
  let html = "<tr><th>ローテ</th><th>サーブ時</th><th>ブレーク率</th>" +
             "<th>レシーブ時</th><th>サイドアウト率</th><th>得失点差</th></tr>";
  for (let r = 1; r <= 6; r++) {
    const x = t[r];
    const diff = (x.svW + x.rcW) - ((x.sv - x.svW) + (x.rc - x.rcW));
    html += `<tr><td>${r}</td><td>${x.svW}/${x.sv}</td><td>${pct(x.svW, x.sv)}</td>` +
            `<td>${x.rcW}/${x.rc}</td><td>${pct(x.rcW, x.rc)}</td>` +
            `<td>${diff > 0 ? "+" : ""}${diff}</td></tr>`;
  }
  $("rot-stats").innerHTML = html;
}

/* ===================== ボールの位置（コース） ===================== */
// コート図の下地（ネットと3mライン）。viewBoxは180x180（1m = 20）
function courtBase(hint) {
  return '<rect x="0" y="0" width="180" height="180" style="fill:var(--court)" ' +
           'stroke="currentColor" stroke-width="2"/>' +
         '<line x1="0" y1="60" x2="180" y2="60" stroke="currentColor" stroke-width="1.5"/>' +
         '<line x1="0" y1="0" x2="180" y2="0" stroke="currentColor" stroke-width="6"/>' +
         '<text x="90" y="20" font-size="10" text-anchor="middle" fill="currentColor">ネット</text>' +
         (hint ? '<text x="90" y="168" font-size="11" text-anchor="middle" fill="currentColor" ' +
                 'opacity="0.7">ボールの位置（任意）</text>' : "");
}

function dot(pt, color, r) {
  return `<circle cx="${pt.x * 180}" cy="${pt.y * 180}" r="${r}" fill="${color}" ` +
         `fill-opacity="0.85" stroke="#fff" stroke-width="1.5"/>`;
}

function showCourtIn() {
  $("court-in").innerHTML = courtBase(true) + (selPt ? dot(selPt, "#e8590c", 9) : "");
}

$("court-in").onclick = ev => {
  const svg = ev.currentTarget;
  const p = svg.createSVGPoint();
  p.x = ev.clientX;
  p.y = ev.clientY;
  const q = p.matrixTransform(svg.getScreenCTM().inverse());
  if (q.x < 0 || q.x > 180 || q.y < 0 || q.y > 180) return;
  selPt = { x: q.x / 180, y: q.y / 180 };
  showCourtIn();
};
$("court-clear").onclick = () => { selPt = null; showCourtIn(); };

function showCourtMap() {
  const evs = currentStatEvents().filter(e => e.action === mapAction && e.pt);
  const players = sortIds([...new Set(evs.map(e => e.player))]);

  $("map-action").value = mapAction;
  const sel = $("map-player");
  sel.innerHTML = '<option value="all">全員</option>' +
    players.map(p => `<option value="${esc(String(p))}">${esc(pfull(p))}</option>`).join("");
  if (mapPlayer !== "all" && !players.some(p => String(p) === mapPlayer)) mapPlayer = "all";
  sel.value = mapPlayer;

  let svg = courtBase(false);
  evs.filter(e => mapPlayer === "all" || String(e.player) === mapPlayer)
     .forEach(e => { svg += dot(e.pt, COLOR[e.result], 6); });
  $("court-map").innerHTML = svg;

  $("legend").innerHTML = RESULT_KEYS[mapAction]
    .map(r => `<span style="color:${COLOR[r]}">●</span>${label(mapAction, r)}`).join(" ");
}
$("map-action").onchange = () => { mapAction = $("map-action").value; showCourtMap(); };
$("map-player").onchange = () => { mapPlayer = $("map-player").value; showCourtMap(); };

/* ===================== 集計 ===================== */
function calcStats(evs) {
  const stat = {};
  evs.filter(e => e.action === "attack").forEach(e => {
    if (!stat[e.player]) stat[e.player] = { n: 0, kill: 0, miss: 0 };
    stat[e.player].n++;
    if (e.result === "kill") stat[e.player].kill++;
    if (e.result === "miss") stat[e.player].miss++;
  });
  return stat;
}

function pct(a, b) {
  return b === 0 ? "-" : (a / b * 100).toFixed(1) + "%";
}

function currentStatEvents() {
  return statSet === 0 ? cur.events : eventsOfSet(statSet);
}

function renderSetTabs() {
  const box = $("set-tabs");
  box.innerHTML = "";
  const sets = [...new Set(cur.events.map(e => e.set || 1))].sort((a, b) => a - b);
  [0, ...sets].forEach(s => {
    const b = document.createElement("button");
    b.textContent = s === 0
      ? "全体"
      : "第" + s + "セット\n" + calcScore(eventsOfSet(s)).join("-");
    if (s === statSet) b.classList.add("sel");
    b.onclick = () => { statSet = s; showStats(); };
    box.appendChild(b);
  });
}

function calcAction(evs, action) {
  const st = {};
  evs.filter(e => e.action === action).forEach(e => {
    const s = st[e.player] = st[e.player] || { n: 0, kill: 0, cont: 0, c: 0, miss: 0 };
    s.n++;
    s[e.result]++;
  });
  return st;
}

function fillTable(cardId, tblId, st, head, row) {
  const ids = sortIds(Object.keys(st));
  $(cardId).hidden = ids.length === 0;
  const tot = { n: 0, kill: 0, cont: 0, c: 0, miss: 0 };
  let html = "<tr>" + head.map(h => "<th>" + h + "</th>").join("") + "</tr>";
  ids.forEach(p => {
    const s = st[p];
    for (const k in tot) tot[k] += s[k];
    html += "<tr><td>" + esc(pfull(p)) + "</td>" + row(s) + "</tr>";
  });
  if (tot.n > 0) html += '<tr class="tot"><td>チーム</td>' + row(tot) + "</tr>";
  $(tblId).innerHTML = html;
}

function showStatsExtra() {
  const evs = currentStatEvents();

  fillTable("serve-card", "serve-stats", calcAction(evs, "serve"),
    ["選手", "本数", "エース", "継続", "ミス", "効果率"],
    s => `<td>${s.n}</td><td>${s.kill}</td><td>${s.cont}</td><td>${s.miss}</td>` +
         `<td>${pct(s.kill - s.miss, s.n)}</td>`);

  fillTable("recv-card", "recv-stats", calcAction(evs, "receive"),
    ["選手", "本数", "A", "B", "C", "ミス", "A率", "A+B率", "平均"],
    s => {
      const avg = s.n ? ((s.kill * 3 + s.cont * 2 + s.c) / s.n).toFixed(2) : "-";
      return `<td>${s.n}</td><td>${s.kill}</td><td>${s.cont}</td><td>${s.c}</td><td>${s.miss}</td>` +
             `<td>${pct(s.kill, s.n)}</td><td>${pct(s.kill + s.cont, s.n)}</td><td>${avg}</td>`;
    });
}

function showStats() {
  renderSetTabs();
  const stat = calcStats(currentStatEvents());
  const tot = { n: 0, kill: 0, miss: 0 };
  let html = "<tr><th>選手</th><th>打数</th><th>決定</th><th>ミス</th><th>決定率</th><th>効果率</th></tr>";
  sortIds(Object.keys(stat)).forEach(p => {
    const s = stat[p];
    tot.n += s.n; tot.kill += s.kill; tot.miss += s.miss;
    html += `<tr><td>${esc(pfull(p))}</td><td>${s.n}</td><td>${s.kill}</td><td>${s.miss}</td>` +
            `<td>${pct(s.kill, s.n)}</td><td>${pct(s.kill - s.miss, s.n)}</td></tr>`;
  });
  if (tot.n > 0) {
    html += `<tr class="tot"><td>チーム</td><td>${tot.n}</td><td>${tot.kill}</td><td>${tot.miss}</td>` +
            `<td>${pct(tot.kill, tot.n)}</td><td>${pct(tot.kill - tot.miss, tot.n)}</td></tr>`;
  }
  $("stats").innerHTML = html;
  showStatsExtra();
  showCourtMap();
  showRotStats();
}

/* ===================== CSV出力 ===================== */
function download(filename, text, type) {
  const blob = new Blob(["\ufeff" + text], { type: type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function cell(v) {
  const s = String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function toCsv(rows) {
  return rows.map(r => r.map(cell).join(",")).join("\n");
}

$("csv-summary").onclick = () => {
  const stat = calcStats(currentStatEvents());
  const rows = [["背番号", "名前", "打数", "決定", "ミス", "決定率", "効果率"]];
  sortIds(Object.keys(stat)).forEach(p => {
    const s = stat[p];
    const en = rosterEntry(p) || {};
    rows.push([en.num || "", en.name || "", s.n, s.kill, s.miss,
               pct(s.kill, s.n), pct(s.kill - s.miss, s.n)]);
  });
  download(`${cur.date}_${cur.opponent}_集計.csv`, toCsv(rows), "text/csv");
};

$("csv-events").onclick = () => {
  const rows = [["日付", "相手", "セット", "背番号", "名前", "プレー", "結果", "コースX", "コースY"]];
  cur.events.filter(e => e.action !== "rot" && e.action !== "sub" && e.action !== "libcfg").forEach(e => {
    const isTeam = e.action === "team";
    const en = (!isTeam && rosterEntry(e.player)) || {};
    rows.push([cur.date, cur.opponent, e.set || 1, en.num || "", en.name || "",
               isTeam ? "チーム" : ACTIONS[e.action],
               isTeam ? (e.result === "kill" ? "得点" : "失点") : label(e.action, e.result),
               e.pt ? e.pt.x.toFixed(3) : "", e.pt ? e.pt.y.toFixed(3) : ""]);
  });
  download(`${cur.date}_${cur.opponent}_全記録.csv`, toCsv(rows), "text/csv");
};

/* ===================== バックアップと復元 ===================== */
$("backup").onclick = () => {
  const day = new Date().toISOString().slice(0, 10);
  download(`volley-backup-${day}.json`, JSON.stringify(data), "application/json");
};

$("restore-file").onchange = e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const incoming = JSON.parse(reader.result);
      if (!Array.isArray(incoming.matches)) throw new Error("形式が違います");
      const ids = new Set(data.matches.map(m => m.id));
      let added = 0;
      incoming.matches.forEach(m => {
        if (!ids.has(m.id)) { data.matches.push(m); added++; }
      });
      data.matches.sort((a, b) => b.id - a.id);

      if (Array.isArray(incoming.roster)) {
        incoming.roster.forEach(en => {
          const ex = rosterEntry(en.id);
          if (!ex) data.roster.push(en);
          else {
            if (!ex.name && en.name) ex.name = en.name;
            if (!ex.num && en.num) ex.num = en.num;
            if (en.libero) ex.libero = true;
          }
        });
      }
      save();
      renderList();
      alert(added + " 試合を追加しました");
    } catch (err) {
      alert("読み込めませんでした：" + err.message);
    }
    e.target.value = "";
  };
  reader.readAsText(file);
};

/* ===================== PWA ===================== */
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js");
}

showList();