// app.js - D휴가 앱
// 현재 단계: 로그인 흐름 (소속선택 → 이름선택 → 교번확인 → PIN설정 / 재로그인)
// TODO: fetchEmployees()의 실제 API 연동은 추후 처리 (지금은 더미 데이터)

const {
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo
} = React;

/* ------------------------------------------------------------------ */
/* 실제 직원 데이터 연동 (교번앱 Apps Script, JSONP)                     */
/* + 기준일(baseDate) 대비 오늘까지의 날짜차이만큼 교번틀을 밀어서       */
/*   "오늘 기준 실제 교번"을 계산 (교번앱과 동일한 방식)                  */
/* ------------------------------------------------------------------ */
const GAS_URL = "https://script.google.com/macros/s/AKfycbw8NMVjH3J_Mt7SBymWOg44zvD4gd4GXkQB3r95QTl63M3aWqtf-OglLrG2rQPH7J6UjA/exec";

// 경산 휴가 데이터 - 교번앱이 이미 안정적으로 쓰고 있는 검증된 API (날짜가 완성된 형태로 옴)
const VACATION_API_URL = "https://script.google.com/macros/s/AKfycbxx07MyxgIYUHweQQYF_7ioGqekeVql3wdlTDt2fmYGEXKS0L4CRFzV50vZRdLVg0C5/exec";

// 가져오기 테스트에서 이 날짜 이전 기록은 제외 (필요하면 이 값만 바꾸면 돼요)
const IMPORT_FROM_DATE = "2026-07-01";

// 자동 백업 주기 - 마지막 백업 이후 이 시간이 지나면, 그다음 관리자/운용이 앱을 열 때 자동으로
// 백업돼요. 서버 스케줄러가 없어서 "정확히 며칠 몇 시"는 보장 못 하고, 그 이후 누군가 접속하는
// 시점에 실행돼요.
const BACKUP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000; // 1주일

// 밴드 채팅방 바로가기 (경산승무팀)
const BAND_URL = "https://band.us/band/51746678/chat/C4U1ay";
const TEAM_MAP = {
  ks: "경산"
}; // 경산 전용 앱 (문양은 별도 앱으로 따로 관리)
// ⚠️ 테스트 모드: true면 누구나 교번확인/승인 없이 바로 들어갈 수 있고, "가져오기 테스트" 메뉴도 보여요.
// 경산(index.html에 APP_STORAGE_SUFFIX 없음)은 항상 false, 문양테스트(APP_STORAGE_SUFFIX="_test")는
// 항상 true로 자동 결정돼요 - app.js는 두 환경이 같은 파일을 공유하니, 여기서 직접 true/false를
// 하드코딩하면 한쪽에만 맞고 다른 쪽은 틀어져요. 절대 이 줄을 손으로 true/false로 바꾸지 마세요.
const TEST_MODE = window.APP_STORAGE_SUFFIX === "_test";
// 🔔 교번앱 충당 푸시 실사용 여부 - true로 바꾸면 모든 경산 직원에게 "휴가앱 알림도 허용해 주세요" 안내가 떠요
const FILL_PUSH_PUBLIC = true; // 2026-12-13 경산 기관사 전체 공개
// 🧪 충당 현황 같이 시험하는 사람 (권재림 외) - 운용 화면 전환, 충당 현황, 교번앱 반영·알림을 쓸 수 있어요
const FILL_TESTERS = ["권세환"];
function isFillTester_(user) {
  return !!user && user.branch === "경산" && FILL_TESTERS.includes(user.name);
}

// ⚠️ 3단계 스위치: true면 휴가 데이터를 예전 구조(vacations) 대신 새 구조(vacation_days)로
// 읽고 써요. 보안규칙·색인·마이그레이션이 끝나서 이제 항상 true예요.
// 혹시 문제가 생기면 이 값을 false로 되돌리는 것만으로 예전 방식으로 즉시 복귀할 수 있어요
// (단, false로 되돌리면 그 사이 새 구조에 쌓인 신규 기록은 예전 화면엔 안 보이니 주의해주세요).
const USE_DAY_DOCS = true;
const REVERSE_TEAM_MAP = {
  경산: "ks"
};

// 운용(중간관리자) 명단은 더 이상 코드에 하드코딩하지 않고 Firestore(window.ManagerAPI)로 관리해요.
// 관리자(권재림)가 앱 내 "운용 인원 관리" 화면에서 직접 추가/삭제할 수 있어요.
function isMidManagerUser(user, managers) {
  return (managers || []).some(m => m.name === user.name && m.branch === user.branch);
}
function jsonpRequest(url, params, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const callbackName = "jsonp_cb_" + Math.random().toString(36).slice(2);
    const query = new URLSearchParams({
      ...params,
      callback: callbackName
    }).toString();
    const script = document.createElement("script");
    script.src = url + "?" + query;
    let settled = false;
    const cleanup = () => {
      delete window[callbackName];
      script.remove();
      clearTimeout(timer);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("응답이 늦어져서(타임아웃) 요청을 다시 시도해요"));
    }, timeoutMs);
    window[callbackName] = data => {
      if (settled) return; // 타임아웃으로 이미 포기한 뒤에 뒤늦게 응답이 와도 무시
      settled = true;
      cleanup();
      resolve(data);
    };
    script.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("네트워크 오류로 직원 데이터를 불러오지 못했어요"));
    };
    document.body.appendChild(script);
  });
}

// fetch()는 원래 타임아웃이 없어서, 상대 서버가 응답을 안 주면 요청이 무한정 매달려있을 수 있어요.
// AbortController로 일정 시간이 지나면 강제로 포기하도록 감싸요 (백업 요청 등에 사용).
function fetchWithTimeout(url, options, timeoutMs = 60000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, {
    ...options,
    signal: controller.signal
  }).catch(err => {
    if (err && err.name === "AbortError") {
      throw new Error("응답이 너무 오래 걸려서(타임아웃) 요청을 중단했어요. 잠시 후 다시 시도해주세요.");
    }
    throw err;
  }).finally(() => clearTimeout(timer));
}

// fetch뿐 아니라 Firestore 읽기 등 "어떤 단계든" 너무 오래 걸리면 강제로 포기시키는 범용 타임아웃.
// 네트워크가 불안정한 모바일 환경에서, 요청이 응답도 에러도 없이 그냥 무한정 매달려있는 상황을
// 막으려고 만들었어요 - fetchWithTimeout은 fetch 단계만 지켜주는데, 이건 그 앞뒤 어디든 걸 수 있어요.
function promiseWithTimeout(promise, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label || "요청"}이(가) 너무 오래 걸려서(타임아웃) 중단했어요. 잠시 후 다시 시도해주세요.`));
    }, timeoutMs);
    promise.then(v => {
      clearTimeout(timer);
      resolve(v);
    }, err => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

// 교번앱과 동일한 날짜 계산 방식 (한국 시간 기준)
function koreaTodayStr() {
  const now = new Date();
  const utcTime = now.getTime() + now.getTimezoneOffset() * 60000;
  const kst = new Date(utcTime + 9 * 60 * 60000);
  const y = kst.getFullYear();
  const m = String(kst.getMonth() + 1).padStart(2, "0");
  const d = String(kst.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// 한국 시간 기준 현재 시(0~23) - 자동 백업을 새벽 시간대에 우선 실행하기 위한 용도
function koreaCurrentHour() {
  const now = new Date();
  const utcTime = now.getTime() + now.getTimezoneOffset() * 60000;
  const kst = new Date(utcTime + 9 * 60 * 60000);
  return kst.getHours();
}


// 오늘이 "짝수달 1일"인지 확인 (경산 - 다음 두 달 휴가를 선착순으로 신청받는 날, 순번 조정 가능일)
// ⚠️ TEST_MODE일 때는 실제 날짜와 무관하게 항상 "짝수달 1일"로 간주해서 순번 수정 기능을 바로 테스트할 수 있어요.
// 실제 운영 전환 시 TEST_MODE를 false로 바꾸면 이 우회도 자동으로 꺼져요.
function isEvenMonthFirstDay() {
  if (TEST_MODE) return true;
  const today = koreaTodayStr(); // "YYYY-MM-DD"
  const month = parseInt(today.slice(5, 7), 10);
  const day = parseInt(today.slice(8, 10), 10);
  return day === 1 && month % 2 === 0;
}

// 순번 수정 가능 기간 - 짝수달 1일 ~ 5일 (오늘이 그 기간인지)
// ⚠️ TEST_MODE에서는 항상 true로 간주해요.
const PRIORITY_EDIT_LAST_DAY = 5;
function isEvenMonthPriorityWindow() {
  if (TEST_MODE) return true;
  const today = koreaTodayStr();
  const month = parseInt(today.slice(5, 7), 10);
  const day = parseInt(today.slice(8, 10), 10);
  return month % 2 === 0 && day >= 1 && day <= PRIORITY_EDIT_LAST_DAY;
}
// 이 기록이 "이번 짝수달 1~5일"에 신청한 기록인지 - 그 기록만 5일까지 순번을 고칠 수 있어요
function isCreatedInPriorityWindow_(createdAt) {
  const created = formatEntryDateOnly(createdAt);
  if (!created) return false;
  if (TEST_MODE) return created === koreaTodayStr();
  const today = koreaTodayStr();
  if (created.slice(0, 7) !== today.slice(0, 7)) return false;
  const day = parseInt(created.slice(8, 10), 10);
  return day >= 1 && day <= PRIORITY_EDIT_LAST_DAY;
}

// 짝수달 1일 오전 9시~10시(오픈 직후 - 사람이 몰리고 신청/취소가 폭주하는 딱 그 시간대)인지 확인.
// 이 좁은 창 안에서만 실시간 구독을 잠깐 켜서, 평소엔 안전한 1회 조회 방식을 그대로 유지하면서도
// 정작 실시간 정확도가 제일 중요한 순간엔 자동 반영이 되도록 해요.
// ⚠️ TEST_MODE에서는 항상 true로 간주해서 언제든 테스트해볼 수 있어요.
function isPeakOpeningWindow() {
  if (TEST_MODE) return true;
  if (!isEvenMonthFirstDay()) return false;
  return koreaCurrentHour() === 9;
}
function parseLocalDate_(dateStr) {
  const [y, m, d] = String(dateStr).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}
function diffDays_(a, b) {
  const da = parseLocalDate_(a);
  const db = parseLocalDate_(b);
  da.setHours(0, 0, 0, 0);
  db.setHours(0, 0, 0, 0);
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}
function positiveMod_(n, mod) {
  if (!mod) return 0;
  return (n % mod + mod) % mod;
}

// 교번틀 순서(order) 안에서 baseCode 위치를 찾아 dayOffset만큼 민 코드 반환
function shiftCodeByDays_(order, baseCode, dayOffset) {
  if (!order || !order.length) return baseCode || "";
  const baseIdx = order.findIndex(c => String(c).trim() === String(baseCode).trim());
  if (baseIdx < 0) return baseCode || "";
  return order[positiveMod_(baseIdx + dayOffset, order.length)] || baseCode || "";
}
let GYOBUN_ORDER = {
  ks: [],
  my: []
}; // 달력 교번 계산용
let BASE_DATE = ""; // 달력 교번 계산용 (기준일)

/* ------------------------------------------------------------------ */
/* 교번 변경 예약 (시트는 그대로, 휴가앱 안에서만 날짜 기준으로 자리 교체)      */
/* - 항목: { id, groupId, branch, slotId, oldName, newName, date }       */
/*   "date 이전엔 slotId 자리 주인 = oldName, date부터는 newName"           */
/* - 예약이 있는 자리는 시트 이름과 상관없이 예약이 우선이라, 시트를 언제      */
/*   바꾸든(미리/당일/나중) 휴가앱 결과는 같아요.                            */
/* ------------------------------------------------------------------ */
let ROSTER_CHANGES = [];
let LAST_RAW_EMPLOYEES = []; // 시트에 실제로 적힌 그대로의 명단 (시트 반영 여부 확인용)
// 🚚 다른 소속 명단 (이름만) - 소속 이동 예약에서 "새로 오는 사람" 고르기용
let OTHER_TEAM_PEOPLE = [];
// 소속 이동(자리 주인 바뀜) 예약인지 - 두 사람 맞바꾸기 예약과 구분해요
function isMoveChange_(c) {
  return !!c && c.kind === "move";
}
// 📥 다른 소속(또는 새로)에서 오는 사람 - 적용일 전에 미리 가입해서 적용일 이후 휴가를 신청할 수 있게 명단에 따로 넣어요
// 승인기록이 자리 번호에 묶여 있어서, 적용일 전에는 임시 번호(inId)를 쓰고 적용일이 지나면 자리 번호로 옮겨요
function incomingEmployees_(list, today) {
  const t = today || koreaTodayStr();
  const out = [];
  ROSTER_CHANGES.forEach(c => {
    if (!isMoveChange_(c) || !c.inId || !c.newName || c.date <= t) return;
    if (out.some(o => o.name === c.newName && o.branch === c.branch)) return;
    const slot = (list || []).find(e => e.id === c.slotId);
    out.push({
      id: c.inId,
      name: c.newName,
      branch: c.branch,
      code: "",
      baseCode: slot ? slot.baseCode : c.baseCode || "",
      futureFrom: c.date,
      slotId: c.slotId
    });
  });
  return out;
}
// 소속 이동 예약으로 내가 이 소속에 들어오는 날(inFrom) / 나가는 날(outFrom) - 적용일 전에만
function myMoveInfo_(name, branch, today) {
  const t = today || koreaTodayStr();
  const list = ROSTER_CHANGES.filter(c => isMoveChange_(c) && c.branch === branch && c.date > t);
  const inC = list.find(c => c.inId && c.newName === name);
  const outC = list.find(c => c.oldName === name && !ROSTER_CHANGES.some(x => x.groupId === c.groupId && x.newName === name));
  return {
    inFrom: inC ? inC.date : "",
    outFrom: outC ? outC.date : ""
  };
}
// 이미 다른 소속으로 옮겨 간 사람인지 (적용일이 지난 예약에서 새 자리 없이 나간 사람)
function movedOutDate_(name, branch, today) {
  const t = today || koreaTodayStr();
  const c = ROSTER_CHANGES.find(x => isMoveChange_(x) && x.branch === branch && x.date <= t && x.oldName === name && !ROSTER_CHANGES.some(y => y.groupId === x.groupId && y.newName === name));
  return c ? c.date : "";
}
// 🔄 같은 소속 안에서 내 자리가 바뀌는 예약(맞바꾸기·소속 이동) - 그날부터 새 자리 교번이에요 (지난 30일 ~ 앞으로)
function mySeatMove_(name, branch, today) {
  const t = today || koreaTodayStr();
  const from = shiftDateStr_(t, -30);
  const cands = ROSTER_CHANGES.filter(c => c.branch === branch && c.newName === name && c.date >= from && !c.idOnly).sort((a, b) => b.date.localeCompare(a.date));
  for (const c of cands) {
    const src = ROSTER_CHANGES.find(x => x.groupId === c.groupId && x.oldName === name);
    if (!src || src.slotId === c.slotId) continue;
    const baseOf = x => x.baseCode || ((LAST_RAW_EMPLOYEES || []).find(e => e.id === x.slotId) || {}).baseCode || "";
    return {
      groupId: c.groupId,
      date: c.date,
      fromBase: baseOf(src),
      toBase: baseOf(c)
    };
  }
  return null;
}
// 자리 기준교번으로 그날 교번 계산
function codeOnBase_(branch, baseCode, dateStr) {
  const order = GYOBUN_ORDER[REVERSE_TEAM_MAP[branch]] || [];
  return BASE_DATE && order.length && baseCode ? shiftCodeByDays_(order, baseCode, diffDays_(BASE_DATE, dateStr)) : "";
}
function mdLabel_(dateStr) {
  const [, m, d] = String(dateStr || "").split("-").map(Number);
  return m && d ? `${m}월 ${d}일` : String(dateStr || "");
}
const LS_ROSTER_CHANGES = "roster_changes_cache";
function rosterChangesKey_() {
  return LS_ROSTER_CHANGES + (window.APP_STORAGE_SUFFIX || "");
}
function loadRosterChangesCache_() {
  try {
    const raw = JSON.parse(localStorage.getItem(rosterChangesKey_()) || "null");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}
function setRosterChanges_(items) {
  ROSTER_CHANGES = Array.isArray(items) ? items : [];
  try {
    localStorage.setItem(rosterChangesKey_(), JSON.stringify(ROSTER_CHANGES));
  } catch (_) {}
  window.dispatchEvent(new Event("roster-changes-updated"));
}
// ── 자리 바꾼 사람의 직원번호 정리 ──
// 휴가앱은 사람을 직원번호로 구분해요(승인기록·폰 로그인·휴가 기록). 자리를 바꾸면 번호는 자리를 따라가니,
// 적용일이 되면 그 사람 기록도 새 자리 번호로 옮겨야 해요. 옮긴 예약에는 migratedAt을 찍어둬요.
// 예약 한 묶음(groupId)에서 "누가 어느 번호에서 어느 번호로" 옮기는지
function rosterGroupMoves_(group) {
  return (group || []).map(c => {
    if (!c.newName) return null; // 공란이 되는 자리
    const src = group.find(x => x.oldName === c.newName);
    if (src) return src.slotId !== c.slotId ? {
      name: c.newName,
      branch: c.branch,
      date: c.date,
      from: src.slotId,
      to: c.slotId
    } : null;
    // 🚚 다른 소속에서 오는 사람 - 미리 가입한 임시 번호 → 자리 번호
    return c.inId ? {
      name: c.newName,
      branch: c.branch,
      date: c.date,
      from: c.inId,
      to: c.slotId
    } : null;
  }).filter(Boolean);
}
function rosterGroups_(list) {
  const groups = {};
  (list || []).forEach(c => {
    (groups[c.groupId] = groups[c.groupId] || []).push(c);
  });
  return Object.values(groups);
}
// 정리가 끝난 예약들의 이동 목록 (날짜순)
function migratedMoves_() {
  return rosterGroups_(ROSTER_CHANGES).filter(g => g.every(c => c.migratedAt)).flatMap(rosterGroupMoves_).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
}
// 폰에 저장된 내 번호를, 정리된 자리 변경에 맞춰 지금 번호로
function currentIdAfterMoves_(name, branch, id) {
  let cur = id;
  migratedMoves_().forEach(m => {
    if (m.branch === branch && m.name === name && m.from === cur) cur = m.to;
  });
  return cur;
}
// 내가 예전에 쓰던 번호들 (내 휴가현황에서 자리 바꾸기 전 기록도 보여주려고)
function previousIdsOf_(name, branch, id) {
  const ids = [];
  let cur = id;
  migratedMoves_().reverse().forEach(m => {
    if (m.branch === branch && m.name === name && m.to === cur) {
      ids.push(m.from);
      cur = m.from;
    }
  });
  return ids;
}
// 🔁 경산 야간대기 이름 통일 (대4 → 대6, 대4~ → 대6~)
const KS_DIA_ALIAS_ = {
  "대4": "대6",
  "대4~": "대6~"
};
function ksDiaAlias_(v) {
  return typeof v === "string" && KS_DIA_ALIAS_[v.trim()] ? KS_DIA_ALIAS_[v.trim()] : v;
}
// 글자가 정확히 "대4"/"대4~"인 값·칸 이름만 바꿔요 (이름·메모 속 글자는 안 건드려요). 날짜 같은 특수 값은 그대로 둬요.
function ksDiaAliasDeep_(v) {
  if (typeof v === "string") return ksDiaAlias_(v);
  if (Array.isArray(v)) return v.map(ksDiaAliasDeep_);
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    const o = {};
    Object.keys(v).forEach(k => {
      o[ksDiaAlias_(k)] = ksDiaAliasDeep_(v[k]);
    });
    return o;
  }
  return v;
}
// 경산 기록 전체(지난 기록 포함 - 휴가·휴충당·충당 현황)에 남아 있는 대4/대4~를 대6/대6~으로 한 번에 바꿔요.
// 슈퍼관리자가 앱을 켤 때 딱 한 번 자동으로 실행되고, 끝나면 충당 설정 문서에 dia46Done 표시를 남겨요. 여러 번 돌아도 안전해요.
async function migrateKsDia46_() {
  const branch = "경산";
  const today = "0000-00-00"; // 날짜 제한 없이 전부
  const nowYm = koreaTodayStr().slice(0, 7);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const res = {
    vac: 0,
    hyu: 0,
    fill: 0
  };
  // 1) 휴가 기록 - 바뀌는 날짜만 그날 문서를 다시 써요
  const vac = (await window.VacationDayAPI.getByRange("2000-01-01", "9999-12-31", branch)) || [];
  const byDate = {};
  vac.forEach(r => {
    (byDate[r.date] = byDate[r.date] || []).push(r);
  });
  const rewrite = {};
  Object.entries(byDate).forEach(([date, list]) => {
    let changed = false;
    const entries = {};
    list.forEach(r => {
      const {
        id,
        ...rest
      } = r;
      const next = ksDiaAliasDeep_(rest);
      if (!same(next, rest)) {
        changed = true;
        res.vac++;
      }
      entries[id] = next;
    });
    if (changed) rewrite[date] = entries;
  });
  if (Object.keys(rewrite).length) await window.VacationDayAPI.bulkSetDays(branch, rewrite);
  // 2) 휴충당 - 바뀌는 칸만 고쳐요
  if (window.HyuchungdangAPI && window.HyuchungdangAPI.listAllForBranch) {
    const hyu = ((await window.HyuchungdangAPI.listAllForBranch(branch)) || []).filter(r => (r.date || "") >= today);
    for (const r of hyu) {
      const fields = {};
      Object.keys(r).forEach(k => {
        if (k === "id") return;
        const nv = ksDiaAliasDeep_(r[k]);
        if (!same(nv, r[k])) fields[k] = nv;
      });
      if (Object.keys(fields).length) {
        await window.HyuchungdangAPI.update(r.id, fields);
        res.hyu++;
      }
    }
  }
  // 3) 충당 현황 - 1년 전부터 두 달 뒤까지 (충당 현황은 그보다 오래된 기록이 없어요)
  if (window.FillAPI) {
    for (let i = -12; i <= 2; i++) {
      const ym = addMonthsYm_(nowYm, i);
      const days = (await window.FillAPI.getMonth(branch, ym)) || {};
      for (const [date, data] of Object.entries(days)) {
        if (date < today) continue;
        const next = ksDiaAliasDeep_(data);
        if (!same(next, data)) {
          await window.FillAPI.saveDay(branch, date, next);
          res.fill++;
        }
      }
    }
  }
  return res;
}
function addMonthsYm_(ym, n) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
// 예약 한 묶음을 실제로 옮겨요 - 승인기록, 휴가 기록·휴충당·명절 응모(적용일 이후 날짜만)
// 이름까지 맞는 기록만 옮겨서, 두 번 실행돼도 안전해요.
async function migrateRosterGroup_(group) {
  const moves = rosterGroupMoves_(group);
  // 🚚 새 자리 없이 나가는 사람(다른 소속으로) - 그 자리의 승인기록을 지워서 새 주인이 가입할 수 있게 해요
  const leavers = (group || []).filter(c => isMoveChange_(c) && c.oldName && !group.some(x => x.newName === c.oldName)).map(c => ({
    name: c.oldName,
    slot: c.slotId
  }));
  if (!moves.length && !leavers.length) return [];
  const branch = group[0].branch;
  const D = group[0].date;
  const owns = (m, r) => r && r.employeeId === m.from && r.name === m.name;

  // 1) 먼저 전부 읽어요 (서로 맞바꾸는 경우라 쓰기 전에 읽어둬야 해요)
  const ids = [...new Set([...moves.flatMap(m => [m.from, m.to]), ...leavers.map(l => l.slot)])];
  const appr = {};
  await Promise.all(ids.map(id => window.ApprovalAPI.getStatus(id).then(d => {
    appr[id] = d;
  })));
  const vac = await window.VacationDayAPI.getByRange(D, "9999-12-31", branch);
  // 🚚 나가는 사람의 적용일 이후 기록 (휴가·휴충당) - 이 소속 근무가 아니니 자동으로 지워요
  const leaverOwns = r => r && (r.date || "") >= D && leavers.some(l => r.employeeId === l.slot && r.name === l.name);
  // (소속+날짜 범위 조회는 색인이 필요해서, 소속 전체를 읽고 날짜는 여기서 걸러요)
  const hyu = window.HyuchungdangAPI && window.HyuchungdangAPI.listAllForBranch ? ((await window.HyuchungdangAPI.listAllForBranch(branch)) || []).filter(r => (r.date || "") >= D) : [];
  const lot = [];
  if (window.LotteryAPI && window.LotteryAPI.listMyEntries) {
    for (const m of moves) {
      const list = await window.LotteryAPI.listMyEntries(m.from);
      (list || []).forEach(e => {
        if (owns(m, e) && e.date >= D) lot.push({
          id: e.id,
          to: m.to
        });
      });
    }
  }

  // 2) 승인기록 - 지울 번호 먼저 지우고, 새 번호로 다시 써요 (PIN은 다음 로그인 때 자동으로 다시 채워져요)
  const writes = moves.filter(m => appr[m.from] && appr[m.from].name === m.name && !(appr[m.to] && appr[m.to].name === m.name));
  const targets = new Set(writes.map(m => m.to));
  const toDelete = new Set(targets);
  moves.forEach(m => {
    if (appr[m.from] && appr[m.from].name === m.name && !targets.has(m.from)) toDelete.add(m.from);
  });
  leavers.forEach(l => {
    if (appr[l.slot] && appr[l.slot].name === l.name) toDelete.add(l.slot);
  });
  for (const id of toDelete) await window.ApprovalAPI.reset(id);
  for (const m of writes) {
    const d = appr[m.from];
    await window.ApprovalAPI.request({
      id: m.to,
      name: m.name,
      branch: d.branch || branch
    });
    if (d.status && d.status !== "pending") await window.ApprovalAPI.setStatus(m.to, d.status);
  }

  // 3) 휴가 기록 - 바뀌는 날짜만 그날 문서를 통째로 다시 써요 (기록 번호도 새 번호로)
  const byDate = {};
  vac.forEach(r => {
    (byDate[r.date] = byDate[r.date] || []).push(r);
  });
  const rewrite = {};
  Object.entries(byDate).forEach(([date, list]) => {
    if (!list.some(r => moves.some(m => owns(m, r)) || leaverOwns(r))) return;
    const entries = {};
    const keep = [];
    const moved = [];
    list.forEach(r => {
      if (leaverOwns(r)) return; // 🚚 나간 사람 휴가는 빼고 다시 써요 (= 삭제)
      (moves.some(m => owns(m, r)) ? moved : keep).push(r);
    });
    keep.forEach(r => {
      const {
        id,
        ...rest
      } = r;
      entries[id] = rest;
    });
    moved.forEach(r => {
      const m = moves.find(x => owns(x, r));
      const {
        id,
        ...rest
      } = r;
      const newKey = id === `${m.from}_${date}` ? `${m.to}_${date}` : id;
      entries[entries[newKey] ? id : newKey] = {
        ...rest,
        employeeId: m.to
      };
    });
    rewrite[date] = entries;
  });
  if (Object.keys(rewrite).length) await window.VacationDayAPI.bulkSetDays(branch, rewrite);

  // 4) 휴충당·명절 응모 - 번호만 바꿔요 (나간 사람의 적용일 이후 휴충당은 지워요)
  for (const r of hyu || []) {
    if (leaverOwns(r)) {
      await window.HyuchungdangAPI.remove(r.id);
      continue;
    }
    const m = moves.find(x => owns(x, r));
    if (m) await window.HyuchungdangAPI.update(r.id, {
      employeeId: m.to
    });
  }
  for (const e of lot) await window.LotteryAPI.updateEntry(e.id, {
    employeeId: e.to
  });
  return moves;
}
// 적용일이 지났는데 아직 안 옮긴 예약을 전부 옮겨요 (관리자·운용이 앱을 켤 때 자동 실행)
let ROSTER_MIGRATING_ = false;
// 🆕 예약이 지워진 옛날 자리 변경 - 지금 명단(시트)과 승인기록을 비교해서, 두 사람이 서로 자리를 맞바꿨는데
// 승인기록이 예전 번호에 남아 있는 경우를 찾아요. (적용일을 모르니 오늘 이후 기록만 옮기고,
// 지난 기록은 내 휴가현황에서 이름으로 같이 보여줘요) 표시용 이름 계산에는 쓰지 않도록 idOnly로 남겨요.
async function findSheetSwapGroups_(branch, employees) {
  if (!employees || !employees.length) return [];
  const [approved, pending] = await Promise.all([window.ApprovalAPI.listApproved(), window.ApprovalAPI.listPending()]);
  const docs = [...(approved || []), ...(pending || [])].filter(d => d.branch === branch && d.name);
  const today = koreaTodayStr();
  const handled = new Set();
  const groups = [];
  docs.forEach(d => {
    if (handled.has(d.id)) return;
    const seat = employees.find(e => e.name === d.name && e.branch === branch);
    if (!seat || seat.id === d.id) return;
    const occ = employees.find(e => e.id === d.id && e.branch === branch);
    if (!occ || occ.name === d.name) return;
    const occDoc = docs.find(x => x.name === occ.name);
    if (occDoc && occDoc.id !== seat.id) return; // 서로 맞바꾼 게 아니면(3명 이상 등) 건너뛰어요
    handled.add(d.id);
    if (occDoc) handled.add(occDoc.id);
    const gid = `rc_auto_${Date.now()}_${groups.length}`;
    const base = {
      groupId: gid,
      branch,
      date: today,
      idOnly: true,
      createdBy: "자동 정리",
      createdAt: Date.now()
    };
    groups.push([{
      ...base,
      id: gid + "_a",
      slotId: seat.id,
      oldName: occ.name,
      newName: d.name
    }, {
      ...base,
      id: gid + "_b",
      slotId: d.id,
      oldName: d.name,
      newName: occ.name
    }]);
  });
  return groups;
}
async function migrateDueRosterChanges_(branch, employees) {
  if (ROSTER_MIGRATING_ || !window.SystemAPI || !window.SystemAPI.getRosterChanges) return [];
  ROSTER_MIGRATING_ = true;
  try {
    const today = koreaTodayStr();
    const latest = (await window.SystemAPI.getRosterChanges()) || [];
    const due = rosterGroups_(latest).filter(g => g[0].branch === branch && g[0].date <= today && !g.every(c => c.migratedAt));
    const done = [];
    // 예약이 남아 있는 건 예약대로 먼저 정리하고, 그다음 예약 없이 남은 어긋난 번호를 시트 기준으로 찾아요
    const finish = async () => {
      // 📉 승인기록 전체를 읽는 점검이라 기기마다 하루 한 번만 해요 (자리 바꿈은 자주 없어요)
      const swapKey = "roster_sheetswap_day_" + branch + (window.APP_STORAGE_SUFFIX || "");
      try {
        if (localStorage.getItem(swapKey) === today) return;
      } catch (_) {}
      const sheetGroups = await findSheetSwapGroups_(branch, employees);
      try {
        localStorage.setItem(swapKey, today);
      } catch (_) {}
      if (!sheetGroups.length) return;
      for (const g of sheetGroups) done.push(...(await migrateRosterGroup_(g)));
      const now = Date.now();
      const fresh2 = (await window.SystemAPI.getRosterChanges()) || [];
      const next2 = [...fresh2, ...sheetGroups.flat().map(c => ({
        ...c,
        migratedAt: now
      }))];
      await window.SystemAPI.saveRosterChanges(next2);
      setRosterChanges_(next2);
    };
    if (!due.length) {
      setRosterChanges_(latest);
      await finish();
      return done;
    }
    for (const g of due) {
      const moves = await migrateRosterGroup_(g);
      done.push(...moves);
    }
    const dueIds = new Set(due.map(g => g[0].groupId));
    // 다른 기기가 그 사이 예약을 바꿨을 수 있어서, 최신본을 다시 받아 표시만 찍어요
    const fresh = (await window.SystemAPI.getRosterChanges()) || [];
    const next = fresh.map(c => dueIds.has(c.groupId) && !c.migratedAt ? {
      ...c,
      migratedAt: Date.now()
    } : c);
    await window.SystemAPI.saveRosterChanges(next);
    setRosterChanges_(next);
    await finish();
    return done;
  } finally {
    ROSTER_MIGRATING_ = false;
  }
}

// 특정 자리(slotId)의 그 날짜 주인 이름 - 예약이 없으면 시트 이름 그대로
function slotOwnerOnDate_(slotId, branch, sheetName, dateStr) {
  const list = ROSTER_CHANGES.filter(c => c.slotId === slotId && c.branch === branch && !c.idOnly).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  if (!list.length) return sheetName;
  let owner = list[0].oldName;
  for (const c of list) {
    if (c.date <= dateStr) owner = c.newName;else break;
  }
  return owner;
}
// 그 날짜 기준으로 이름을 바꿔 끼운 명단 (id·baseCode·code는 자리 기준이라 그대로)
function employeesOnDate_(list, dateStr) {
  if (!ROSTER_CHANGES.length || !list || !list.length) return list || [];
  const out = list.map(e => {
    const owner = slotOwnerOnDate_(e.id, e.branch, e.name, dateStr);
    // 🚚 소속 이동 예약으로 그날 공란이 된 자리는 빼요
    return owner === e.name ? e : owner ? {
      ...e,
      name: owner
    } : null;
  }).filter(Boolean);
  // 🚚 시트에서 이미 빈칸으로 바꾼 자리도 적용일 전에는 예약대로 원래 주인을 살려요 (시트를 미리 바꿔도 괜찮게)
  const seen = new Set(list.map(e => e.id));
  const branches = new Set(list.map(e => e.branch));
  const extra = {};
  ROSTER_CHANGES.forEach(c => {
    if (isMoveChange_(c) && c.baseCode && !seen.has(c.slotId) && branches.has(c.branch)) extra[c.slotId] = c;
  });
  Object.values(extra).forEach(c => {
    const owner = slotOwnerOnDate_(c.slotId, c.branch, "", dateStr);
    if (!owner) return;
    const order = GYOBUN_ORDER[REVERSE_TEAM_MAP[c.branch]] || [];
    out.push({
      id: c.slotId,
      name: owner,
      branch: c.branch,
      code: BASE_DATE && order.length ? shiftCodeByDays_(order, c.baseCode, diffDays_(BASE_DATE, koreaTodayStr())) : "",
      baseCode: c.baseCode
    });
  });
  return out;
}
// 그 날짜에 이 사람이 앉아 있는 자리의 기준교번 (예약 없으면 fallback 그대로)
function baseCodeForPersonOnDate_(list, name, branch, dateStr, fallback) {
  if (!ROSTER_CHANGES.some(c => c.branch === branch)) return fallback;
  const emp = employeesOnDate_(list, dateStr).find(e => e.name === name && e.branch === branch);
  return emp ? emp.baseCode : fallback;
}

const LS_EMPLOYEES_CACHE = "gyeongsan_employees_cache";

// 직전에 성공적으로 받아온 직원/교번 데이터를 저장해둬요 - 다음에 앱을 켰을 때
// 네트워크 응답을 기다리지 않고 일단 이걸로 즉시 화면을 채우고, 최신 데이터는 뒤에서 조용히 갱신해요.
function saveEmployeesCache(list) {
  try {
    localStorage.setItem(LS_EMPLOYEES_CACHE, JSON.stringify({
      employees: list,
      gyobunOrder: GYOBUN_ORDER,
      baseDate: BASE_DATE,
      savedAt: Date.now()
    }));
  } catch (_) {}
}
function loadEmployeesCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_EMPLOYEES_CACHE) || "null");
    if (!raw || !Array.isArray(raw.employees) || !raw.employees.length) return null;
    return raw;
  } catch {
    return null;
  }
}

// 캐시에 저장된 기준일 기준 코드를, "오늘" 기준으로 다시 밀어서 계산해요.
// (캐시가 며칠 전에 저장된 거라도, baseCode+교번틀만 있으면 오늘자 코드를 정확히 다시 계산할 수 있어요)
function recomputeTodayCodesFromCache(cache) {
  const gyobunOrder = cache.gyobunOrder || {
    ks: [],
    my: []
  };
  const baseDate = cache.baseDate || "";
  const today = koreaTodayStr();
  const dayOffset = baseDate ? diffDays_(baseDate, today) : 0;
  return (cache.employees || []).map(e => {
    const teamKey = REVERSE_TEAM_MAP[e.branch];
    const order = (gyobunOrder[teamKey] || []).map(c => teamKey === "ks" ? ksDiaAlias_(c) : c);
    return {
      ...e,
      code: shiftCodeByDays_(order, teamKey === "ks" ? ksDiaAlias_(e.baseCode) : e.baseCode, dayOffset)
    };
  });
}
function fetchEmployees() {
  return Promise.all([jsonpRequest(GAS_URL, {
    mode: "roster"
  }), jsonpRequest(GAS_URL, {
    mode: "gyobunOrder"
  })]).then(([rosterRes, orderRes]) => {
    if (!rosterRes || !rosterRes.ok) {
      throw new Error(rosterRes && rosterRes.error || "직원 데이터를 불러오지 못했어요");
    }
    if (!orderRes || !orderRes.ok) {
      throw new Error(orderRes && orderRes.error || "교번틀 데이터를 불러오지 못했어요");
    }
    // 경산 야간대기는 "대6"으로 통일 - 스프레드시트에 예전 이름 "대4"가 남아 있어도 대6으로 읽어요
    orderRes.ks = (orderRes.ks || []).map(ksDiaAlias_);
    (rosterRes.rows || []).forEach(r => {
      if (r.team === "ks") r.gyobun = ksDiaAlias_(r.gyobun);
    });
    GYOBUN_ORDER = {
      ks: orderRes.ks || [],
      my: orderRes.my || []
    };
    BASE_DATE = rosterRes.baseDate || orderRes.baseDate || "";
    const today = koreaTodayStr();
    const dayOffset = BASE_DATE ? diffDays_(BASE_DATE, today) : 0;
    OTHER_TEAM_PEOPLE = (rosterRes.rows || []).filter(r => r.team !== "ks" && r.name).map(r => ({
      name: r.name,
      branch: TEAM_MAP[r.team] || r.team
    }));
    const list = rosterRes.rows.filter(r => r.team === "ks").map(r => {
      const order = orderRes[r.team] || [];
      const todayCode = shiftCodeByDays_(order, r.gyobun, dayOffset);
      return {
        id: r.employeeId || `${r.team}-${r.gyobun}-${r.name}`,
        name: r.name,
        branch: TEAM_MAP[r.team],
        code: todayCode,
        // 오늘 기준 실제 교번
        baseCode: r.gyobun // 기준일(4/1) 원본 (참고용)
      };
    });
    saveEmployeesCache(list);
    return list;
  });
}

// 네트워크 순간 오류 등으로 직원 데이터 로드가 실패하면, 조용히 포기하지 않고 몇 번 더 재시도해요.
function fetchEmployeesWithRetry(retries = 3, delayMs = 700) {
  return fetchEmployees().catch(err => {
    if (retries <= 0) throw err;
    console.warn(`직원 데이터 로드 실패, ${delayMs}ms 후 재시도 (남은 재시도: ${retries})`, err);
    return new Promise(resolve => setTimeout(resolve, delayMs)).then(() => fetchEmployeesWithRetry(retries - 1, delayMs));
  });
}

/* ------------------------------------------------------------------ */
/* 👆 지문·얼굴 인식으로 잠금 해제 (WebAuthn) - 이 기기에만 저장, Firestore 사용 없음      */
/*  생체인식은 "이 폰에 저장된 PIN을 대신 넣어주는" 편의 기능이에요. 승인·한 기기 규칙은 그대로.   */
/*  PIN이 바뀌면(재설정 등) 자동으로 꺼져요 - PIN 변경 메뉴로 바꾼 경우만 이어서 써요.            */
/* ------------------------------------------------------------------ */
const BIO_KEY_ = id => "vac_bio_" + (window.APP_STORAGE_SUFFIX || "") + "_" + id;
const BIO_ASKED_KEY_ = id => "vac_bio_asked_" + (window.APP_STORAGE_SUFFIX || "") + "_" + id;
const bioPinTag_ = (id, pin) => {
  let h = 5381;
  const t = String(id) + "|" + String(pin);
  for (let i = 0; i < t.length; i++) h = (h * 33 ^ t.charCodeAt(i)) >>> 0;
  return h.toString(36);
};
const bioB64_ = buf => btoa(String.fromCharCode.apply(null, Array.from(new Uint8Array(buf))));
const bioUnB64_ = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));
const bioRand_ = () => {
  const a = new Uint8Array(32);
  crypto.getRandomValues(a);
  return a;
};
function bioSupported_() {
  try {
    if (!window.PublicKeyCredential || !navigator.credentials || !PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable) return Promise.resolve(false);
    return PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false);
  } catch (e) {
    return Promise.resolve(false);
  }
}
function bioGet_(id) {
  try {
    return JSON.parse(localStorage.getItem(BIO_KEY_(id)) || "null");
  } catch (e) {
    return null;
  }
}
// 켜져 있고, 등록할 때 PIN과 지금 PIN이 같을 때만 써요
function bioEnabledFor_(auth) {
  const b = auth && auth.id ? bioGet_(auth.id) : null;
  return !!(b && b.credId && b.tag === bioPinTag_(auth.id, auth.pin));
}
function bioOff_(id) {
  try {
    localStorage.removeItem(BIO_KEY_(id));
  } catch (e) {}
}
function bioRetag_(id, pin) {
  const b = bioGet_(id);
  if (!b) return;
  try {
    localStorage.setItem(BIO_KEY_(id), JSON.stringify({
      ...b,
      tag: bioPinTag_(id, pin)
    }));
  } catch (e) {}
}
function bioRegister_(auth) {
  const uid = new TextEncoder().encode(String(auth.id) + (window.APP_STORAGE_SUFFIX || "")).slice(0, 64);
  return navigator.credentials.create({
    publicKey: {
      challenge: bioRand_(),
      rp: {
        name: "D휴가"
      },
      user: {
        id: uid,
        name: auth.name || String(auth.id),
        displayName: auth.name || String(auth.id)
      },
      pubKeyCredParams: [{
        type: "public-key",
        alg: -7
      }, {
        type: "public-key",
        alg: -257
      }],
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        userVerification: "required",
        residentKey: "discouraged"
      },
      timeout: 60000,
      attestation: "none"
    }
  }).then(cred => {
    if (!cred) throw new Error("등록이 취소됐어요");
    localStorage.setItem(BIO_KEY_(auth.id), JSON.stringify({
      credId: bioB64_(cred.rawId),
      tag: bioPinTag_(auth.id, auth.pin),
      at: new Date().toISOString()
    }));
    return true;
  });
}
function bioVerify_(auth) {
  const b = bioGet_(auth.id);
  if (!b || !b.credId) return Promise.reject(new Error("no-bio"));
  return navigator.credentials.get({
    publicKey: {
      challenge: bioRand_(),
      allowCredentials: [{
        type: "public-key",
        id: bioUnB64_(b.credId),
        transports: ["internal"]
      }],
      userVerification: "required",
      timeout: 60000
    }
  }).then(a => {
    if (!a) throw new Error("cancel");
    return true;
  });
}
// 👆 내 휴가현황 아래 - 지문으로 잠금 해제 켜기/끄기 (지원하는 폰에서만 보여요)
function BioToggleBox({
  auth
}) {
  const [ok, setOk] = useState(false);
  const [on, setOn] = useState(() => bioEnabledFor_(auth));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    bioSupported_().then(setOk);
  }, []);
  if (!ok || !auth || !auth.id || !auth.pin) return null;
  const toggle = () => {
    if (busy) return;
    if (on) {
      bioOff_(auth.id);
      setOn(false);
      return;
    }
    setBusy(true);
    bioRegister_(auth).then(() => setOn(true)).catch(() => alert("지문 등록을 못 했어요. 다시 시도해주세요.")).finally(() => setBusy(false));
  };
  return /*#__PURE__*/React.createElement("div", {
    onClick: toggle,
    style: {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      marginTop: "12px",
      padding: "12px 14px",
      border: "1px solid #e0e0e0",
      borderRadius: "12px",
      background: "#fff",
      cursor: "pointer"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: "15px",
      fontWeight: 700,
      color: "#333"
    }
  }, "👆 지문으로 잠금 해제", /*#__PURE__*/React.createElement("span", {
    style: {
      display: "block",
      fontSize: "12px",
      fontWeight: 400,
      color: "#888",
      marginTop: "2px"
    }
  }, busy ? "등록 중..." : "이 폰에서만 써요 · PIN은 그대로 있어요")), /*#__PURE__*/React.createElement("span", {
    style: {
      width: "44px",
      height: "24px",
      borderRadius: "12px",
      background: on ? "#1E88E5" : "#ccc",
      position: "relative",
      flexShrink: 0,
      transition: "background .2s"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      position: "absolute",
      top: "3px",
      left: on ? "23px" : "3px",
      width: "18px",
      height: "18px",
      borderRadius: "50%",
      background: "#fff",
      transition: "left .2s"
    }
  })));
}
/* ------------------------------------------------------------------ */
/* 로컬 저장소 헬퍼 (PIN은 기기에만 저장)                                */
/* ------------------------------------------------------------------ */
const STORAGE_KEY = "vacation_auth" + (window.APP_STORAGE_SUFFIX || "");

// 🆕 한 사람 한 기기 (기관사만) - 이 브라우저의 고유 번호. 로그인할 때 서버 승인기록에 "지금 쓰는 기기"로 적어두고,
// 다른 기기 번호가 적혀 있으면 "다른 기기에서 사용 중" 안내 후 이 기기로 넘겨받을지 물어봐요.
const DEVICE_ID_KEY = "vacation_device_id" + (window.APP_STORAGE_SUFFIX || "");
function getDeviceId_() {
  try {
    let v = localStorage.getItem(DEVICE_ID_KEY);
    if (!v) {
      v = "d_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(DEVICE_ID_KEY, v);
    }
    return v;
  } catch (e) {
    return "";
  }
}
// 운용·관리자는 공용 PC·개인 폰을 같이 쓰니 여러 기기 허용, 기관사만 한 기기
function isSingleDeviceUser_(user, managers) {
  return !!user && !(isAdminUser(user) || isSuperAdminUser(user) || isMidManagerUser(user, managers));
}
// 이 기기를 "지금 쓰는 기기"로 정해요. 다른 기기에서 쓰고 있으면 물어보고, 취소하면 false
function claimDevice_(user, approvalData, managers) {
  if (TEST_MODE || !isSingleDeviceUser_(user, managers)) return Promise.resolve(true);
  const me = getDeviceId_();
  if (!me || !window.AuthAPI || !window.AuthAPI.setActiveDevice) return Promise.resolve(true);
  const current = approvalData && approvalData.activeDevice;
  if (current === me) return Promise.resolve(true);
  if (current && !confirm(`${user.name}님은 다른 기기에서 로그인되어 있어요.\n이 기기에서 계속 사용할까요?\n\n확인을 누르면 다른 기기는 로그아웃돼요.\n(한 사람은 한 기기에서만 사용할 수 있어요)`)) return Promise.resolve(false);
  return waitForFirestore().then(() => window.AuthAPI.setActiveDevice(user.id, me)).then(() => true).catch(err => {
    console.error("기기 등록 실패:", err);
    return true;
  });
}
// 🆕 PIN 틀림 횟수 제한 - 5번 틀리면 10분 동안 못 넣어요 (아무 번호나 계속 넣어보는 것 막기)
// 이 기기 기준 기록 + 새 기기 로그인은 서버(승인 기록)에도 같이 기록해서, 다른 기기로 옮겨가며 시도해도 막혀요.
const PIN_LOCK_MAX = 5;
const PIN_LOCK_MS = 10 * 60 * 1000;
function pinLockKey_(id) {
  return "pin_lock_" + id + (window.APP_STORAGE_SUFFIX || "");
}
function getPinLock_(id) {
  try {
    const v = JSON.parse(localStorage.getItem(pinLockKey_(id)) || "null");
    return v && typeof v === "object" ? v : {
      count: 0,
      until: 0
    };
  } catch (e) {
    return {
      count: 0,
      until: 0
    };
  }
}
// 잠겨 있으면 남은 분, 아니면 0
function pinLockLeftMin_(lock) {
  const until = lock && lock.until || 0;
  return until > Date.now() ? Math.ceil((until - Date.now()) / 60000) : 0;
}
function pinLockedText_(min) {
  return `PIN을 ${PIN_LOCK_MAX}번 틀려서 잠겼어요. ${min}분 뒤에 다시 시도해주세요.`;
}
// 틀린 횟수 하나 올리기 → 새 잠금 상태 돌려줘요
function nextPinLock_(lock) {
  const prev = lock && !(lock.until && lock.until <= Date.now()) ? lock.count || 0 : 0;
  const count = prev + 1;
  if (count >= PIN_LOCK_MAX) return {
    count: 0,
    until: Date.now() + PIN_LOCK_MS
  };
  return {
    count,
    until: 0
  };
}
function pinFailText_(lock) {
  const min = pinLockLeftMin_(lock);
  if (min) return pinLockedText_(min);
  return `PIN이 일치하지 않아요 (${PIN_LOCK_MAX - (lock.count || 0)}번 더 틀리면 10분 동안 잠겨요)`;
}
function recordPinFailLocal_(id) {
  const next = nextPinLock_(getPinLock_(id));
  try {
    localStorage.setItem(pinLockKey_(id), JSON.stringify(next));
  } catch (e) {}
  return next;
}
function clearPinLockLocal_(id) {
  try {
    localStorage.removeItem(pinLockKey_(id));
  } catch (e) {}
}
function saveLocalAuth(list) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}
function loadLocalAuth() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* 자주 안 바뀌는 목록(운용 명단 등) 캐싱 헬퍼 - 무료 읽기 한도 절약용         */
/* 경산/문양(테스트)은 APP_STORAGE_SUFFIX로 캐시 저장소가 자동 분리돼요.       */
/* ------------------------------------------------------------------ */
function loadCachedList(cacheKey, ttlMs, fetcher, forceRefresh) {
  const fullKey = cacheKey + (window.APP_STORAGE_SUFFIX || "");
  if (!forceRefresh) {
    try {
      const raw = localStorage.getItem(fullKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Date.now() - parsed.savedAt < ttlMs) {
          return Promise.resolve(parsed.data);
        }
      }
    } catch {
      // 캐시가 깨져 있으면 그냥 새로 불러와요
    }
  }
  return fetcher().then(data => {
    try {
      localStorage.setItem(fullKey, JSON.stringify({
        savedAt: Date.now(),
        data
      }));
    } catch {
      // 저장 공간이 꽉 찼거나 하면 캐싱만 실패 - 기능엔 지장 없음
    }
    return data;
  });
}
function invalidateCachedList(cacheKey) {
  const fullKey = cacheKey + (window.APP_STORAGE_SUFFIX || "");
  localStorage.removeItem(fullKey);
}
const MANAGER_CACHE_KEY = "vacation_managers_cache";
// 운용 명단은 로그인 권한 판단에도 쓰여서(새로 등록된 운용자가 바로 로그인해야 할 수 있음)
// 너무 길게 캐싱하면 안 돼요. 5분 정도면 짧은 시간 안에 여러 명이 몰려 접속할 때의
// 중복 읽기는 웬만큼 줄이면서, 신규 등록자가 오래 기다리는 일은 거의 없게 해줘요.
const MANAGER_CACHE_TTL_MS = 5 * 60 * 1000; // 5분

const LOTTERY_EVENTS_CACHE_KEY = "vacation_lottery_events_cache";
// 명절추첨 이벤트는 1년에 몇 번(설날/추석)만 생기고 그마저도 자주 안 바뀌어서,
// 운용 명단보다 훨씬 길게(30분) 캐싱해도 안전해요. 로그인할 때마다 매번 전체 이벤트
// 컬렉션을 읽는 대신, 하루 중 여러 번 접속해도 30분에 한 번만 실제로 읽으면 돼요.
const LOTTERY_EVENTS_CACHE_TTL_MS = 30 * 60 * 1000; // 30분

// 🆕 PIN을 그대로 서버에 저장하지 않고, "직원ID+PIN"을 변형(해시)한 값만 저장해요.
// 이러면 Firestore를 누가 열어봐도 진짜 PIN 자체는 알 수 없고, 같은 PIN이어도 사람마다
// 다른 값으로 저장돼요 (직원ID가 "소금" 역할). 로그인할 때도 이 변형값끼리만 비교해요.
async function hashPin(id, pin) {
  const enc = new TextEncoder();
  const data = enc.encode(`${id}:${pin}`);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, "0")).join("");
}

/* ------------------------------------------------------------------ */
/* 공통 스타일                                                          */
/* ------------------------------------------------------------------ */
const LOGIN_BG_ = "url(\"data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 120 120%22%3E%3Ccircle cx=%2260%22 cy=%2260%22 r=%2234%22 fill=%22%23FFC107%22 opacity=%22.2%22/%3E%3C/svg%3E\") right 8% top 6% / 34% auto no-repeat, url(\"data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 400 230%22%3E%3Cg opacity=%22.24%22%3E%3Cpath d=%22M0 120 Q50 105 100 120 T200 120 T300 120 T400 120 V230 H0Z%22 fill=%22%234FC3F7%22/%3E%3Cpath d=%22M0 145 Q50 132 100 145 T200 145 T300 145 T400 145 V230 H0Z%22 fill=%22%2381D4FA%22/%3E%3Crect y=%22180%22 width=%22400%22 height=%2250%22 fill=%22%23FFE0B2%22/%3E%3Cpath d=%22M0 180 Q100 172 200 180 T400 180%22 fill=%22%23FFE0B2%22/%3E%3C/g%3E%3Cg opacity=%22.26%22 transform=%22translate%28268 108%29%22%3E%3Crect x=%220%22 y=%2222%22 width=%2252%22 height=%2244%22 rx=%228%22 fill=%22%23FF7043%22/%3E%3Crect x=%2217%22 y=%2210%22 width=%2218%22 height=%2214%22 rx=%224%22 fill=%22none%22 stroke=%22%235D4037%22 stroke-width=%224%22/%3E%3Crect x=%220%22 y=%2238%22 width=%2252%22 height=%225%22 fill=%22%23BF360C%22/%3E%3Ccircle cx=%2210%22 cy=%2270%22 r=%224%22 fill=%22%23424242%22/%3E%3Ccircle cx=%2242%22 cy=%2270%22 r=%224%22 fill=%22%23424242%22/%3E%3Cline x1=%2278%22 y1=%2276%22 x2=%2278%22 y2=%2218%22 stroke=%22%236D4C41%22 stroke-width=%223.5%22 stroke-linecap=%22round%22/%3E%3Cpath d=%22M52 24 Q78 -8 104 24 Q91 17 78 24 Q65 17 52 24Z%22 fill=%22%23EC407A%22/%3E%3C/g%3E%3Cg opacity=%22.22%22%3E%3Cpath d=%22M40 40 q9-9 18 0 q9-9 18 0%22 stroke=%22%234FC3F7%22 stroke-width=%223%22 fill=%22none%22 stroke-linecap=%22round%22/%3E%3Cpath d=%22M110 22 q6-6 12 0 q6-6 12 0%22 stroke=%22%234FC3F7%22 stroke-width=%222.5%22 fill=%22none%22 stroke-linecap=%22round%22/%3E%3C/g%3E%3C/svg%3E\") center bottom / 100% auto no-repeat, linear-gradient(180deg, #EAF6FD 0%, #F7F4EE 55%, #FFF4E3 100%)";
const styles = {
  screen: {
    minHeight: "100vh",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    padding: "24px",
    boxSizing: "border-box",
    // 🏖️ 첫 화면(이름 선택·PIN·승인 대기) 연한 휴가 배경 - 앱 코드 안에 그린 그림이라 파일·읽기 사용량 없음
    background: LOGIN_BG_
  },
  title: {
    fontSize: "22px",
    fontWeight: 800,
    marginBottom: "24px",
    color: "#1b3a5c",
    textAlign: "center",
    letterSpacing: "-0.3px"
  },
  button: {
    width: "100%",
    maxWidth: "360px",
    padding: "16px",
    margin: "6px 0",
    borderRadius: "14px",
    border: "1px solid #e6e2d8",
    background: "#fff",
    fontSize: "16px",
    fontWeight: 600,
    color: "#1f2a33",
    cursor: "pointer"
  },
  primaryButton: {
    width: "100%",
    maxWidth: "360px",
    padding: "16px",
    margin: "16px 0 6px",
    borderRadius: "14px",
    border: "none",
    background: "#1b3a5c",
    fontSize: "16px",
    fontWeight: 700,
    color: "#fff",
    cursor: "pointer",
    boxShadow: "0 4px 10px rgba(27,58,92,0.25)"
  },
  pinDots: {
    display: "flex",
    gap: "24px",
    margin: "28px 0"
  },
  pinDot: filled => ({
    width: "20px",
    height: "20px",
    borderRadius: "50%",
    background: filled ? "#d99a3d" : "#e6e2d8",
    boxShadow: filled ? "0 0 0 5px rgba(217,154,61,0.18)" : "none",
    transition: "box-shadow 120ms ease"
  }),
  keypad: {
    display: "grid",
    gridTemplateColumns: "repeat(3, 1fr)",
    gap: "30px",
    width: "100%",
    maxWidth: "420px"
  },
  key: {
    aspectRatio: "1",
    width: "100%",
    fontSize: "34px",
    fontWeight: 600,
    borderRadius: "50%",
    border: "none",
    background: "#fff",
    color: "#1f2a33",
    boxShadow: "0 2px 8px rgba(27,58,92,0.08)"
  },
  backspaceKey: {
    aspectRatio: "1",
    width: "100%",
    fontSize: "26px",
    borderRadius: "50%",
    border: "none",
    background: "transparent",
    color: "#b5aa96",
    boxShadow: "none"
  },
  errorText: {
    color: "#e02020",
    fontSize: "14px",
    marginTop: "8px"
  },
  subText: {
    color: "#888",
    fontSize: "14px",
    marginBottom: "16px",
    textAlign: "center"
  },
  select: {
    width: "100%",
    maxWidth: "360px",
    padding: "14px",
    margin: "6px 0",
    borderRadius: "12px",
    border: "1px solid #ddd",
    background: "#fff",
    fontSize: "16px",
    color: "#1a1a1a"
  },
  fieldLabel: {
    width: "100%",
    maxWidth: "360px",
    fontSize: "13px",
    color: "#666",
    margin: "12px 0 2px"
  }
};

/* ------------------------------------------------------------------ */
/* PIN 키패드 컴포넌트                                                   */
/* ------------------------------------------------------------------ */
function PinPad({
  length = 4,
  onComplete,
  error
}) {
  const [pin, setPin] = useState("");
  useEffect(() => {
    setPin("");
  }, [error]);
  const press = digit => {
    if (pin.length >= length) return;
    const next = pin + digit;
    setPin(next);
    if (next.length === length) {
      onComplete(next);
      setTimeout(() => setPin(""), 300);
    }
  };
  const backspace = () => setPin(pin.slice(0, -1));

  // PC에서 마우스로 숫자 버튼을 누르는 것 외에, 키보드 숫자키(0~9)와 백스페이스로도 입력할 수 있게
  useEffect(() => {
    const handleKeyDown = e => {
      if (e.key >= "0" && e.key <= "9") {
        press(e.key);
      } else if (e.key === "Backspace") {
        backspace();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [pin, length]);
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: styles.pinDots
  }, Array.from({
    length
  }).map((_, i) => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: styles.pinDot(i < pin.length)
  }))), error && /*#__PURE__*/React.createElement("div", {
    style: styles.errorText
  }, error), /*#__PURE__*/React.createElement("div", {
    style: {
      ...styles.keypad,
      marginTop: "16px"
    }
  }, [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => /*#__PURE__*/React.createElement("button", {
    key: n,
    style: styles.key,
    onClick: () => press(String(n))
  }, n)), /*#__PURE__*/React.createElement("div", null), /*#__PURE__*/React.createElement("button", {
    style: styles.key,
    onClick: () => press("0")
  }, "0"), /*#__PURE__*/React.createElement("button", {
    style: styles.backspaceKey,
    onClick: backspace
  }, "⌫")));
}

/* ------------------------------------------------------------------ */
/* PWA 설치 배너 (안드로이드: 설치 버튼 / iOS: 안내 문구)                  */
/* ------------------------------------------------------------------ */
const installStyles = {
  bar: {
    width: "100%",
    maxWidth: "360px",
    background: "#eaf1ff",
    border: "1px solid #cfe0ff",
    borderRadius: "12px",
    padding: "12px 14px",
    marginBottom: "16px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px"
  },
  text: {
    fontSize: "13px",
    color: "#333",
    flex: 1
  },
  installBtn: {
    flexShrink: 0,
    padding: "8px 14px",
    borderRadius: "8px",
    border: "none",
    background: "#1b3a5c",
    color: "#fff",
    fontSize: "13px",
    fontWeight: 700
  },
  closeBtn: {
    flexShrink: 0,
    border: "none",
    background: "none",
    color: "#999",
    fontSize: "16px",
    padding: "0 4px"
  }
};
function InstallBanner({
  installPrompt,
  onInstall,
  showIosHint,
  dismissed,
  onDismiss
}) {
  if (dismissed) return null;
  if (installPrompt) {
    return /*#__PURE__*/React.createElement("div", {
      style: installStyles.bar
    }, /*#__PURE__*/React.createElement("span", {
      style: installStyles.text
    }, "📱 앱처럼 설치해서 쓸 수 있어요"), /*#__PURE__*/React.createElement("button", {
      style: installStyles.installBtn,
      onClick: onInstall
    }, "설치"), /*#__PURE__*/React.createElement("button", {
      style: installStyles.closeBtn,
      onClick: onDismiss
    }, "✕"));
  }
  if (showIosHint) {
    return /*#__PURE__*/React.createElement("div", {
      style: installStyles.bar
    }, /*#__PURE__*/React.createElement("span", {
      style: installStyles.text
    }, "📱 공유 버튼 → \"홈 화면에 추가\"로 앱처럼 설치할 수 있어요"), /*#__PURE__*/React.createElement("button", {
      style: installStyles.closeBtn,
      onClick: onDismiss
    }, "✕"));
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 에러 경계 - 특정 화면(주로 실험적인 관리자 도구)에서 예상 못한 오류가 나도  */
/* 앱 전체가 하얗게 죽지 않고, 그 화면만 에러 안내로 대체되도록 막아줘요.     */
/* ------------------------------------------------------------------ */
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      error: null
    };
  }
  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      error
    };
  }
  componentDidCatch(error, info) {
    console.error("ErrorBoundary가 잡은 오류:", error, info);
  }
  render() {
    if (this.state.hasError) {
      return /*#__PURE__*/React.createElement("div", {
        style: modal.overlay,
        onClick: this.props.onClose
      }, /*#__PURE__*/React.createElement("div", {
        style: {
          ...modal.sheet,
          maxWidth: "340px"
        },
        onClick: e => e.stopPropagation()
      }, /*#__PURE__*/React.createElement("div", {
        style: modal.dateTitle
      }, "⚠️ 오류가 발생했어요"), /*#__PURE__*/React.createElement("div", {
        style: {
          fontSize: "13px",
          color: "#e02020",
          whiteSpace: "pre-wrap",
          marginBottom: "14px"
        }
      }, String(this.state.error && this.state.error.message ? this.state.error.message : this.state.error)), /*#__PURE__*/React.createElement("button", {
        style: modal.closeBtn,
        onClick: this.props.onClose
      }, this.props.closeLabel || "닫기")));
    }
    return this.props.children;
  }
}

/* ------------------------------------------------------------------ */
/* 메인 앱                                                              */
/* ------------------------------------------------------------------ */
function App() {
  // step: "loading" | "chooseBranch" | "nameAndCode" | "setPin" | "loginName" | "loginPin" | "main"
  const [step, setStep] = useState("loading");
  const [mainKey, setMainKey] = useState(0); // 🔄 새로고침 - 바뀌면 메인 화면만 새로 그리고 기록을 다시 받아와요 (로그인 유지)
  const [refreshToast, setRefreshToast] = useState(false);
  const [rawEmployees, setEmployees] = useState([]); // 시트 그대로
  const [rosterVersion, setRosterVersion] = useState(0); // 교번 변경 예약이 바뀌면 +1 → 명단 다시 계산
  // 화면 전체에서 쓰는 명단은 "오늘 기준"으로 교번 변경 예약을 반영한 것
  const employees = useMemo(() => {
    LAST_RAW_EMPLOYEES = rawEmployees;
    return employeesOnDate_(rawEmployees, koreaTodayStr());
  }, [rawEmployees, rosterVersion]);
  // 🚚 가입·로그인용 명단 - 소속 이동 예약으로 들어올 사람도 미리 가입할 수 있게 같이 넣어요 (화면 계산용 명단에는 안 넣어요)
  const authEmployees = useMemo(() => [...employees, ...incomingEmployees_(rawEmployees)], [employees, rawEmployees, rosterVersion]);
  useEffect(() => {
    const onChanged = () => setRosterVersion(v => v + 1);
    window.addEventListener("roster-changes-updated", onChanged);
    // 캐시로 먼저 적용하고, 서버 최신본은 뒤에서 받아와요 (문서 1개 읽기)
    const cached = loadRosterChangesCache_();
    if (cached.length) setRosterChanges_(cached);
    waitForFirestore().then(() => {
      if (window.SystemAPI && window.SystemAPI.getRosterChanges) {
        return window.SystemAPI.getRosterChanges().then(items => setRosterChanges_(items));
      }
    }).catch(err => console.error("교번 변경 예약 불러오기 실패:", err));
    return () => window.removeEventListener("roster-changes-updated", onChanged);
  }, []);
  // 🆕 자리 변경 정리가 끝났으면, 이 폰에 저장된 번호도 지금 자리 번호로 바꿔둬요
  useEffect(() => {
    if (!ROSTER_CHANGES.length) return;
    const list = loadLocalAuth();
    let changed = false;
    const updated = list.map(a => {
      const id = currentIdAfterMoves_(a.name, a.branch, a.id);
      if (id === a.id) return a;
      changed = true;
      return {
        ...a,
        id
      };
    });
    if (!changed) return;
    saveLocalAuth(updated);
    setLocalAuth(updated);
    setLoginTarget(prev => {
      if (!prev) return prev;
      const id = currentIdAfterMoves_(prev.name, prev.branch, prev.id);
      return id === prev.id ? prev : {
        ...prev,
        id
      };
    });
  }, [rosterVersion]);
  const [managers, setManagers] = useState([]); // 운용(중간관리자) 명단 - Firestore
  const [localAuth, setLocalAuth] = useState([]);
  const [branch, setBranch] = useState(null);
  const [role, setRole] = useState(null); // "기관사" | "운용"
  const [addManagerOnly, setAddManagerOnly] = useState(false); // "이 기기에 다른 사람 등록"은 운용 전용
  const [selectedEmp, setSelectedEmp] = useState(null);
  const [pendingNameId, setPendingNameId] = useState("");
  const [pendingCode, setPendingCode] = useState("");
  const [loginTarget, setLoginTarget] = useState(null);
  const [resetTarget, setResetTarget] = useState(null); // 🆕 PIN 재설정을 요청한 사람 (기다리는 화면용)
  const [pinError, setPinError] = useState("");
  // 👆 지문 잠금 해제 - PIN 화면에 들어오면 자동으로 한 번 띄우고, 직접 PIN으로 들어오면 한 번만 등록을 물어봐요
  const bioOfferRef = useRef(false);
  const bioAutoRef = useRef("");
  const [bioOn, setBioOn] = useState(false);
  const tryBio_ = () => {
    const lt = loginTarget;
    if (!lt) return;
    bioVerify_(lt).then(() => handleLoginPin(lt.pin, true)).catch(() => {});
  };
  useEffect(() => {
    if (step !== "loginPin" || !loginTarget) return;
    const en = bioEnabledFor_(loginTarget);
    setBioOn(en);
    if (en && bioAutoRef.current !== loginTarget.id) {
      bioAutoRef.current = loginTarget.id;
      setTimeout(tryBio_, 250);
    }
    // eslint-disable-next-line
  }, [step, loginTarget && loginTarget.id]);
  useEffect(() => {
    if (step !== "main" || !bioOfferRef.current) return;
    bioOfferRef.current = false;
    const lt = loginTarget;
    if (!lt || !lt.id || !lt.pin) return;
    bioSupported_().then(ok => {
      let asked = false;
      try {
        asked = !!localStorage.getItem(BIO_ASKED_KEY_(lt.id));
      } catch (e) {}
      if (!ok || asked || bioEnabledFor_(lt)) return;
      try {
        localStorage.setItem(BIO_ASKED_KEY_(lt.id), "1");
      } catch (e) {}
      setTimeout(() => {
        if (!confirm("👆 다음부터 지문(또는 얼굴)으로 열까요?\n\n이 폰에서만 써요. PIN은 그대로 있어요.\n(나중에 '내 휴가현황' 맨 아래에서 켜고 끌 수 있어요)")) return;
        bioRegister_(lt).then(() => alert("등록했어요. 다음부터 지문으로 열 수 있어요.")).catch(() => alert("지문 등록을 못 했어요.\n'내 휴가현황' 맨 아래에서 다시 켤 수 있어요."));
      }, 700);
    });
    // eslint-disable-next-line
  }, [step]);
  const [firstPin, setFirstPin] = useState(""); // PIN 최초 설정 시 재입력 확인용

  // PWA 설치 배너 관련
  const [installPrompt, setInstallPrompt] = useState(null);
  const [showIosHint, setShowIosHint] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(localStorage.getItem("install_banner_dismissed") === "1");
  useEffect(() => {
    const handler = e => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    window.addEventListener("beforeinstallprompt", handler);
    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone;
    if (isIos && !isStandalone) setShowIosHint(true);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);
  const handleInstallClick = () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    installPrompt.userChoice.finally(() => setInstallPrompt(null));
  };
  const handleDismissBanner = () => {
    setBannerDismissed(true);
    localStorage.setItem("install_banner_dismissed", "1");
  };
  const installBanner = /*#__PURE__*/React.createElement(InstallBanner, {
    installPrompt: installPrompt,
    onInstall: handleInstallClick,
    showIosHint: showIosHint,
    dismissed: bannerDismissed,
    onDismiss: handleDismissBanner
  });
  useEffect(() => {
    const auth = loadLocalAuth();
    setLocalAuth(auth);

    // 재로그인(이미 등록된) 사용자는 직원 데이터를 기다릴 필요 없이 바로 진입
    if (auth.length > 0) {
      setStep("loginName");
    }

    // 캐시가 있으면 네트워크 응답을 기다리지 않고 일단 이걸로 즉시 채워요 (오늘 날짜 기준으로 다시 계산).
    // 최신 데이터는 바로 아래에서 어차피 새로 받아와서 덮어써요 - 이건 그 사이의 "대기시간"만 없애는 용도예요.
    const cache = loadEmployeesCache();
    if (cache) {
      GYOBUN_ORDER = cache.gyobunOrder || {
        ks: [],
        my: []
      };
      GYOBUN_ORDER = {
        ...GYOBUN_ORDER,
        ks: (GYOBUN_ORDER.ks || []).map(ksDiaAlias_)
      };
      BASE_DATE = cache.baseDate || "";
      setEmployees(recomputeTodayCodesFromCache(cache));
    }

    // 직원 데이터는 신규 등록 시 필요하고, 재로그인 사용자도 달력의 날짜별 교번 표시에 필요해서
    // 어차피 백그라운드로 가져옴. 실패하면 조용히 포기하지 않고 자동으로 재시도해요.
    fetchEmployeesWithRetry().then(list => {
      setEmployees(list);
      if (auth.length === 0) setStep("chooseBranch");
    }).catch(err => {
      console.error(err);
      if (auth.length === 0) {
        alert("직원 데이터를 불러오지 못했어요: " + (err && err.message ? err.message : err));
        setStep("chooseBranch");
      }
      // 재로그인 사용자는 이미 화면이 떠 있어요. 빠른 재시도(fetchEmployeesWithRetry)까지 다
      // 실패했어도 완전히 포기하지 않고, 좀 더 여유 있는 간격으로 배경에서 계속 시도해요
      // (네트워크가 잠깐 불안정해도 결국엔 알아서 채워지도록 - "···"에 영영 갇히는 것 방지).
      const keepTryingInBackground = attemptsLeft => {
        if (attemptsLeft <= 0) return;
        setTimeout(() => {
          fetchEmployees().then(list => setEmployees(list)).catch(() => keepTryingInBackground(attemptsLeft - 1));
        }, 8000);
      };
      keepTryingInBackground(15); // 8초 간격으로 최대 15번 더 (약 2분)
    });

    // 운용(중간관리자) 명단은 Firestore에서 불러옴 (1시간 캐싱 - 자주 안 바뀌니 매번 새로 읽지 않아요)
    waitForFirestore().then(() => loadCachedList(MANAGER_CACHE_KEY, MANAGER_CACHE_TTL_MS, () => window.ManagerAPI.list())).then(list => setManagers(list)).catch(err => console.error("운용 명단 로드 실패:", err));

    // 보관 기한(1년) 지난 오래된 휴가·휴충당·충당 현황·관심 날짜 기록 자동 삭제 - 예: 2027년이 되면 2025년 데이터부터 삭제
    // (연 1회만 실제로 지우도록, 이 기기에서 올해 이미 정리했는지 localStorage로 확인)
    const CLEANUP_KEY = "vacation_cleanup_year";
    const currentYear = new Date().getFullYear();
    const lastCleanupYear = parseInt(localStorage.getItem(CLEANUP_KEY) || "0", 10);
    if (lastCleanupYear < currentYear) {
      const cutoff = `${currentYear - 1}-01-01`;
      // 충당 현황·관심 날짜도 같은 기준으로 정리해요 (실패해도 휴가 정리에는 영향 없게 따로 처리)
      const extra = () => [window.FillAPI && window.FillAPI.deleteOlderThan ? window.FillAPI.deleteOlderThan(cutoff).catch(err => console.warn("충당 기록 정리 실패:", err)) : null, ...(window.WatchAPI && window.WatchAPI.deleteOlderThan ? Object.keys(REVERSE_TEAM_MAP).map(b => window.WatchAPI.deleteOlderThan(b, cutoff).catch(err => console.warn("관심 날짜 정리 실패:", err))) : [])];
      waitForFirestore().then(() => Promise.all([VacFacade.deleteOlderThan(cutoff), window.HyuchungdangAPI.deleteOlderThan(cutoff), ...extra()])).then(() => localStorage.setItem(CLEANUP_KEY, String(currentYear))).catch(err => console.error("오래된 기록 정리 실패:", err));
    }
  }, []);
  const branchEmployees = authEmployees.filter(e => e.branch === branch && !localAuth.some(a => a.id === e.id));

  // 운용(중간관리자) 명단 - 교번 없음
  const branchManagerEntries = managers.filter(m => m.branch === branch).map(m => ({
    id: m.id,
    name: m.name,
    branch: m.branch,
    code: null
  })).filter(m => !localAuth.some(a => a.id === m.id));

  // 선택한 구분(기관사/운용)에 따라 이름 목록을 분리해서 보여줌
  const nameOptions = role === "운용" ? branchManagerEntries : branchEmployees;
  const selectedNameEntry = nameOptions.find(e => e.id === pendingNameId);
  const selectedIsManager = !!selectedNameEntry && selectedNameEntry.code === null;

  /* ---- 최초 설정 흐름 ---- */
  const handleChooseBranch = b => {
    setBranch(b);
    setRole(null);
    setAddManagerOnly(false);
    setPendingNameId("");
    setPendingCode("");
    setStep("chooseRole");
  };

  // "이 기기에 다른 사람 등록" 전용 - 운용만 추가할 수 있어서 구분 선택 단계를 건너뜀
  const handleChooseBranchManagerOnly = b => {
    setBranch(b);
    setRole("운용");
    setPendingNameId("");
    setPendingCode("");
    setStep("nameAndCode");
  };
  const handleChooseRole = r => {
    setRole(r);
    setPendingNameId("");
    setPendingCode("");
    setStep("nameAndCode");
  };
  const branchOrder = GYOBUN_ORDER[REVERSE_TEAM_MAP[branch]] || [];
  const templateCodes = branchOrder.filter(c => branchEmployees.some(e => e.code === c));
  // 교번틀에 없는 코드(갑/을/병/현업일근 등 중간관리자 근무형태)도 뒤에 붙여서 보여줌
  const otherCodes = [...new Set(branchEmployees.filter(e => !e.futureFrom).map(e => e.code))].filter(c => !templateCodes.includes(c));
  const branchCodes = [...templateCodes, ...otherCodes];
  const handleConfirmNameCode = () => {
    const emp = nameOptions.find(e => e.id === pendingNameId);
    if (!emp) {
      alert("이름을 선택해주세요");
      return;
    }

    // 관리직(교번 없음)은 교번 확인 단계 없이 바로 진행
    // ※ 교번 검증은 테스트 버전이어도 절차상 그대로 유지해요 (TEST_MODE와 무관)
    // 🚚 소속 이동으로 들어올 사람은 아직 이 소속 교번이 없어서 교번 확인 없이 관리자 승인으로 확인해요
    if (emp.code !== null && !emp.futureFrom) {
      if (!pendingCode) {
        alert("교번을 선택해주세요");
        return;
      }
      if (pendingCode !== emp.code) {
        alert("교번이 일치하지 않아요. 본인의 오늘자 현재 교번을 다시 확인해주세요.");
        return;
      }
    }

    // TEST_MODE에서는 "이미 승인된 기기" 같은 중복 차단만 건너뛰고, 그 외 절차(교번확인·PIN)는 그대로 거쳐요
    if (TEST_MODE || isAdminUser(emp) || isMidManagerUser(emp, managers)) {
      setSelectedEmp(emp);
      setStep("setPin");
      return;
    }
    waitForFirestore().then(() => window.ApprovalAPI.getStatus(emp.id)).then(data => {
      // 🆕 자리를 바꾼 직후, 이 자리 번호에 아직 예전 주인의 승인기록이 남아 있으면(정리 전) 등록을 잠시 막아요.
      // 적용일 이후 관리자·운용이 앱을 한 번 켜면 자동으로 정리돼요.
      if (data && data.name && data.name !== emp.name) {
        alert("자리 변경 후 기록 정리가 아직 안 됐어요.\n관리자(운용)에게 앱을 한 번 열어달라고 한 뒤 다시 시도해주세요.");
        return;
      }
      if (data && data.status === "approved") {
        // 🆕 무조건 막지 않고, 이 계정 PIN을 알고 있으면 이 자리에서 바로 로그인할 수 있게 해요.
        setSelectedEmp(emp);
        setPinError("");
        setStep("crossBrowserPin");
        return;
      }
      if (data && data.status === "pending") {
        alert("이미 대기중인 신청 건이 있어요. 관리자 확인 후 처리될 때까지 기다려주세요.\n(본인이 신청한 게 아니라면 관리자에게 바로 알려주세요!)");
        return;
      }
      setSelectedEmp(emp);
      setStep("setPin");
    }).catch(err => {
      console.error(err);
      alert("확인 중 오류가 발생했어요: " + (err && err.message ? err.message : err));
    });
  };

  // PIN 최초 입력 → 재확인 단계로 이동
  const handlePinFirstEntry = pin => {
    setFirstPin(pin);
    setStep("setPinConfirm");
  };

  // PIN 재입력 확인 → 일치하면 실제 등록 진행, 불일치하면 처음부터 다시
  const handlePinConfirm = pin => {
    if (pin !== firstPin) {
      alert("PIN이 일치하지 않아요. 처음부터 다시 입력해주세요.");
      setFirstPin("");
      setStep("setPin");
      return;
    }
    handleSetPin(pin);
  };
  const handleSetPin = pin => {
    const updated = [...localAuth, {
      id: selectedEmp.id,
      name: selectedEmp.name,
      branch: selectedEmp.branch,
      pin
    }];
    saveLocalAuth(updated);
    setLocalAuth(updated);

    // 🆕 PIN 해시를 서버에도 저장해둬요 - 나중에 다른 브라우저에서 로그인할 때 대조용으로 써요.
    // 실패해도(오프라인 등) 등록 자체는 계속 진행시켜요 (로컬 저장은 이미 됐으니까).
    hashPin(selectedEmp.id, pin).then(pinHash => waitForFirestore().then(() => window.AuthAPI.setPinHash(selectedEmp.id, pinHash))).catch(err => console.error("PIN 해시 저장 실패:", err));
    if (TEST_MODE || isAdminUser(selectedEmp) || isMidManagerUser(selectedEmp, managers)) {
      // 관리자는 승인 절차 없이 바로 진입 (본인이 승인권자니까)
      setStep("main");
      return;
    }
    // 🆕 PIN 재설정을 관리자가 확인했고, 요청한 그 기기에서 다시 등록하는 거면 재승인 없이 바로 써요
    waitForFirestore().then(() => window.ApprovalAPI.getStatus(selectedEmp.id)).then(prev => {
      const me = getDeviceId_();
      const autoOk = !!(prev && prev.status === "reset" && prev.resetDeviceId && me && prev.resetDeviceId === me);
      return window.ApprovalAPI.request({
        id: selectedEmp.id,
        name: selectedEmp.name,
        branch: selectedEmp.branch
      }).then(() => {
        if (!autoOk) return false;
        return window.ApprovalAPI.setStatus(selectedEmp.id, "approved").then(() => window.ApprovalAPI.patch(selectedEmp.id, {
          resetDeviceId: null
        })).then(() => window.AuthAPI.setActiveDevice(selectedEmp.id, me)).then(() => true);
      });
    }).then(ok => {
      if (ok) alert("새 PIN으로 등록했어요. 바로 사용할 수 있어요.");
      setStep(ok ? "main" : "pendingApproval");
    }).catch(err => {
      console.error(err);
      alert("승인 요청 중 오류가 발생했어요: " + (err && err.message ? err.message : err));
      setStep("pendingApproval");
    });
  };

  // 🆕 PIN만 바꾸기 - 지금 PIN을 확인하고 새 PIN으로 바꿔요 (승인은 그대로, 다시 등록할 필요 없어요)
  const handleChangePin = (oldPin, newPin) => {
    if (!loginTarget) return Promise.reject(new Error("로그인 정보를 찾지 못했어요."));
    if (loginTarget.pin !== oldPin) return Promise.reject(new Error("지금 PIN이 맞지 않아요."));
    return hashPin(loginTarget.id, newPin).then(pinHash => waitForFirestore().then(() => window.AuthAPI.setPinHash(loginTarget.id, pinHash))).then(() => {
      const updated = loadLocalAuth().map(a => a.id === loginTarget.id && a.name === loginTarget.name ? {
        ...a,
        pin: newPin
      } : a);
      saveLocalAuth(updated);
      setLocalAuth(updated);
      bioRetag_(loginTarget.id, newPin); // 👆 PIN 변경 메뉴로 바꾼 거면 지문은 그대로 이어서 써요
      setLoginTarget({
        ...loginTarget,
        pin: newPin
      });
    });
  };

  /* ---- 재로그인 흐름 ---- */
  const handleLoginNameSelect = auth => {
    setLoginTarget(auth);
    setStep("loginPin");
    setPinError("");
  };
  const handleLoginPin = (pin, viaBio) => {
    const lockMin = pinLockLeftMin_(getPinLock_(loginTarget.id));
    if (lockMin) {
      setPinError(pinLockedText_(lockMin));
      return;
    }
    if (loginTarget.pin !== pin) {
      setPinError(pinFailText_(recordPinFailLocal_(loginTarget.id)));
      return;
    }
    clearPinLockLocal_(loginTarget.id);
    if (!viaBio) bioOfferRef.current = true; // 👆 직접 PIN으로 들어왔으면 지문 등록을 한 번 물어봐요

    // 🆕 예전(이 기능 생기기 전)에 등록한 사람은 서버에 PIN 해시가 없을 수 있어요.
    // 정상적으로 로그인에 성공한 이 순간, 조용히 백그라운드로 해시를 채워둬서
    // 이 사람도 다음부터는 다른 브라우저에서 로그인할 수 있게 해요.
    hashPin(loginTarget.id, pin).then(pinHash => waitForFirestore().then(() => window.AuthAPI.setPinHash(loginTarget.id, pinHash))).catch(err => console.error("PIN 해시 백필 실패:", err));
    if (TEST_MODE || isAdminUser(loginTarget) || isMidManagerUser(loginTarget, managers)) {
      setStep("main");
      return;
    }
    // 🆕 자리를 바꿔 번호가 바뀐 경우 - 폰에 저장된 번호 대신 지금 자리 번호로 확인해요
    let lt = loginTarget;
    const fixLocalId_ = newId => {
      const updated = loadLocalAuth().map(a => a.id === loginTarget.id && a.name === loginTarget.name ? {
        ...a,
        id: newId
      } : a);
      saveLocalAuth(updated);
      setLocalAuth(updated);
      const nt = {
        ...loginTarget,
        id: newId
      };
      setLoginTarget(nt);
      lt = nt;
      hashPin(newId, pin).then(pinHash => window.AuthAPI.setPinHash(newId, pinHash)).catch(() => {});
      return nt;
    };
    waitForFirestore().then(() => window.ApprovalAPI.getStatus(loginTarget.id)).then(data => {
      if (data && data.name === loginTarget.name) return data;
      const seat = (authEmployees || []).find(e => e.name === loginTarget.name && e.branch === loginTarget.branch);
      if (!seat || seat.id === loginTarget.id) return data;
      return window.ApprovalAPI.getStatus(seat.id).then(d2 => {
        if (d2 && d2.name === loginTarget.name) {
          fixLocalId_(seat.id);
          return d2;
        }
        // 예전 번호에도 지금 번호에도 내 기록이 없으면(기록삭제 등) 지금 자리 번호로 새로 신청하게 해요
        if (!data && !d2) {
          fixLocalId_(seat.id);
          return null;
        }
        // 아직 정리 전이면 예전 번호 기록 그대로 (다른 사람 기록이면 기다리게)
        return data && data.name && data.name !== loginTarget.name || !data && d2 ? "__WAIT__" : data;
      });
    }).then(data => {
      if (data === "__WAIT__") {
        alert("자리 변경 후 기록 정리가 아직 안 됐어요.\n관리자(운용)가 앱을 한 번 연 뒤 다시 로그인해주세요.");
        setStep("loginName");
        return;
      }
      // 명단(직원목록)에 아직 이 사람 이름이 있는지 확인 - ID가 아니라 이름 기준이에요.
      // (자리 바꿀 때 ID는 고정, 이름을 서로 바꾸는 방식으로 운영하고 계셔서, 그 사람이
      // "진짜로 없어졌는지"는 이름으로 찾아야 정확해요)
      const stillInRoster = (authEmployees || []).some(e => e.name === loginTarget.name && e.branch === loginTarget.branch);
      // 🆕 관리자가 PIN 재설정을 확인한 상태 - 예전 PIN은 더 못 써요. 새 PIN 정하기로 보내요
      if (data && data.status === "reset" && stillInRoster) {
        alert("관리자가 PIN 재설정을 확인했어요. 새 PIN을 정해주세요.");
        startNewPin_(lt);
        return null;
      }
      if (!data) {
        // 승인 기록이 없어졌어요 - 관리자가 "기록삭제"를 눌렀거나, 예전 TEST_MODE 가입자예요.
        if (!stillInRoster) {
          setStep("notInRoster");
          return null;
        }
        return window.ApprovalAPI.request({
          id: lt.id,
          name: lt.name,
          branch: lt.branch
        }).then(() => setStep("pendingApproval"));
      }
      if (data.status === "pending") {
        setStep("pendingApproval");
      } else if (data.status === "rejected") {
        setStep("rejected");
      } else if (!stillInRoster) {
        // 🆕 승인 기록은 그대로 있지만(관리자가 "기록삭제"를 안 눌렀어도), 정상 로그인할
        // 때마다 명단에 아직 있는지 슬쩍 확인해요 - 인사이동으로 명단에서만 빠진 경우를 잡아내요.
        setStep("notInRoster");
      } else {
        // 🆕 한 사람 한 기기 - 다른 기기에서 쓰고 있으면 넘겨받을지 물어봐요
        return claimDevice_(lt, data, managers).then(ok => {
          if (ok) setStep("main");else setPinError("다른 기기에서 사용 중이에요.");
        });
      }
    }).catch(err => {
      console.error(err);
      alert("승인 상태 확인 중 오류가 발생했어요: " + (err && err.message ? err.message : err));
    });
  };

  // 🆕 다른 브라우저(새 기기 취급되는 상황)에서 이미 승인된 계정으로 로그인 - 서버에 저장된
  // PIN 해시랑 대조해서 확인해요. 성공하면 이 브라우저에도 로컬로 저장해서 다음부턴 빠르게 써요.
  const handleCrossBrowserPin = pin => {
    const localMin = pinLockLeftMin_(getPinLock_(selectedEmp.id));
    if (localMin) {
      setPinError(pinLockedText_(localMin));
      return;
    }
    hashPin(selectedEmp.id, pin).then(pinHash => waitForFirestore().then(() => Promise.all([window.AuthAPI.getPinHash(selectedEmp.id), window.ApprovalAPI.getStatus(selectedEmp.id)])).then(([storedHash, approvalData]) => {
      if (!approvalData || approvalData.status !== "approved") {
        setPinError("이 계정은 지금 승인된 상태가 아니에요. 관리자에게 문의해주세요.");
        return;
      }
      if (!storedHash) {
        setPinError("이 계정은 아직 이 방법으로 로그인할 수 없어요. 원래 쓰던 기기에서 한 번 로그인해주시면 다음부터 가능해져요.");
        return;
      }
      // 서버에 기록된 잠금 (다른 기기에서 틀린 것까지 합쳐서)
      const serverLock = approvalData.pinLock || null;
      const serverMin = pinLockLeftMin_(serverLock);
      if (serverMin) {
        setPinError(pinLockedText_(serverMin));
        return;
      }
      if (storedHash !== pinHash) {
        recordPinFailLocal_(selectedEmp.id);
        const next = nextPinLock_(serverLock);
        setPinError(pinFailText_(next));
        window.ApprovalAPI.patch && window.ApprovalAPI.patch(selectedEmp.id, {
          pinLock: next
        }).catch(err => console.error("PIN 잠금 기록 실패:", err));
        return;
      }
      clearPinLockLocal_(selectedEmp.id);
      if (serverLock && (serverLock.count || serverLock.until) && window.ApprovalAPI.patch) window.ApprovalAPI.patch(selectedEmp.id, {
        pinLock: null
      }).catch(() => {});
      // 🆕 여기서도 명단에 아직 있는지 확인해요 (이름 기준)
      const stillInRoster = (authEmployees || []).some(e => e.name === selectedEmp.name && e.branch === selectedEmp.branch);
      if (!stillInRoster) {
        setStep("notInRoster");
        return;
      }
      return claimDevice_(selectedEmp, approvalData, managers).then(ok => {
        if (!ok) {
          setPinError("다른 기기에서 사용 중이에요.");
          return;
        }
        const updated = [...localAuth, {
          id: selectedEmp.id,
          name: selectedEmp.name,
          branch: selectedEmp.branch,
          pin
        }];
        saveLocalAuth(updated);
        setLocalAuth(updated);
        setPinError("");
        setStep("main");
      });
    })).catch(err => {
      console.error(err);
      setPinError("확인 중 오류가 발생했어요");
    });
  };
  const handleResetAll = () => {
    if (!confirm("이 기기에 저장된 로그인 정보를 전부 지울까요?\n(테스트용 초기화 - 다시 처음부터 등록해야 해요)")) return;
    localStorage.removeItem(STORAGE_KEY);
    setLocalAuth([]);
    setStep("chooseBranch");
  };

  // PIN을 잊었을 때 - 이 기기에 저장된 "본인 것만" 지우고 처음부터 다시 등록하게 해요.
  // (다른 사람이 같은 기기에 같이 등록되어 있어도 그 사람 건 안 건드려요)
  // 🆕 PIN을 잊었을 때 - 관리자에게 앱으로 "PIN 재설정"을 요청해요 (쓰던 기기·새 기기 모두)
  // 관리자가 확인하면 서버의 예전 PIN이 지워지고 새 PIN으로 다시 등록할 수 있어요.
  // 원래 쓰던 이 기기에서 요청했으면 다시 등록할 때 재승인 없이 바로 써요.
  const startNewPin_ = target => {
    const updated = loadLocalAuth().filter(a => a.id !== target.id);
    saveLocalAuth(updated);
    setLocalAuth(updated);
    setLoginTarget(null);
    setResetTarget(null);
    setSelectedEmp({
      id: target.id,
      name: target.name,
      branch: target.branch
    });
    setFirstPin("");
    setPinError("");
    setStep("setPin");
  };
  const handleForgotPin = () => {
    const target = step === "crossBrowserPin" ? selectedEmp : loginTarget;
    if (!target) return;
    const sameDevice = step === "loginPin"; // 로그인 화면(이 기기에 등록된 사람)에서 누른 경우 = 원래 쓰던 기기
    waitForFirestore().then(() => window.ApprovalAPI.getStatus(target.id)).then(data => {
      if (data && data.name && data.name !== target.name) {
        alert("자리 변경 후 기록 정리가 아직 안 됐어요.\n관리자(운용)가 앱을 한 번 연 뒤 다시 시도해주세요.");
        return;
      }
      // 이미 관리자가 확인했거나(재설정됨) 기록이 지워진 경우 - 바로 새 PIN 정하기
      if (!data || data.status === "reset") {
        alert("관리자가 확인했어요. 새 PIN을 정해주세요.");
        startNewPin_(target);
        return;
      }
      if (data.resetRequest) {
        setResetTarget(target);
        setStep("resetRequested");
        return;
      }
      if (!confirm(`${target.name}님, 관리자에게 PIN 재설정을 요청할까요?\n\n관리자가 확인하면 새 PIN으로 다시 등록할 수 있어요.\n${sameDevice ? "(지금 쓰는 이 폰이라 재승인 없이 바로 사용할 수 있어요)" : "(새 기기라서 다시 등록한 뒤 관리자 승인을 한 번 더 받아요)"}\n휴가 기록은 그대로 남아 있어요.`)) return;
      return window.ApprovalAPI.patch(target.id, {
        resetRequest: {
          at: new Date().toISOString(),
          deviceId: getDeviceId_(),
          sameDevice
        }
      }).then(() => {
        setResetTarget(target);
        setPinError("");
        setStep("resetRequested");
      });
    }).catch(err => {
      console.error(err);
      alert("요청 중 오류가 발생했어요: " + (err && err.message ? err.message : err));
    });
  };
  // 재설정 요청 후 - 관리자가 확인했는지 보기
  const handleCheckReset = () => {
    const target = resetTarget;
    if (!target) return;
    waitForFirestore().then(() => window.ApprovalAPI.getStatus(target.id)).then(data => {
      if (!data || data.status === "reset") {
        alert("관리자가 확인했어요. 새 PIN을 정해주세요.");
        startNewPin_(target);
      } else if (data.resetRequest) {
        alert("아직 관리자가 확인하기 전이에요. 조금만 기다려주세요.");
      } else {
        alert("관리자가 요청을 거절했어요. 관리자에게 직접 문의해주세요.");
        setResetTarget(null);
        setStep(localAuth.length ? "loginName" : "chooseBranch");
      }
    }).catch(err => {
      console.error(err);
      alert("확인 중 오류가 발생했어요: " + (err && err.message ? err.message : err));
    });
  };

  // 공용 PC 등, 이 기기에 운용 인원을 추가로 등록할 때 사용 (기존 등록자는 유지됨, 기관사는 등록 불가)
  const handleAddAnother = () => {
    setBranch(null);
    setRole(null);
    setAddManagerOnly(true);
    setPendingNameId("");
    setPendingCode("");
    setStep("chooseBranch");
  };

  /* ------------------------------ 화면 렌더링 ------------------------------ */

  if (step === "loading") {
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, "불러오는 중...");
  }

  // 소속 선택
  if (step === "chooseBranch") {
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, installBanner, /*#__PURE__*/React.createElement("div", {
      style: styles.title
    }, addManagerOnly ? "운용 인원 추가 · 소속을 선택해주세요" : "소속을 선택해주세요"), addManagerOnly ? /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("button", {
      style: styles.button,
      onClick: () => handleChooseBranchManagerOnly("경산")
    }, "경산승무팀")) : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("button", {
      style: styles.button,
      onClick: () => handleChooseBranch("경산")
    }, "경산승무팀")), addManagerOnly && /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        border: "none",
        color: "#888"
      },
      onClick: () => {
        setAddManagerOnly(false);
        setStep("loginName");
      }
    }, "← 취소"));
  }

  // 구분 선택 (기관사 / 운용)
  if (step === "chooseRole") {
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, installBanner, /*#__PURE__*/React.createElement("div", {
      style: styles.title
    }, branch, " · 구분을 선택해주세요"), /*#__PURE__*/React.createElement("button", {
      style: styles.button,
      onClick: () => handleChooseRole("기관사")
    }, "기관사"), /*#__PURE__*/React.createElement("button", {
      style: styles.button,
      onClick: () => handleChooseRole("운용")
    }, "운용"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        border: "none",
        color: "#888"
      },
      onClick: () => setStep("chooseBranch")
    }, "← 소속 다시 선택"));
  }

  // 이름 + 교번 확인 (한 페이지, 드롭다운)
  if (step === "nameAndCode") {
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, installBanner, /*#__PURE__*/React.createElement("div", {
      style: styles.title
    }, branch, " · ", role, " · 이름을 선택해주세요"), nameOptions.length === 0 && /*#__PURE__*/React.createElement("div", {
      style: styles.subText
    }, role === "운용" ? "등록된 운용 인원이 없어요. 관리자에게 문의해주세요." : "표시할 이름이 없어요. 인사이동으로 새로 오신 경우 직원목록 시트 반영 후 다시 시도해주세요."), nameOptions.length > 0 && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
      style: styles.fieldLabel
    }, "이름"), /*#__PURE__*/React.createElement("select", {
      style: styles.select,
      value: pendingNameId,
      onChange: e => {
        setPendingNameId(e.target.value);
        setPendingCode("");
      }
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "이름 선택"), [...nameOptions].sort((a, b) => a.name.localeCompare(b.name, "ko")).map(emp => /*#__PURE__*/React.createElement("option", {
      key: emp.id,
      value: emp.id
    }, emp.futureFrom ? `${emp.name} · ${mdLabel_(emp.futureFrom)}부터 ${emp.branch}` : emp.name))), selectedNameEntry && selectedIsManager && /*#__PURE__*/React.createElement("div", {
      style: styles.subText
    }, "관리직은 교번 확인 없이 등록돼요"), selectedNameEntry && selectedNameEntry.futureFrom && /*#__PURE__*/React.createElement("div", {
      style: {
        ...styles.subText,
        color: "#185FA5"
      }
    }, "🚚 ", mdLabel_(selectedNameEntry.futureFrom), "부터 ", selectedNameEntry.branch, " 소속이에요. 미리 가입해서 ", mdLabel_(selectedNameEntry.futureFrom), " 이후 휴가를 신청할 수 있어요 (관리자 승인 후 사용)"), selectedNameEntry && !selectedIsManager && !selectedNameEntry.futureFrom && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
      style: styles.fieldLabel
    }, "본인의 현재 교번"), /*#__PURE__*/React.createElement("select", {
      style: styles.select,
      value: pendingCode,
      onChange: e => setPendingCode(e.target.value)
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "교번 선택"), branchCodes.map(c => /*#__PURE__*/React.createElement("option", {
      key: c,
      value: c
    }, c)))), /*#__PURE__*/React.createElement("button", {
      style: styles.primaryButton,
      onClick: handleConfirmNameCode
    }, "확인")), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        border: "none",
        color: "#888"
      },
      onClick: () => setStep(addManagerOnly ? "chooseBranch" : "chooseRole")
    }, addManagerOnly ? "← 소속 다시 선택" : "← 구분 다시 선택"));
  }

  // PIN 설정 (1차 입력)
  if (step === "setPin") {
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, /*#__PURE__*/React.createElement("div", {
      style: styles.title
    }, "사용하실 PIN 4자리를 설정해주세요"), /*#__PURE__*/React.createElement("div", {
      style: styles.subText
    }, "이 PIN은 이 휴대폰에만 저장돼요"), /*#__PURE__*/React.createElement(PinPad, {
      onComplete: handlePinFirstEntry
    }));
  }

  // PIN 설정 (재입력 확인)
  if (step === "setPinConfirm") {
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, /*#__PURE__*/React.createElement("div", {
      style: styles.title
    }, "PIN을 한 번 더 입력해주세요"), /*#__PURE__*/React.createElement("div", {
      style: styles.subText
    }, "정확히 입력했는지 확인할게요"), /*#__PURE__*/React.createElement(PinPad, {
      onComplete: handlePinConfirm
    }));
  }

  // 재로그인 - 이름 선택
  if (step === "loginName") {
    const hasManagerOnDevice = localAuth.some(a => isMidManagerUser(a, managers));
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, installBanner, /*#__PURE__*/React.createElement("div", {
      style: styles.title
    }, "이름을 선택해주세요"), localAuth.map(a => /*#__PURE__*/React.createElement("button", {
      key: a.id,
      style: styles.button,
      onClick: () => handleLoginNameSelect(a)
    }, a.name, " (", a.branch, ")")), hasManagerOnDevice && /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        border: "1px dashed #1b3a5c",
        color: "#1b3a5c",
        marginTop: "16px"
      },
      onClick: handleAddAnother
    }, "+ 이 기기에 다른 사람 등록"), TEST_MODE && /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        border: "none",
        color: "#e02020",
        marginTop: "8px"
      },
      onClick: handleResetAll
    }, "🔄 (테스트용) 전체 초기화"));
  }

  // 승인 대기중
  if (step === "pendingApproval") {
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, /*#__PURE__*/React.createElement("div", {
      style: styles.title
    }, "승인 대기중이에요 ⏳"), /*#__PURE__*/React.createElement("div", {
      style: styles.subText
    }, "관리자가 확인 후 승인하면 사용하실 수 있어요"), /*#__PURE__*/React.createElement("button", {
      style: styles.primaryButton,
      onClick: () => {
        const target = loginTarget || selectedEmp;
        const id = target === null || target === void 0 ? void 0 : target.id;
        if (!id) return;
        window.ApprovalAPI.getStatus(id).then(data => {
          if (data && data.status === "approved") {
            claimDevice_(target, data, managers).then(ok => {
              if (ok) setStep("main");
            });
          } else if (data && data.status === "rejected") {
            setStep("rejected");
          } else if (!data) {
            // 승인 기록이 아예 없으면(TEST_MODE 시절 가입 등) 여기서 자동으로 신청 생성
            window.ApprovalAPI.request({
              id: target.id,
              name: target.name,
              branch: target.branch
            }).then(() => alert("신청을 새로 등록했어요. 관리자 확인을 기다려주세요.")).catch(err => alert("신청 등록 실패: " + (err && err.message ? err.message : err)));
          } else {
            alert("아직 승인 대기중이에요");
          }
        });
      }
    }, "승인 상태 다시 확인"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        border: "none",
        color: "#888"
      },
      onClick: () => setStep("loginName")
    }, "나가기"));
  }

  // 승인 거절됨
  if (step === "rejected") {
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, /*#__PURE__*/React.createElement("div", {
      style: styles.title
    }, "승인이 거절됐어요"), /*#__PURE__*/React.createElement("div", {
      style: styles.subText
    }, "본인이 맞다면 관리자에게 직접 문의해주세요"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        border: "none",
        color: "#888"
      },
      onClick: () => setStep("loginName")
    }, "나가기"));
  }
  // 🆕 승인 기록이 없어졌고, 직원명단(스프레드시트)에서도 이름이 사라진 경우 - 인사이동/퇴사로 추정돼요.
  if (step === "notInRoster") {
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, /*#__PURE__*/React.createElement("div", {
      style: styles.title
    }, "현재 직원명단에서 확인되지 않아요"), (() => {
      const who = loginTarget || selectedEmp || {};
      const md = movedOutDate_(who.name, who.branch);
      if (!md) return null;
      return /*#__PURE__*/React.createElement("div", {
        style: {
          ...styles.subText,
          color: "#185FA5",
          fontWeight: 700
        }
      }, "🚚 ", mdLabel_(md), "부터 다른 소속으로 옮기셨어요.", /*#__PURE__*/React.createElement("br", null), "옮긴 소속 휴가앱을 이용해주세요.");
    })(), /*#__PURE__*/React.createElement("div", {
      style: styles.subText
    }, "인사이동·퇴사 등의 사유로 명단에서 빠진 것으로 보여요.", /*#__PURE__*/React.createElement("br", null), "문의사항은 관리자에게 연락해주세요."), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        border: "none",
        color: "#888"
      },
      onClick: () => setStep("loginName")
    }, "나가기"));
  }
  if (step === "loginPin") {
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, /*#__PURE__*/React.createElement("div", {
      style: styles.title
    }, loginTarget.name, "님, PIN을 입력해주세요"), /*#__PURE__*/React.createElement(PinPad, {
      onComplete: pin => handleLoginPin(pin),
      error: pinError
    }), bioOn && /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        marginTop: "16px"
      },
      onClick: tryBio_
    }, "👆 지문으로 다시 시도"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        border: "none",
        color: "#888",
        marginTop: "20px"
      },
      onClick: handleForgotPin
    }, "PIN을 잊으셨나요? 관리자에게 재설정 요청"));
  }

  // 🆕 PIN 재설정 요청 후 기다리는 화면
  if (step === "resetRequested") {
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, /*#__PURE__*/React.createElement("div", {
      style: styles.title
    }, "PIN 재설정을 요청했어요 ⏳"), /*#__PURE__*/React.createElement("div", {
      style: styles.subText
    }, resetTarget ? resetTarget.name + "님, " : "", "관리자에게 알림이 갔어요.", /*#__PURE__*/React.createElement("br", null), "관리자가 확인하면 새 PIN으로 다시 등록할 수 있어요.", /*#__PURE__*/React.createElement("br", null), "휴가 기록은 그대로 남아 있어요."), /*#__PURE__*/React.createElement("button", {
      style: styles.primaryButton,
      onClick: handleCheckReset
    }, "관리자가 확인했는지 보기"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        border: "none",
        color: "#888"
      },
      onClick: () => {
        setResetTarget(null);
        setStep(localAuth.length ? "loginName" : "chooseBranch");
      }
    }, "나가기"));
  }

  // 🆕 다른 브라우저(새 기기 취급)에서, 이미 승인된 계정이면 PIN만 확인하고 바로 로그인
  if (step === "crossBrowserPin") {
    return /*#__PURE__*/React.createElement("div", {
      style: styles.screen
    }, /*#__PURE__*/React.createElement("div", {
      style: styles.title
    }, selectedEmp === null || selectedEmp === void 0 ? void 0 : selectedEmp.name, "님, 이미 승인된 계정이에요"), /*#__PURE__*/React.createElement("div", {
      style: styles.subText
    }, "원래 쓰시던 PIN을 넣으면 ", /*#__PURE__*/React.createElement("b", {
      style: {
        color: "#0F6E56"
      }
    }, "재승인 없이"), " 이 기기에서 바로 사용할 수 있어요", /*#__PURE__*/React.createElement("br", null), "(예전에 쓰던 기기는 자동으로 로그아웃돼요)"), /*#__PURE__*/React.createElement(PinPad, {
      onComplete: handleCrossBrowserPin,
      error: pinError
    }), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        border: "none",
        color: "#888",
        marginTop: "20px"
      },
      onClick: () => {
        setPinError("");
        setStep("chooseBranch");
      }
    }, "취소하고 처음으로"), /*#__PURE__*/React.createElement("div", {
      style: {
        ...styles.subText,
        marginTop: "16px",
        fontSize: "13px"
      }
    }, "PIN이 기억 안 나시면 아래 버튼으로 관리자에게 재설정을 요청해주세요."), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        marginTop: "10px"
      },
      onClick: handleForgotPin
    }, "PIN을 잊으셨나요? 관리자에게 재설정 요청"));
  }

  // 메인 화면 - 날짜별 조회
  if (step === "main") {
    return /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(MainScreen, {
      key: mainKey,
      currentUser: loginTarget || {
        ...selectedEmp
      },
      employees: employees,
      managers: managers,
      onSwitchUser: () => setStep("loginName"),
      onChangePin: handleChangePin,
      onRefresh: skip => {
        if (!skip) setMainKey(k => k + 1);
        setRefreshToast(skip ? "🔄 방금 새로 불러왔어요 (1분 뒤에 다시 할 수 있어요)" : "🔄 새로 불러왔어요");
        setTimeout(() => setRefreshToast(false), skip ? 2200 : 1600);
      }
    }), refreshToast && ReactDOM.createPortal( /*#__PURE__*/React.createElement("div", {
      // PC 화면에서는 #root 바로 아래 칸들이 큰 화면 틀(세로 꽉·가운데)로 꾸며져서, 안내는 body에 따로 띄워요
      style: {
        position: "fixed",
        left: "50%",
        bottom: "24px",
        transform: "translateX(-50%)",
        background: "#085041",
        color: "#fff",
        padding: "10px 18px",
        borderRadius: "20px",
        fontSize: "14px",
        fontWeight: 700,
        zIndex: 9999,
        boxShadow: "0 4px 14px rgba(0,0,0,0.25)",
        pointerEvents: "none",
        whiteSpace: "nowrap"
      }
    }, refreshToast), document.body));
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Firestore 준비 대기 헬퍼                                             */
/* ------------------------------------------------------------------ */
function waitForFirestore() {
  return new Promise(resolve => {
    if (window.__firestoreReady) return resolve();
    window.addEventListener("firestore-ready", () => resolve(), {
      once: true
    });
  });
}
function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
function weekdayShort(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  return WEEKDAYS[d.getDay()];
}
function formatDateHeader(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  return `${dateStr} ${WEEKDAYS[d.getDay()]}요일`;
}

// Firestore Timestamp 객체든, 캐시/저장을 거치면서 일반 객체({seconds, nanoseconds})로 바뀐 것이든,
// 문자열/Date든 상관없이 안전하게 밀리초 값으로 변환해요. 하나라도 형태가 안 맞으면 못 구해서
// 정렬이 꼬이는 걸 방지하려고, formatEntryTime 표시 로직이랑 정렬 로직이 똑같이 이 함수를 써요.
function timestampToMillis_(ts) {
  if (!ts) return null;
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (typeof ts.toDate === "function") {
    const d = ts.toDate();
    return isNaN(d.getTime()) ? null : d.getTime();
  }
  if (typeof ts === "object" && typeof ts.seconds === "number") {
    return ts.seconds * 1000 + (typeof ts.nanoseconds === "number" ? ts.nanoseconds / 1e6 : 0);
  }
  const d = new Date(ts);
  return isNaN(d.getTime()) ? null : d.getTime();
}

// dateOnly가 true면(가져오기로 들어와 실제 신청 "시각" 정보가 없는 기록) 시간 없이 날짜만 표시해요.
function formatEntryTime(ts, dateOnly) {
  const millis = timestampToMillis_(ts);
  if (millis == null) return "";
  const date = new Date(millis);
  const mo = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  if (dateOnly) {
    return `${date.getMonth() + 1}/${date.getDate()} 입력`;
  }
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${mo}/${dd} ${hh}:${mm} 입력`;
}

// createdAt(Firestore Timestamp)에서 "YYYY-MM-DD"만 추출 (순번 수정 가능 여부 판단용 - "그날 신청한 기록"인지 확인)
function formatEntryDateOnly(ts) {
  if (!ts) return "";
  const date = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  if (isNaN(date.getTime())) return "";
  const y = date.getFullYear();
  const mo = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${y}-${mo}-${dd}`;
}

// 경산 팀 자체 규정 - 짝수달 1~5일 사이 신청한 휴가, 휴가일 7일 전부터는 본인 취소 불가 (여러 화면에서 공용으로 사용)
// 단, 짝수달 1일에 신청한 휴가는 1일 당일에 한해 취소 가능
// 휴충당 신청 제한 (기관사 본인 신청만, 운용 지정은 해당 없음) - 2026-11-01부터 적용
// 휴충당 날짜 기준 7일 전부터는 신청할 수 없어요 (휴가 취소 7일 규정과 같은 기준)
const HYUCHUNGDANG_LIMIT_START = "2026-11-01";
function checkHyuchungdangApplyAllowed(dateStr) {
  const today = koreaTodayStr();
  if (today < HYUCHUNGDANG_LIMIT_START) return {
    ok: true
  };
  if (diffDays_(today, dateStr) <= 7) return {
    ok: false,
    reason: "휴충당은 해당 날짜 기준 7일 전부터는 신청할 수 없어요 (경산 팀 규정)"
  };
  return {
    ok: true
  };
}

// 취소 불가일 때 보여줄 안내 (규정 이유 + 특수 사유는 운용 문의)
function cancelBlockedMessage_(reason) {
  return "⚠️ " + reason + "\n\n교육, 병가 등 부득이한 특수 사유가 있으면 운용에 문의해 주세요.";
}
// 취소 버튼 모양 - 취소 가능하면 빨간 "취소", 규정상 불가면 회색 "취소불가"
const CANCEL_BLOCKED_STYLE_ = {
  color: "#aaa",
  textDecoration: "none"
};
function checkSelfCancelAllowed(branch, record) {
  if (branch !== "경산") return {
    ok: true
  };
  if (record.createdAt) {
    const createdDateStr = formatEntryDateOnly(record.createdAt);
    if (createdDateStr) {
      const d = new Date(createdDateStr + "T00:00:00");
      const day = d.getDate();
      const month = d.getMonth() + 1;
      // 예외: 짝수달 1일 당일에 신청한 휴가는 그날 하루만 취소 가능 (순번이 안 되는데 먼저 신청해버린 경우
      // 원래 순번인 사람에게 자리를 돌려줄 수 있게)
      if (day === 1 && month % 2 === 0 && isEvenMonthFirstDay() && createdDateStr === koreaTodayStr()) {
        // 1~5일 규정만 건너뛰고, 아래 7일 전 규정은 그대로 확인해요
      } else if (day >= 1 && day <= 5 && month % 2 === 0) {
        return {
          ok: false,
          reason: "짝수달 1~5일 사이에 신청한 휴가는 취소할 수 없어요 (경산 팀 규정)"
        };
      }
    }
  }
  const today = todayStr();
  const vacDate = new Date(record.date + "T00:00:00");
  const todayDate = new Date(today + "T00:00:00");
  const diffDays = Math.round((vacDate - todayDate) / 86400000);
  if (diffDays <= 7) {
    return {
      ok: false,
      reason: "휴가일 기준 7일 전부터는 취소할 수 없어요 (경산 팀 규정)"
    };
  }
  return {
    ok: true
  };
}

/* ------------------------------------------------------------------ */
/* 메인 화면 - 월별 달력                                                 */
/* ------------------------------------------------------------------ */
const cal = {
  wrap: {
    minHeight: "100vh",
    background: "#f7f4ee",
    paddingBottom: "40px",
    overflowX: "hidden"
  },
  header: {
    padding: "18px 14px 14px",
    background: "#1b3a5c"
  },
  headerTop: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    rowGap: "8px",
    marginBottom: "10px"
  },
  userName: {
    fontWeight: 700,
    fontSize: "15px",
    color: "#fff",
    whiteSpace: "nowrap",
    marginRight: "8px"
  },
  switchUserBtn: {
    padding: "3px 8px",
    borderRadius: "6px",
    border: "1px solid rgba(255,255,255,0.4)",
    background: "transparent",
    color: "#cfe0ff",
    fontSize: "11px",
    fontWeight: 700,
    whiteSpace: "nowrap"
  },
  headerBtnRow: {
    display: "flex",
    gap: "5px",
    flexWrap: "wrap",
    justifyContent: "flex-end"
  },
  railDivider: {
    height: 0,
    borderBottom: "2px dashed rgba(255,255,255,0.25)",
    margin: "14px 0 0"
  },
  navRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between"
  },
  navBtn: {
    width: "36px",
    height: "36px",
    borderRadius: "50%",
    border: "none",
    background: "rgba(255,255,255,0.14)",
    fontSize: "18px",
    color: "#fff"
  },
  monthTitle: {
    fontSize: "18px",
    fontWeight: 800,
    color: "#fff",
    letterSpacing: "0.5px"
  },
  weekRow: {
    display: "grid",
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
    marginTop: "14px",
    textAlign: "center",
    fontSize: "12px",
    color: "#c9d4de"
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
    gap: "2px",
    padding: "2px 2px 16px",
    boxSizing: "border-box"
  },
  dayCell: isToday => ({
    minWidth: 0,
    width: "100%",
    minHeight: "82px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "flex-start",
    padding: "8px 2px 6px",
    borderRadius: "6px",
    background: "#fff",
    border: "1px solid #e6e0d0",
    outline: isToday ? "2px solid #1b3a5c" : "none",
    outlineOffset: "-2px",
    cursor: "pointer",
    position: "relative",
    boxSizing: "border-box"
  }),
  dayDivider: {
    width: "70%",
    borderBottom: "1px dashed #d8d2c2",
    margin: "5px 0 6px"
  },
  dayNum: type => ({
    fontSize: "16px",
    lineHeight: "18px",
    height: "18px",
    fontWeight: 800,
    color: type === "휴일" ? "#e02020" : type === "토요일" ? "#1a73e8" : "#222"
  }),
  dayCode: type => ({
    fontSize: "14px",
    lineHeight: "16px",
    height: "16px",
    fontWeight: 700,
    color: type === "휴일" ? "#e02020" : type === "토요일" ? "#1a73e8" : "#1a1a1a",
    width: "100%",
    alignSelf: "stretch",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    textAlign: "center",
    boxSizing: "border-box",
    padding: "0 2px"
  }),
  dayBadge: color => ({
    marginTop: "auto",
    width: "24px",
    height: "24px",
    borderRadius: "50%",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: "13px",
    fontWeight: 700,
    color: "#fff",
    background: color
  }),
  emptyCell: {
    visibility: "hidden"
  }
};
function badgeColor(count) {
  if (count >= 5) return "#e02020";
  if (count >= 3) return "#f5a623";
  return "#1caa5c";
}

/* ---- 경산 전용: 요일별 보장인원 + 비번 포함시 +1 로직 ---- */
// 보장인원 계산에 포함되는 휴가 종류만 카운트 (병가/교육/노조 등은 기록은 되지만 여유 계산엔 미포함)
const CAPACITY_TYPES = ["연차", "연차비", "분지", "분지비", "장재", "장재비", "지정교번휴무", "검진공가", "연간지", "돌봄"];
function isCapacityType(type) {
  return CAPACITY_TYPES.includes(type);
}

// 삭제/취소 등으로 생긴 순번 구멍을 없애기 위해, 특정 날짜의 남은 보장휴가 순번을 1번부터 다시 매김
// (여러 화면에서 같이 쓰는 공용 함수라 모듈 레벨에 둠 - MainScreen, MyVacationsPanel 등)
function renumberDayPriorities_(dateStr, branch, onDone) {
  VacFacade.getByDate(dateStr, branch).then(records => {
    // 취소된 기록도 그 번호를 계속 차지해요 (취소됐다고 뒷사람이 번호를 당겨쓰지 않아요).
    // 짝수달 1일에 손으로 고친 순번이 재정렬로 날아가지 않게, 순번 있는 기록의 순서는 유지하고 빈 번호만 메워요.
    // 순번이 있는 기록은 지금 순번 순서 그대로 두고, 순번이 없는 기록(예전에 자동으로 들어간 비번 짝 등)은
    // 입력 시각 기준으로 제자리에 끼워 넣어요. 예) 9/1에 입력된 비번은 10/1 이후 신청자들보다 앞 번호.
    const all = (records || []).filter(v => v.branch === branch && isCapacityType(v.vacationType));
    const hasP = v => v.priority != null && v.priority !== "";
    const timeOf = v => {
      const t = timestampToMillis_(v.createdAt);
      return t == null ? Infinity : t;
    };
    const capacityAll = all.filter(hasP).sort((a, b) => Number(a.priority) - Number(b.priority) || timeOf(a) - timeOf(b) || (a.name || "").localeCompare(b.name || ""));
    all.filter(v => !hasP(v)).sort((a, b) => timeOf(a) - timeOf(b)).forEach(v => {
      const t = timeOf(v);
      const pos = capacityAll.findIndex(o => hasP(o) && timeOf(o) > t);
      if (pos === -1) capacityAll.push(v);else capacityAll.splice(pos, 0, v);
    });
    const updates = [];
    // 보장인원 미포함으로 바뀐 기록에 남은 순번은 지워요 (그 번호가 비어 보이는 원인이 돼요)
    (records || []).filter(v => v.branch === branch && !isCapacityType(v.vacationType) && v.priority != null && v.priority !== "").forEach(v => {
      updates.push(VacFacade.update(v.branch, v.date, v.id, {
        priority: null
      }));
    });
    capacityAll.forEach((v, idx) => {
      const newPriority = idx + 1;
      if (v.priority !== newPriority) {
        updates.push(VacFacade.update(v.branch, v.date, v.id, {
          priority: newPriority
        }));
      }
    });
    return Promise.all(updates).then(() => VacFacade.getByDate(dateStr, branch));
  }).then(freshRecords => {
    // 그날이 속한 달의 달력 캐시를 지워둬요 - 순번이 바뀐 채로 캐시가 오래 남지 않게
    if (freshRecords && onDone) onDone(freshRecords);
  }).catch(err => console.error("순번 재정렬 실패:", err));
}

// 새 기록에 붙일 다음 순번 - 기록 수와 가장 큰 번호 중 큰 쪽 + 1 (빈 번호·중복이 있어도 겹치지 않게)
function nextPriorityFor_(records, branch) {
  const caps = (records || []).filter(v => v.branch === branch && isCapacityType(v.vacationType));
  return Math.max(caps.length, caps.reduce((m, v) => Math.max(m, Number(v.priority) || 0), 0)) + 1;
}

// 순번 끼워넣기 - 한 사람의 순번을 newPos로 옮기면 사이에 있던 사람들이 한 칸씩 당겨지거나 밀려요.
// 예) 1→4: 기존 2·3·4번이 1·2·3번이 되고 본인이 4번 / 4→1: 기존 1·2·3번이 2·3·4번이 되고 본인이 1번
// 전체 인원보다 큰 번호는 맨 끝 번호로 맞춰요. 최신 데이터를 다시 읽어서 계산하고, 바뀐 사람만 저장해요.
function reorderDayPriority_(record, newPos, onDone) {
  const branch = record.branch;
  const dateStr = record.date;
  return VacFacade.getByDate(dateStr, branch).then(records => {
    const capacityAll = (records || []).filter(v => v.branch === branch && isCapacityType(v.vacationType)).sort((a, b) => {
      const pa = a.priority != null && a.priority !== "" ? Number(a.priority) : Infinity;
      const pb = b.priority != null && b.priority !== "" ? Number(b.priority) : Infinity;
      if (pa !== pb) return pa - pb;
      const ta = timestampToMillis_(a.createdAt);
      const tb = timestampToMillis_(b.createdAt);
      if (ta == null && tb == null) return (a.name || "").localeCompare(b.name || "");
      if (ta == null) return 1;
      if (tb == null) return -1;
      if (ta !== tb) return ta - tb;
      return (a.name || "").localeCompare(b.name || "");
    });
    const idx = capacityAll.findIndex(v => v.id === record.id);
    if (idx === -1) throw new Error("기록을 찾지 못했어요. 새로고침 후 다시 시도해주세요.");
    const [moving] = capacityAll.splice(idx, 1);
    const pos = Math.min(Math.max(1, newPos), capacityAll.length + 1);
    capacityAll.splice(pos - 1, 0, moving);
    const updates = [];
    capacityAll.forEach((v, i) => {
      if (v.priority !== i + 1) {
        updates.push(VacFacade.update(v.branch, v.date, v.id, {
          priority: i + 1
        }));
      }
    });
    return Promise.all(updates).then(() => VacFacade.getByDate(dateStr, branch)).then(fresh => {
      if (fresh && onDone) onDone(fresh, pos);
      return pos;
    });
  });
}

// 보장휴가(연차·분지 등)를 순번(priority) 순서로 먼저, 미보장(청휴·병가·노조 등)은 그 아래로 정렬 - 여러 곳에서 재사용
function sortRecordsForDisplay(records) {
  return [...records].sort((a, b) => {
    const groupA = isCapacityType(a.vacationType) ? 0 : 1;
    const groupB = isCapacityType(b.vacationType) ? 0 : 1;
    if (groupA !== groupB) return groupA - groupB;
    const pa = a.priority != null ? a.priority : Infinity;
    const pb = b.priority != null ? b.priority : Infinity;
    if (pa !== pb) return pa - pb;
    return (a.name || "").localeCompare(b.name || "");
  });
}

// 충당 현황 유고현황·문서 유고내역 순서 - 휴가현황과 똑같이 (보장인원 포함 → 미포함, 신청 순번). 임시·특수 근무는 맨 뒤
function yugoOrder_(needs) {
  return (needs || []).map((n, i) => ({
    n,
    i
  })).sort((a, b) => (a.n.special ? 1 : 0) - (b.n.special ? 1 : 0) || (a.n.ord != null ? a.n.ord : 1e6) - (b.n.ord != null ? b.n.ord : 1e6) || a.i - b.i).map(x => x.n);
}
const HYU_HL_BG_ = "#f9dcdc"; // 휴충당 표시 - 줄 전체가 아니라 글자에만 형광펜처럼 (문서의 요일 표시와 같은 방식)
const HYU_MK_ = {
  background: HYU_HL_BG_,
  padding: "0 4px",
  borderRadius: "3px",
  WebkitBoxDecorationBreak: "clone",
  boxDecorationBreak: "clone"
};
const hyuMark_ = (on, child) => on && child != null && child !== "" ? /*#__PURE__*/React.createElement("span", {
  style: HYU_MK_
}, child) : child;

// 휴충당 신청 목록 정렬 우선순위 - 팀 규정상 정해진 순서예요 (교번 번호 크기순이 아니에요)
const HYUCHUNGDANG_DIA_PRIORITY = ["휴5", "휴6", "휴10", "휴11", "휴13", "휴14", "휴1", "휴2", "휴3", "휴4", "휴7", "휴8", "휴9", "휴12", "휴15"];
function hyuchungdangPriorityIndex_(dia) {
  const idx = HYUCHUNGDANG_DIA_PRIORITY.indexOf(String(dia || "").trim());
  return idx === -1 ? HYUCHUNGDANG_DIA_PRIORITY.length : idx; // 목록에 없는 값은 맨 뒤로
}
function sortHyuchungdangForDisplay(requests) {
  return [...requests].sort((a, b) => {
    const pa = hyuchungdangPriorityIndex_(a.originalDia);
    const pb = hyuchungdangPriorityIndex_(b.originalDia);
    if (pa !== pb) return pa - pb;
    return (a.name || "").localeCompare(b.name || "", "ko");
  });
}

// 2026년 공휴일 폴백 목록 (API 호출 실패/오프라인 시에만 사용)
const FALLBACK_HOLIDAYS_2026 = new Set(["2026-01-01", "2026-02-16", "2026-02-17", "2026-02-18", "2026-03-01", "2026-03-02", "2026-05-05", "2026-05-24", "2026-05-25", "2026-06-03", "2026-06-06", "2026-07-17", "2026-08-15", "2026-08-17", "2026-09-24", "2026-09-25", "2026-09-26", "2026-10-03", "2026-10-05", "2026-10-09", "2026-12-25"]);

// 수동으로 추가하는 공휴일 (임시공휴일, 선거일 등 API가 놓치는 날짜)
// ⚠️ 필요할 때 이 배열에 "YYYY-MM-DD" 형식으로 날짜만 추가하면 돼요. API 성공 여부와 무관하게 항상 적용됩니다.
// Nager.Date API가 2026년 데이터(제헌절 재지정, 개천절 대체공휴일 등)를 놓치는 경우가 확인되어,
// 2026년 공휴일 전체를 API 결과와 무관하게 항상 보장되도록 넣어뒀어요.
const MANUAL_HOLIDAYS = ["2026-01-01", "2026-02-16", "2026-02-17", "2026-02-18", "2026-03-01", "2026-03-02", "2026-05-05", "2026-05-24", "2026-05-25", "2026-06-03", "2026-06-06", "2026-07-17", "2026-08-15", "2026-08-17", "2026-09-24", "2026-09-25", "2026-09-26", "2026-10-03", "2026-10-05", "2026-10-09", "2026-12-25"];

// API가 잘못 포함시키는 날짜(실제로는 근무일)를 매년 자동 제외
// 제헌절(7/17): 2008년~2025년엔 법정 공휴일이 아니었지만, 2026년 2월 법 개정으로 재지정되어
// 2026년 5월 11일 시행 이후(즉 2026년 7월 17일부터)는 다시 정식 공휴일이에요. 그래서 2026년 이후는 제외하지 않아요.
function isExcludedFakeHoliday(dateStr) {
  const isJeheonjeol = dateStr.endsWith("-07-17");
  if (!isJeheonjeol) return false;
  const year = parseInt(dateStr.slice(0, 4), 10);
  return year < 2026; // 2026년 이전 제헌절만 "가짜 공휴일"로 제외
}

// 연도별 공휴일을 Nager.Date API에서 자동 조회 (실패 시 폴백 사용, 2026년 외 연도는 빈 목록)
// + MANUAL_HOLIDAYS는 항상 합쳐서 반환, isExcludedFakeHoliday는 항상 제외
const holidayCache = {};
function fetchHolidays(year) {
  if (holidayCache[year]) return holidayCache[year];
  const manualForYear = MANUAL_HOLIDAYS.filter(d => d.startsWith(String(year)));
  const promise = fetch(`https://date.nager.at/api/v3/PublicHolidays/${year}/KR`).then(res => {
    if (!res.ok) throw new Error("holiday fetch failed");
    return res.json();
  }).then(list => {
    const dates = list.map(h => h.date).filter(d => !isExcludedFakeHoliday(d));
    return new Set([...dates, ...manualForYear]);
  }).catch(() => {
    const base = year === 2026 ? FALLBACK_HOLIDAYS_2026 : new Set();
    return new Set([...base, ...manualForYear].filter(d => !isExcludedFakeHoliday(d)));
  });
  holidayCache[year] = promise;
  return promise;
}
function getDayType(dateStr, holidaySet) {
  const d = new Date(dateStr + "T00:00:00");
  const day = d.getDay(); // 0=일 6=토
  if (holidaySet && holidaySet.has(dateStr) || day === 0) return "휴일";
  if (day === 6) return "토요일";
  return "평일";
}

// 토요일/휴일엔 일부 DIA가 운휴(운행이 없음)라서 그 사람은 비게 돼요 - 이걸 S1,S2...로 불러요.
const S_CODE_MAP = {
  경산: {
    토요일: ["20d"],
    휴일: ["17d", "18d", "19d", "20d"]
  }
};

// 안내문구에 "20d(S4)"처럼 참고용으로 같이 보여줄 때 쓰는 함수 - 실제 신청/저장되는 값은
// 절대 안 건드리고, 순전히 "사람이 읽는 문구"에만 괄호로 덧붙여요.
function withSLabel(branch, dateStr, rawCode, holidaySet) {
  const clean = String(rawCode || "").trim();
  if (!clean) return clean;
  // 저장된 값이 "18d"든, 예전에 잘못 들어간 "S2"든 - 일단 항상 실제 코드로 맞춘 다음에 라벨을 붙여요.
  // 이렇게 하면 Firestore 데이터를 직접 안 고쳐도, 화면엔 항상 "18d(S2)" 형태로 통일해서 보여줄 수 있어요.
  const actualCode = normalizeSInput_(branch, dateStr, clean, holidaySet);
  const dayType = getDayType(dateStr, holidaySet);
  const sDiaOrder = S_CODE_MAP[branch] && S_CODE_MAP[branch][dayType] || [];
  const idx = sDiaOrder.indexOf(actualCode);
  if (idx === -1) return actualCode;
  return `${actualCode}(S${idx + 1})`;
}

// 달력칸처럼 좁은 곳에서 쓸 때 - "S4"만 따로 반환해서, 코드보다 작은 글씨로 붙여 넣을 수 있게 해요.
// (withSLabel처럼 한 문자열로 합치면 "20d(S4)"가 칸 너비보다 길어져서 "20d..."로 잘려버려요)
function getSLabelOnly(branch, dateStr, rawCode, holidaySet) {
  const clean = String(rawCode || "").trim();
  if (!clean) return null;
  const actualCode = normalizeSInput_(branch, dateStr, clean, holidaySet);
  const dayType = getDayType(dateStr, holidaySet);
  const sDiaOrder = S_CODE_MAP[branch] && S_CODE_MAP[branch][dayType] || [];
  const idx = sDiaOrder.indexOf(actualCode);
  return idx === -1 ? null : `S${idx + 1}`;
}

// withSLabel의 반대 방향 - 사람이 참고용 라벨("S2")을 실제 코드인 줄 알고 그대로 입력했을 때,
// 저장 직전에 원래 코드("18d")로 자동 교정해요. "S"로 시작하지 않는 입력은 그대로 둬요.
function normalizeSInput_(branch, dateStr, rawInput, holidaySet) {
  const clean = String(rawInput || "").trim();
  const m = /^S(\d+)$/i.exec(clean);
  if (!m) return clean;
  const dayType = getDayType(dateStr, holidaySet);
  const sDiaOrder = S_CODE_MAP[branch] && S_CODE_MAP[branch][dayType] || [];
  const idx = parseInt(m[1], 10) - 1;
  return sDiaOrder[idx] != null ? sDiaOrder[idx] : clean; // 매칭 안 되면 원래 입력 그대로
}

// 날짜 헤더 표시용 색상 - 토요일은 파란색, 휴일(공휴일·일요일)은 빨간색, 평일은 기본색
function dateHeaderColor(dateStr, holidaySet) {
  const type = getDayType(dateStr, holidaySet);
  if (type === "휴일") return "#e02020";
  if (type === "토요일") return "#1a73e8";
  return undefined;
}

// 경산 전용: "3왕복"에 해당하는 교번(DIA) - 평일은 3d·6d, 토요일은 3d.
// 부담이 큰 근무라 기관사들끼리 가급적 휴가를 안 내기로 한 약속이 있어요 (강제는 아니고 안내만).
const THREE_ROUND_TRIP_CODES = {
  평일: ["3d", "6d"],
  토요일: ["3d"]
};
function isThreeRoundTripCode(dateStr, dia, holidaySet) {
  const dayType = getDayType(dateStr, holidaySet);
  const codes = THREE_ROUND_TRIP_CODES[dayType];
  if (!codes) return false;
  return codes.includes(String(dia || "").trim());
}
const GUARANTEE_BY_BRANCH = {
  경산: {
    평일: 4,
    토요일: 5,
    휴일: 7
  }
};

// 소속별 "야간" 근무 교번 - 다음날 자동으로 "비번"이 되는 근무.
// 다음날 정원이 이미 다 찼어도, 전날 야간을 신청한 사람 몫으로 비번 자리가 자동으로 하나 열려야 해요.
// 하드코딩 없이 교번틀(GYOBUN_ORDER) 데이터에서 자동으로 찾아요: 어떤 코드 X의 짝(X+"~", 또는
// X가 "d"로 끝나면 그 앞부분+"~")이 같은 교번틀 안에 있으면 X를 "야간"으로 판단해요.
// 예: 25d의 짝 25~가 교번틀에 있으면 25d는 야간 / 대4의 짝 대4~가 있으면 대4도 야간.
function getNightShiftCodeSet(branch) {
  const teamKey = REVERSE_TEAM_MAP[branch];
  const order = GYOBUN_ORDER[teamKey] || [];
  const codeSet = new Set(order.map(c => String(c).trim()));
  const nightSet = new Set();
  order.forEach(raw => {
    const code = String(raw).trim();
    if (!code || code.endsWith("~")) return;
    const base = code.endsWith("d") ? code.slice(0, -1) : code;
    if (codeSet.has(`${base}~`)) nightSet.add(code);
  });
  return nightSet;
}
// 휴휴 교번 - 오늘도 "휴", 다음날도 "휴"인 교번 (야간 휴충당을 해도 다음날 비번이 휴무에 겹쳐 가능해요)
// 번호를 고정하지 않고 교번틀(GYOBUN_ORDER)에서 바로 다음 칸이 "휴"인 "휴" 교번을 자동으로 찾아요.
function getHyuHyuCodeSet(branch) {
  const teamKey = REVERSE_TEAM_MAP[branch];
  const order = (GYOBUN_ORDER[teamKey] || []).map(c => String(c).trim());
  const set = new Set();
  order.forEach((code, i) => {
    const next = order[(i + 1) % order.length];
    if (code.startsWith("휴") && String(next || "").startsWith("휴")) set.add(code);
  });
  return set;
}
function isNightShiftCode(dia, branch) {
  const trimmed = String(dia || "").trim();
  if (!trimmed) return false;
  return getNightShiftCodeSet(branch).has(trimmed);
}

// 야간 근무 신청 시 자동으로 같이 등록/취소되는 "비번" 짝 - 휴가종류 매핑
const NIGHT_COMPANION_TYPE_MAP = {
  연차: "연차비",
  분지: "분지비",
  장재: "장재비",
  병가: "병가비",
  청휴: "청휴비"
};
const NIGHT_COMPANION_TYPES_REVERSE = Object.fromEntries(Object.entries(NIGHT_COMPANION_TYPE_MAP).map(([parent, companion]) => [companion, parent]));

// 오늘 야간 DIA → 다음날 비번 DIA로 변환. 끝이 "d"면 "~"로 바꾸고, 아니면 뒤에 "~"를 붙여요.
// 예: 25d → 25~ / 대4 → 대4~ / 대6 → 대6~
function nightDiaToOffDutyDia(dia) {
  const trimmed = String(dia || "").trim();
  if (/d$/.test(trimmed)) return trimmed.slice(0, -1) + "~";
  return trimmed + "~";
}

// 비번 DIA("25~", "대4~") → 전날 야간 DIA("25d", "대4"). 교번틀에서 실제 야간 코드인 것만 인정해요.
// 야간 짝이 없는 "~" 코드면 null (그냥 일반 휴가로 처리)
function offDutyDiaToNightDia_(dia, branch) {
  const trimmed = String(dia || "").trim();
  if (!trimmed.endsWith("~")) return null;
  const base = trimmed.slice(0, -1);
  const candidates = [base + "d", base];
  return candidates.find(c => isNightShiftCode(c, branch)) || null;
}

// 비번을 먼저 신청하고 나중에 전날 야간을 신청하는 경우 - 다음날 본인 기록이 "이 야간의 비번"으로
// 볼 수 있는 기록인지 확인해요. (DIA가 "~"로 끝나고, 종류가 야간과 같은 계열: 연차↔연차/연차비 등)
// 맞으면 그 기록을 반환 → 새로 만들지 않고 그 기록을 비번 짝(연차비 등)으로 바꿔서 연결해요.
function findCompatibleOffDutyRecord_(nextDayActive, employeeId, nightType) {
  const companionType = NIGHT_COMPANION_TYPE_MAP[nightType];
  if (!companionType) return null;
  const mine = (nextDayActive || []).filter(v => v.employeeId === employeeId);
  if (mine.length !== 1) return null;
  const r = mine[0];
  const dia = String(r.dia || "").trim();
  if (!dia.endsWith("~")) return null;
  return r.vacationType === nightType || r.vacationType === companionType ? r : null;
}

// 날짜 문자열을 하루 앞/뒤로 이동
function shiftDateStr_(dateStr, delta) {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + delta);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// 야간+비번 짝 기록을 찾아서 반대쪽도 같이 취소해요 (한쪽을 취소하면 반대쪽도 자동 취소).
// - record가 "야간"(연차/분지/장재 + 야간교번)이면 → 다음날 비번(연차비 등) 짝을 찾아 취소
// - record가 "비번"(연차비 등, DIA 끝이 "~")이면 → 전날 야간 짝을 찾아 취소
// onPairCancelled(pairRecord)는 짝이 실제로 취소됐을 때 호출되는 콜백 (화면 상태 갱신용).
function cancelNightPairIfAny(record, onPairCancelled) {
  // DIA 표기(25d/25~ 등)에 의존하지 않고, "휴가종류가 연차·분지·장재 ↔ 연차비·분지비·장재비"이고
  // 같은 직원ID로 바로 다음날/전날에 있으면 짝으로 판단해요. (연차비 등은 애초에 야간 다음날
  // 비번 용도로만 쓰여서 DIA 표기가 시트마다 달라도 안전하게 짝을 찾을 수 있어요)
  let pairDate = null;
  let expectCompanion = null;
  if (NIGHT_COMPANION_TYPE_MAP[record.vacationType]) {
    pairDate = shiftDateStr_(record.date, 1);
    expectCompanion = true;
  } else if (NIGHT_COMPANION_TYPES_REVERSE[record.vacationType]) {
    pairDate = shiftDateStr_(record.date, -1);
    expectCompanion = false;
  }
  if (!pairDate) return Promise.resolve(null);

  // 문서 ID를 추측하지 않고, 그 날짜 기록 중 같은 직원ID를 찾아요.
  // (본인이 앱에서 직접 신청한 건 "직원ID_날짜" 고정ID지만, 가져오기/대신기록으로 들어온 건
  //  Firestore가 임의로 만든 ID라서 ID 추측 방식으로는 못 찾기 때문)
  return VacFacade.getByDate(pairDate, record.branch).then(records => {
    const pairRecord = (records || []).find(r => r.employeeId === record.employeeId && r.status !== "취소됨");
    if (!pairRecord) return null;
    const valid = expectCompanion ? !!NIGHT_COMPANION_TYPES_REVERSE[pairRecord.vacationType] : !!NIGHT_COMPANION_TYPE_MAP[pairRecord.vacationType];
    if (!valid) return null;
    return VacFacade.cancel(pairRecord.branch, pairRecord.date, pairRecord.id).then(() => {
      if (onPairCancelled) onPairCancelled(pairRecord);
      return pairRecord;
    });
  }).catch(err => {
    console.error("야간 짝 취소 실패:", err);
    return null;
  });
}

// 야간+비번 짝 기록을 찾아서 반대쪽도 같이 확인(승인) 처리해요 (한쪽을 확인하면 반대쪽도 자동 확인).
// - record가 "야간"(연차/분지/장재 + 야간교번)이면 → 다음날 비번(연차비 등) 짝을 찾아 확인
// - record가 "비번"(연차비 등)이면 → 전날 야간 짝을 찾아 확인
// 이미 확인된 짝이거나 취소된 짝이면 건드리지 않아요.
// onPairConfirmed(pairRecord)는 짝이 실제로 확인됐을 때 호출되는 콜백 (화면 상태 갱신용).
function confirmNightPairIfAny(record, managerName, onPairConfirmed) {
  let pairDate = null;
  let expectCompanion = null;
  if (NIGHT_COMPANION_TYPE_MAP[record.vacationType]) {
    pairDate = shiftDateStr_(record.date, 1);
    expectCompanion = true;
  } else if (NIGHT_COMPANION_TYPES_REVERSE[record.vacationType]) {
    pairDate = shiftDateStr_(record.date, -1);
    expectCompanion = false;
  }
  if (!pairDate) return Promise.resolve(null);
  return VacFacade.getByDate(pairDate, record.branch).then(records => {
    const pairRecord = (records || []).find(r => r.employeeId === record.employeeId && r.status !== "취소됨");
    if (!pairRecord) return null;
    const valid = expectCompanion ? !!NIGHT_COMPANION_TYPES_REVERSE[pairRecord.vacationType] : !!NIGHT_COMPANION_TYPE_MAP[pairRecord.vacationType];
    if (!valid) return null;
    // 짝이 이미 같은 사람으로 확인돼 있으면 손댈 필요 없어요. 그게 아니면(아직 미확인이든,
    // 다른 사람 이름으로 확인돼 있어서 지금 바꾸는 중이든) 항상 이번 확인자로 맞춰줘요 -
    // "최초 확인"과 "확인자 변경" 둘 다 이 한 조건으로 같이 처리돼요.
    if (pairRecord.confirmedBy === managerName) return null;
    return VacFacade.confirm(pairRecord.branch, pairRecord.date, pairRecord.id, managerName).then(() => {
      const confirmedPair = {
        ...pairRecord,
        confirmedBy: managerName
      };
      if (onPairConfirmed) onPairConfirmed(confirmedPair);
      return confirmedPair;
    });
  }).catch(err => {
    console.error("야간 짝 확인 실패:", err);
    return null;
  });
}

/* ------------------------------------------------------------------ */
/* VacFacade - 3단계 전환용 어댑터                                       */
/* USE_DAY_DOCS 스위치 하나로 예전 구조(VacationAPI)/새 구조(VacationDayAPI)*/
/* 중 어디로 보낼지 여기서만 결정해요. 호출하는 쪽 코드는 이 함수들만 쓰면   */
/* 되고, 어느 구조를 쓰는지 신경 안 써도 돼요.                            */
/* 쓰기 계열은 새 구조에서 branch+date가 있어야 문서를 찾을 수 있어서,      */
/* 예전 구조만 쓸 때보다 인자가 하나씩(branch, dateStr) 더 필요해요.       */
/* ------------------------------------------------------------------ */
// 📉 내 휴가현황 읽기 절약 - "올해 1월 1일 ~ 어제" 지난 기록은 하루 한 번만 읽고 폰에 저장해요 (오늘 이후는 매번 새로 읽어요)
// 이 폰에서 휴가 기록을 하나라도 쓰면(신청·취소·수정·확인 등) 저장해둔 걸 바로 지워서 다음에 처음부터 다시 읽어요
const MY_PAST_CACHE_PREFIX = "vac_mypast_v1_";
function clearMyPastCache_(dateStr) {
  // 지난 기록(어제까지)만 저장해 두니, 오늘 이후 날짜를 고친 건 지울 필요가 없어요
  if (dateStr && dateStr >= koreaTodayStr()) return;
  try {
    Object.keys(localStorage).filter(k => k.indexOf(MY_PAST_CACHE_PREFIX) === 0).forEach(k => localStorage.removeItem(k));
  } catch (_) {}
}
function afterVacWrite_(p) {
  return Promise.resolve(p).then(r => {
    clearMyPastCache_();
    return r;
  });
}
// 📉 휴충당 기록 짧은 캐시 - 같은 기간을 2분 안에 다시 열면 방금 읽은 걸 다시 써요 (충당 현황·모아보기·휴충당 관리가 같이 써요)
//  이 기기에서 휴충당을 신청·확정·취소·삭제하면 캐시를 바로 버려서, 내가 바꾼 건 항상 바로 보여요.
//  다른 사람이 바꾼 건 최대 2분 늦게 보일 수 있어요.
const HYU_CACHE_MS_ = 2 * 60 * 1000;
let HYU_CACHE_ = [];
let HYU_CACHE_WRAPPED_ = false;
let HYU_CACHE_GEN_ = 0;
function hyuCacheClear_() {
  HYU_CACHE_ = [];
  HYU_CACHE_GEN_++;
}
function hyuRangeCached_(from, to) {
  const api = window.HyuchungdangAPI;
  if (!HYU_CACHE_WRAPPED_ && api) {
    HYU_CACHE_WRAPPED_ = true;
    Object.keys(api).forEach(k => {
      if (typeof api[k] !== "function" || /^(get|list)/.test(k)) return;
      const orig = api[k];
      api[k] = function () {
        hyuCacheClear_();
        const out = orig.apply(this, arguments);
        if (out && typeof out.then === "function") return out.then(v => {
          hyuCacheClear_();
          return v;
        }, e => {
          hyuCacheClear_();
          throw e;
        });
        return out;
      };
    });
  }
  const now = Date.now();
  HYU_CACHE_ = HYU_CACHE_.filter(c => now - c.at < HYU_CACHE_MS_);
  const hit = HYU_CACHE_.find(c => c.from <= from && c.to >= to);
  if (hit) return Promise.resolve(hit.data.filter(r => (r.date || "") >= from && (r.date || "") <= to));
  const startedAt = now,
    gen = HYU_CACHE_GEN_;
  return api.getByRange(from, to).then(list => {
    const data = list || [];
    // 읽는 사이에 내가 무언가 바꿨으면(캐시가 비워졌으면) 저장하지 않아요
    if (gen === HYU_CACHE_GEN_) HYU_CACHE_.push({
      from,
      to,
      at: startedAt,
      data
    });
    return data.slice();
  });
}
// 💾 충당표 임시저장 - draft:true면 운용끼리만 보는 임시본이고, 교번앱은 pub(마지막 확정본)만 봐요
function fillPubOf_(d) {
  if (!d) return null;
  return d.draft ? d.pub || null : d;
}
function fillStrip_(d) {
  if (!d) return null;
  const {
    draft,
    pub,
    draftAt,
    draftBy,
    ...rest
  } = d;
  return rest;
}
const VacFacade = {
  getByDate(dateStr, branch) {
    return USE_DAY_DOCS ? window.VacationDayAPI.getByDate(dateStr, branch) : window.VacationAPI.getByDate(dateStr, branch);
  },
  getByRange(startStr, endStr, branch) {
    return USE_DAY_DOCS ? window.VacationDayAPI.getByRange(startStr, endStr, branch) : window.VacationAPI.getByRange(startStr, endStr, branch);
  },
  // 짝수달 1일 오픈 직후 1시간 한정으로만 씀 - 그 외에는 절대 호출하지 마세요
  subscribeRange(startStr, endStr, branch, callback) {
    return USE_DAY_DOCS ? window.VacationDayAPI.subscribeRange(startStr, endStr, branch, callback) : window.VacationAPI.subscribeRange(startStr, endStr, branch, callback);
  },
  // 본인 기록만 날짜 범위로 - 새 구조는 소속이 있어야 서버에서 걸러지니 branch가 항상 필요해요
  getMineByRange(employeeId, branch, fromDate, toDate, name) {
    // 자리를 바꿔 번호가 바뀐 사람은, 예전 번호로 남은 기록(이름까지 같은 것)도 같이 보여줘요
    // 같은 번호라도 자리를 바꾸기 전 주인의 기록일 수 있어서, 이름까지 같은 것만 내 기록으로 봐요
    const prevIds = name ? previousIdsOf_(name, branch, employeeId) : [];
    if (USE_DAY_DOCS && name) {
      return window.VacationDayAPI.getByRange(fromDate, toDate, branch).then(records => records.filter(r => r.employeeId === employeeId && (!r.name || r.name === name) || prevIds.includes(r.employeeId) && r.name === name));
    }
    return USE_DAY_DOCS ? window.VacationDayAPI.getMineByRange(employeeId, branch, fromDate, toDate) : window.VacationAPI.getMineByRange(employeeId, fromDate, toDate);
  },
  // 본인 신청 전용 - employeeId당 하루 1건 중복 방지가 자동으로 보장돼요
  // guard(선택): 트랜잭션 안에서 최신 기록으로 정원 등을 최종 검사하는 함수 (신구조에서만 적용)
  addOnce(branch, dateStr, employeeId, record, guard) {
    clearMyPastCache_(dateStr);
    return USE_DAY_DOCS ? window.VacationDayAPI.addOnce(branch, dateStr, employeeId, record, guard) : window.VacationAPI.addOnce(`${employeeId}_${dateStr}`, record);
  },
  // 관리자 대신기록/배정 등 - 같은 사람이 하루에 여러 건 가능
  add(branch, dateStr, record) {
    clearMyPastCache_(dateStr);
    return USE_DAY_DOCS ? window.VacationDayAPI.add(branch, dateStr, record) : window.VacationAPI.add(record);
  },
  update(branch, dateStr, id, patch) {
    clearMyPastCache_(dateStr);
    return USE_DAY_DOCS ? window.VacationDayAPI.update(branch, dateStr, id, patch) : window.VacationAPI.update(id, patch);
  },
  cancel(branch, dateStr, id) {
    clearMyPastCache_(dateStr);
    const p = USE_DAY_DOCS ? window.VacationDayAPI.cancel(branch, dateStr, id) : window.VacationAPI.cancel(id);
    // 🔔 자리가 생겼으면 관심 등록한 사람들에게 알림
    return Promise.resolve(p).then(r => {
      notifyVacancy_(branch, dateStr);
      return r;
    });
  },
  confirm(branch, dateStr, id, managerName) {
    clearMyPastCache_(dateStr);
    return USE_DAY_DOCS ? window.VacationDayAPI.confirm(branch, dateStr, id, managerName) : window.VacationAPI.confirm(id, managerName);
  },
  remove(branch, dateStr, id) {
    clearMyPastCache_(dateStr);
    const p = USE_DAY_DOCS ? window.VacationDayAPI.remove(branch, dateStr, id) : window.VacationAPI.remove(id);
    return Promise.resolve(p).then(r => {
      notifyVacancy_(branch, dateStr);
      return r;
    });
  },
  // 소속 전체 (백업용) - 날짜 제한 없음
  getAll(branch) {
    return USE_DAY_DOCS ? window.VacationDayAPI.getAll(branch) : window.VacationAPI.getAll(branch);
  },
  // 기준일 이전 오래된 기록 정리 (연 1회 자동 실행)
  deleteOlderThan(cutoffDate) {
    return USE_DAY_DOCS ? window.VacationDayAPI.deleteOlderThan(cutoffDate) : window.VacationAPI.deleteOlderThan(cutoffDate);
  },
  // 소속 전체 삭제 (관리자 "전체 초기화" 버튼)
  removeAllForBranch(branch) {
    return USE_DAY_DOCS ? window.VacationDayAPI.removeAllForBranch(branch) : window.VacationAPI.removeAllForBranch(branch);
  },
  // 가져오기(스프레드시트 일괄 저장) - 새 구조에선 날짜별로 묶어서 bulkSetDays로 한 번에 써요.
  // 두 구조 모두 { branch, date, id } 형태로 통일해서 반환해요 - 되돌리기(undo) 때
  // 이 정보 그대로 VacFacade.remove(branch, date, id)를 호출하면 되게요.
  bulkImport(branch, records) {
    if (!USE_DAY_DOCS) {
      return window.VacationAPI.bulkImport(records).then(ids => ids.map((id, i) => ({
        branch: records[i].branch || branch,
        date: records[i].date,
        id
      })));
    }
    const byDate = {};
    const resultRefs = [];
    records.forEach(r => {
      if (!r.date) return;
      if (!byDate[r.date]) byDate[r.date] = {};
      const entryId = `imp_${Math.random().toString(36).slice(2)}${Date.now()}`;
      const {
        status,
        confirmedBy,
        ...rest
      } = r;
      byDate[r.date][entryId] = {
        ...rest,
        status: status || "정상",
        ...(confirmedBy ? {
          confirmedBy,
          confirmedAt: new Date()
        } : {}),
        createdAt: r.createdAt || new Date(),
        updatedAt: new Date()
      };
      resultRefs.push({
        branch: r.branch || branch,
        date: r.date,
        id: entryId
      });
    });
    return window.VacationDayAPI.bulkSetDays(branch, byDate).then(() => resultRefs);
  }
};

// 야간/비번 짝을 조회만 해요 (취소·확인처럼 뭔가 바꾸지 않고, 있는지/뭔지만 확인) - 수정 시
// "짝이 있는지, 있다면 뭘 맞춰줘야 하는지" 판단하는 데 써요.
function findNightPair(record) {
  let pairDate = null;
  let expectCompanion = null;
  if (NIGHT_COMPANION_TYPE_MAP[record.vacationType]) {
    pairDate = shiftDateStr_(record.date, 1);
    expectCompanion = true;
  } else if (NIGHT_COMPANION_TYPES_REVERSE[record.vacationType]) {
    pairDate = shiftDateStr_(record.date, -1);
    expectCompanion = false;
  }
  if (!pairDate) return Promise.resolve(null);
  return VacFacade.getByDate(pairDate, record.branch).then(records => {
    const pairRecord = (records || []).find(r => r.employeeId === record.employeeId && r.status !== "취소됨");
    if (!pairRecord) return null;
    const valid = expectCompanion ? !!NIGHT_COMPANION_TYPES_REVERSE[pairRecord.vacationType] : !!NIGHT_COMPANION_TYPE_MAP[pairRecord.vacationType];
    return valid ? pairRecord : null;
  }).catch(err => {
    console.error("짝 조회 실패:", err);
    return null;
  });
}

// activeRecords: 취소 아닌 전체 기록 (비번 감지는 전체 기록 대상)
// prevDayActiveRecords: 전날의 취소 아닌 전체 기록 (전날 야간 신청으로 인한 비번 자리 자동 오픈 판별용)
// branch: "경산"
// 참고: 오늘/전날의 요일(평일·토요일·휴일)은 각 날짜별로 실제 계산해서 정원표를 조회하기 때문에,
// 평일→토요일, 토요일→휴일, 휴일→평일 등 요일이 바뀌는 경계에서도 별도 분기 없이 자동으로 맞게 처리돼요.
// 야간대기 교번 - 보장인원 포함 야간휴가를 이 대기가 충당하면 그 사람이 다음날 그대로 대기비번(대N~)으로 넘어가서
// 다음날 따로 충당할 자리가 안 생겨요 → 그래서 다음날 휴가 +1이 가능한 거예요.
// 번호를 고정하지 않고 교번틀에서 자동으로 찾아요: 대기비번(대N~)이 있는 대기 = 야간대기,
// 없으면 대기 중 가장 뒷번호. (교번틀을 못 읽었을 때만 아래 기본값을 써요)
const NIGHT_STANDBY_FALLBACK_ = {
  경산: ["대6"]
};
function getNightStandbyCodes_(branch) {
  const teamKey = REVERSE_TEAM_MAP[branch];
  const order = (GYOBUN_ORDER[teamKey] || []).map(c => String(c).trim());
  const standby = order.filter(c => /^대\d+$/.test(c));
  if (!standby.length) return NIGHT_STANDBY_FALLBACK_[branch] || [];
  const withOff = standby.filter(c => order.includes(c + "~"));
  if (withOff.length) return withOff;
  const last = standby.reduce((a, c) => parseInt(c.slice(1), 10) > parseInt(a.slice(1), 10) ? c : a, standby[0]);
  return [last];
}
// 전날 야간대기가 병가·청휴 등 "보장인원 미포함" 휴가로 빠졌는지 - 그날 야간휴가는 주간대기가 충당해야 해서
// 다음날 그 주간대기 자리를 또 충당해야 하니, 다음날 +1을 열지 않아요.
function nightStandbyAbsent_(branch, prevDayActiveRecords) {
  const codes = getNightStandbyCodes_(branch);
  if (!codes.length) return false;
  return (prevDayActiveRecords || []).some(r => codes.includes(String(r.dia || "").trim()) && !isCapacityType(r.vacationType));
}
function gyeongsanCapacity(branch, dateStr, activeRecords, holidaySet, prevDayActiveRecords) {
  const table = GUARANTEE_BY_BRANCH[branch] || GUARANTEE_BY_BRANCH["경산"];
  let base = table[getDayType(dateStr, holidaySet)];
  // 전날 야간대기(대4 등)가 보장인원 미포함 휴가로 빠졌으면 다음날 +1 없음
  if (nightStandbyAbsent_(branch, prevDayActiveRecords)) return base;
  // 엄격 검증: 비번 +1은 "보장인원에 실제로 자리를 차지하는" 비번일 때만 적용해요.
  // - 오늘: 보장인원 포함 종류이면서 비번인 기록 (DIA가 "25~"처럼 "~"로 끝나거나 "비번" 표기, 또는 연차비/분지비/장재비 같은 야간 짝 종류)
  // - 전날: 야간 DIA이면서, 다음날 짝(비번) 종류가 보장인원 포함인 기록 (연차/분지/장재 야간만 해당)
  //   → 병가·청휴·교육 등 보장인원 미포함 야간/비번은 +1을 열지 않아요.
  // 비번 DIA 표기: "25~", "대4~"처럼 끝이 "~" / 예전 가져오기 데이터의 "대6비번" / 야간 짝 종류(연차비 등)
  const hasOffDutyToday = activeRecords.some(r => {
    if (!isCapacityType(r.vacationType)) return false;
    const dia = String(r.dia || "").trim();
    return dia.endsWith("~") || dia.includes("비번") || !!NIGHT_COMPANION_TYPES_REVERSE[r.vacationType];
  });
  const hasNightFromYesterday = (prevDayActiveRecords || []).some(r => {
    if (!isNightShiftCode(r.dia, branch)) return false;
    const companionType = NIGHT_COMPANION_TYPE_MAP[r.vacationType];
    return !!companionType && isCapacityType(companionType);
  });
  if (hasOffDutyToday || hasNightFromYesterday) base += 1;
  return base;
}
function gyeongsanColor(remain) {
  if (remain <= 0) return "#e02020";
  if (remain === 1) return "#f5a623";
  return "#1caa5c";
}
const TYPE_ICON = {
  // 보장인원 포함
  연차: "🏖️",
  연차비: "🏖️",
  분지: "🌴",
  분지비: "🌴",
  장재: "🛌",
  장재비: "🛌",
  지정교번휴무: "🗓️",
  검진공가: "🩺",
  연간지: "🌙",
  돌봄: "🏖️",
  // 보장인원 미포함 (휴충당)
  청휴: "🌿",
  청휴비: "🌿",
  "청휴(탈상)": "🕯️",
  병가: "🏥",
  병가비: "🏥",
  노조: "🤝",
  공란: "⬜",
  교육: "📚",
  출장: "🧳",
  "교휴(공휴)": "📅"
};

// 보장인원에 포함되지 않는(휴충당 처리) 휴가 종류
const NON_CAPACITY_TYPES = ["청휴", "청휴비", "청휴(탈상)", "병가", "병가비", "노조", "공란", "교육", "출장", "교휴(공휴)", "기타"];
const modal = {
  overlay: {
    position: "fixed",
    inset: 0,
    background: "rgba(0,0,0,0.4)",
    display: "flex",
    alignItems: "safe flex-end",
    // 내용이 화면보다 커도(PC 확대 등) 위쪽이 안 잘리고 스크롤로 볼 수 있게
    zIndex: 100,
    overflowY: "auto"
  },
  sheet: {
    background: "#fff",
    width: "100%",
    maxWidth: "480px",
    margin: "0 auto",
    maxHeight: "85vh",
    overflowY: "auto",
    borderRadius: "20px 20px 0 0",
    padding: "20px"
  },
  dateTitle: {
    fontSize: "18px",
    fontWeight: 700,
    marginBottom: "4px"
  },
  countText: {
    fontSize: "14px",
    color: "#1a1a1a",
    fontWeight: 600,
    marginBottom: "16px"
  },
  card: {
    background: "#f8f9fb",
    borderRadius: "12px",
    padding: "12px 14px",
    marginBottom: "8px",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center"
  },
  cancelledCard: {
    opacity: 0.45,
    textDecoration: "line-through"
  },
  name: {
    fontSize: "15px",
    fontWeight: 700
  },
  typeRow: {
    fontSize: "13px",
    color: "#1a1a1a",
    marginTop: "2px"
  },
  dia: {
    fontSize: "14px",
    fontWeight: 700,
    color: "#1b3a5c"
  },
  smallCancelBtn: {
    marginLeft: "10px",
    fontSize: "12px",
    color: "#e02020",
    background: "none",
    border: "none",
    textDecoration: "underline"
  },
  addBtn: {
    width: "100%",
    padding: "14px",
    marginTop: "8px",
    borderRadius: "12px",
    border: "none",
    background: "#1b3a5c",
    color: "#fff",
    fontSize: "15px",
    fontWeight: 700
  },
  closeBtn: {
    width: "100%",
    padding: "14px",
    marginTop: "8px",
    borderRadius: "12px",
    border: "1px solid #ddd",
    background: "#fff",
    color: "#666",
    fontSize: "15px",
    fontWeight: 600
  },
  formRow: {
    marginBottom: "14px"
  },
  label: {
    fontSize: "13px",
    color: "#666",
    marginBottom: "6px",
    display: "block"
  },
  input: {
    width: "100%",
    padding: "12px",
    fontSize: "15px",
    borderRadius: "10px",
    border: "1px solid #ddd"
  },
  typeChips: {
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    marginTop: "8px"
  },
  chip: active => ({
    padding: "8px 14px",
    borderRadius: "999px",
    border: active ? "1px solid #1b3a5c" : "1px solid #ddd",
    background: active ? "#eaf1ff" : "#fff",
    color: active ? "#1b3a5c" : "#666",
    fontSize: "13px",
    fontWeight: 600
  })
};
const VACATION_TYPES = [...CAPACITY_TYPES, ...NON_CAPACITY_TYPES];
const tbl = {
  th: {
    padding: "5px 3px",
    textAlign: "center",
    fontSize: "11px",
    color: "#666",
    whiteSpace: "nowrap"
  },
  td: {
    padding: "7px 4px",
    textAlign: "center",
    verticalAlign: "top",
    fontSize: "13px",
    whiteSpace: "nowrap"
  }
};
function pad2(n) {
  return String(n).padStart(2, "0");
}
function MainScreen({
  currentUser: realCurrentUser,
  employees,
  managers,
  onSwitchUser,
  onRefresh,
  onChangePin
}) {
  const isSuperAdmin = isSuperAdminUser(realCurrentUser);
  // 소속 전환(문양 보기) 기능은 경산 전용 앱이 되면서 없앴어요 - 아래 조건문들 호환용으로 항상 false
  const ghosting = false;
  // 슈퍼관리자(권재림)는 "운용" 버튼으로 기관사↔운용 화면을 자유롭게 오갈 수 있어요.
  // 운용으로 등록돼있지 않아도 이 토글로 운용 화면(대신 기록·확인·휴충당 관리 등)에 들어갈 수 있어요.
  // 🔄 새로고침 뒤에도 "운용 중" 상태를 그대로 이어가요
  const [actingAsManager, setActingAsManager] = useState(() => {
    const v = !!window.__keepActingAsManager;
    window.__keepActingAsManager = false;
    return v;
  });
  const currentUser = realCurrentUser;
  const isAdmin = isAdminUser(currentUser);
  // 슈퍼관리자·관리자(권세환 등)는 운용 화면으로 전환할 수 있어요
  const canActAsManager = isSuperAdmin || isAdminUser(currentUser) || isFillTester_(currentUser);
  const isMidManager = isMidManagerUser(currentUser, managers) || canActAsManager && actingAsManager;
  // 🆕 자리 변경 적용일이 지났으면, 관리자·운용이 앱을 켤 때 그 사람들 기록을 새 자리 번호로 자동 정리해요
  useEffect(() => {
    if (!(isAdmin || isSuperAdmin || isMidManagerUser(currentUser, managers))) return;
    const branch = currentUser && currentUser.branch;
    if (!branch) return;
    if (!employees || !employees.length) return;
    waitForFirestore().then(() => migrateDueRosterChanges_(branch, employees)).then(done => {
      if (done && done.length) {
        const names = [...new Set(done.map(m => m.name))].join(", ");
        alert(`자리 변경 적용일이 지나서 기록을 새 자리 번호로 정리했어요.\n(${names})`);
      }
    }).catch(err => {
      console.error("자리 변경 기록 정리 실패:", err);
      alert("자리 변경 후 직원번호 자동 정리에 실패했어요.\n관리자 메뉴 → 교번 변경 예약에서 '지금 정리'를 눌러주세요.\n\n" + (err && err.message ? err.message : err));
    });
  }, [currentUser && currentUser.id, managers.length, (employees || []).length]);
  // 🆕 관리자 알림 - PIN 재설정 요청·승인 대기가 있으면 앱 열 때 알려주고, ⚙️관리자 버튼에 숫자를 띄워요
  const [adminAlert, setAdminAlert] = useState({
    reset: 0,
    pending: 0
  });
  const loadAdminAlert_ = (showPopup) => {
    if (!(isAdmin || isSuperAdmin)) return;
    const branch = currentUser && currentUser.branch;
    if (!branch || !window.ApprovalAPI || !window.ApprovalAPI.listResetRequests) return;
    waitForFirestore().then(() => Promise.all([window.ApprovalAPI.listResetRequests(), window.ApprovalAPI.listPending()])).then(([resetList, pendingList]) => {
      const reset = (resetList || []).filter(p => p.branch === branch && p.resetRequest).length;
      const pending = (pendingList || []).filter(p => p.branch === branch && !p.resetRequest).length;
      setAdminAlert({
        reset,
        pending
      });
      if (showPopup && (reset || pending)) {
        const lines = [];
        if (reset) lines.push(`🔑 PIN 재설정 요청 ${reset}건`);
        if (pending) lines.push(`⏳ 승인 대기 ${pending}건`);
        alert(`${lines.join("\n")}\n\n⚙️ 관리자 → 승인 관리에서 확인해주세요.`);
      }
    }).catch(err => console.error("관리자 알림 확인 실패:", err));
  };
  useEffect(() => {
    loadAdminAlert_(true);
  }, [currentUser && currentUser.id, isAdmin, isSuperAdmin]);
  const adminAlertCount = adminAlert.reset + adminAlert.pending;
  const [showAdmin, setShowAdmin] = useState(false);
  const [showManagerAdmin, setShowManagerAdmin] = useState(false);
  const [showImportTest, setShowImportTest] = useState(false);
  const [showMyVacations, setShowMyVacations] = useState(false);
  const [showGuide, setShowGuide] = useState(false); // 📖 사용법
  const [showLotteryAdmin, setShowLotteryAdmin] = useState(false); // 명절 추첨 관리 (관리자)
  const [showLotteryApply, setShowLotteryApply] = useState(false); // 명절 추첨 응모 (기관사)
  const [lotteryOpenNow, setLotteryOpenNow] = useState(false); // 지금 명절 응모 기간인지
  const [lotteryBanner, setLotteryBanner] = useState(null); // 달력 위 명절 응모 배너 { kind: "open"|"applied"|"result", event }
  // 🆕 명절 추첨 날짜 (내 소속, 아직 안 끝난 명절) - 일반 신청의 야간·비번 자동 짝이 명절 날짜로 넘어가지 않게 막을 때 써요
  const [lotteryDates, setLotteryDates] = useState(() => new Set());
  useEffect(() => {
    if (!currentUser || !currentUser.branch) return;
    waitForFirestore().then(() => loadCachedList(LOTTERY_EVENTS_CACHE_KEY, LOTTERY_EVENTS_CACHE_TTL_MS, () => window.LotteryAPI.listEvents())).then(events => {
      const today = koreaTodayStr();
      const set = new Set();
      (events || []).filter(e => e.branch === currentUser.branch && lotteryEventLastDate_(e) >= today).forEach(e => (e.dates || []).forEach(d => d && d.date && set.add(d.date)));
      setLotteryDates(set);
    }).catch(err => console.error("명절 날짜 조회 실패:", err));
  }, [currentUser && currentUser.branch]);
  const [showHyuchungdangAdmin, setShowHyuchungdangAdmin] = useState(false); // 휴충당 관리 (관리자, 경산 전용)
  // 🆕 충당 현황 - 시험 기간에는 운용 + 관리자만 써요. 관리자 메뉴 "전체 공개"를 켜면 모든 운용에게 보여요.
  const [showFillStatus, setShowFillStatus] = useState(false);
  const [fillConfigLoaded_, setFillConfigLoaded_] = useState(false);
  const [fillConfig, setFillConfig] = useState({
    published: false
  });
  const fillCfgNeeded_ = isSuperAdmin || isAdmin || isFillTester_(currentUser) || isMidManagerUser(currentUser, managers);
  useEffect(() => {
    if (currentUser.branch !== "경산" || !fillCfgNeeded_ || fillConfigLoaded_) return; // 기관사 화면엔 충당 현황이 없어서 안 읽어요
    waitForFirestore().then(() => window.FillAPI && window.FillAPI.getConfig()).then(cfg => {
      if (cfg) setFillConfig(cfg);
      setFillConfigLoaded_(true);
    }).catch(err => console.error("충당 현황 설정 불러오기 실패:", err));
  }, [fillCfgNeeded_]);
  // 시험 기간: 운용 + 관리자에게 보여요 (교번앱 반영·알림도 이 사람들만 - 아래 previewNames). 기관사는 안 보여요.
  const canSeeFill = currentUser.branch === "경산" && !!window.FillAPI && (isSuperAdmin || isAdmin || isFillTester_(currentUser) || isMidManagerUser(currentUser, managers) || !!fillConfig.published);
  // 교번앱 반영·알림 대상(관리자 + 운용 + 시험 참여자) 명단을 충당 설정 문서에 맞춰둬요 - 교번앱이 이 명단을 읽어요
  useEffect(() => {
    if (!fillConfigLoaded_ || !window.FillAPI || !(isSuperAdmin || isAdmin || isFillTester_(currentUser) || isMidManagerUser(currentUser, managers))) return;
    if (!(managers || []).length) return; // 운용 명단을 아직 못 불러왔으면 기다려요 (빈 명단으로 덮어쓰지 않게)
    const names = [...ADMIN_NAMES.filter(a => a.branch === "경산").map(a => a.name), ...FILL_TESTERS, ...(managers || []).filter(m => m.branch === "경산").map(m => m.name)].filter((n, i, arr) => n && arr.indexOf(n) === i).sort((a, b) => a.localeCompare(b, "ko"));
    const cur = (fillConfig.previewNames || []).slice().sort((a, b) => a.localeCompare(b, "ko"));
    if (names.join(",") === cur.join(",")) return;
    window.FillAPI.setConfig({
      previewNames: names
    }).then(() => setFillConfig(prev => ({
      ...prev,
      previewNames: names
    }))).catch(err => console.warn("충당 시험 명단 저장 실패:", err));
  }, [fillConfigLoaded_, managers, fillConfig.previewNames]);
  // 🔁 경산 야간대기 이름 통일(대4 → 대6) - 슈퍼관리자가 앱을 켤 때 한 번만 자동으로 기록을 바꿔요 (끝나면 다시는 안 돌아요)
  useEffect(() => {
    if (!fillConfigLoaded_ || !isSuperAdmin || currentUser.branch !== "경산" || !window.FillAPI || fillConfig.dia46Done) return;
    if (window.__dia46Running) return;
    window.__dia46Running = true;
    migrateKsDia46_().then(r => window.FillAPI.setConfig({
      dia46Done: true,
      dia46At: new Date().toISOString(),
      dia46Result: r
    }).then(() => {
      setFillConfig(prev => ({
        ...prev,
        dia46Done: true
      }));
      alert(`🔁 야간대기 대4 → 대6 기록 변환 완료 ✅\n휴가 기록 ${r.vac}건 · 휴충당 ${r.hyu}건 · 충당 현황 ${r.fill}일`);
    })).catch(err => {
      console.error("대4 → 대6 변환 실패:", err);
      alert("대4 → 대6 기록 변환 중 오류가 났어요. 앱을 다시 켜면 다시 시도해요.\n" + (err && err.message || err));
    }).finally(() => {
      window.__dia46Running = false;
    });
  }, [fillConfigLoaded_, fillConfig.dia46Done]);
  const toggleFillPublished = () => {
    const next = !fillConfig.published;
    if (!confirm(next ? "충당 현황을 모든 운용에게 공개할까요?\n(교번앱도 모든 사람에게 충당 교번이 반영돼요)" : "충당 현황 공개를 끌까요?\n(다시 권재림님만 보이고, 교번앱 반영도 권재림님만 돼요)")) return;
    window.FillAPI.setConfig({
      published: next
    }).then(() => {
      setFillConfig(prev => ({
        ...prev,
        published: next
      }));
      alert(next ? "전체 공개했어요." : "공개를 껐어요.");
    }).catch(err => alert("변경 실패: " + (err && err.message ? err.message : err)));
  };
  const [showAdminMenu, setShowAdminMenu] = useState(false); // 관리자 메뉴 모음
  const [showRosterChange, setShowRosterChange] = useState(false); // 교번 변경 예약 (관리자)
  const [showDataReset, setShowDataReset] = useState(false); // 데이터 초기화·수동 백업
  const [lastBackupText, setLastBackupText] = useState("확인 중...");

  // 관리자 메뉴를 열 때마다 마지막 백업 시각을 최신으로 다시 확인해요
  useEffect(() => {
    if (!showAdminMenu) return;
    let cancelled = false;
    waitForFirestore().then(() => {
      if (!window.SystemAPI || typeof window.SystemAPI.getBackupMeta !== "function") {
        throw new Error("no-system-api");
      }
      return window.SystemAPI.getBackupMeta();
    }).then(meta => {
      var _meta$lastBackupAt;
      if (cancelled) return;
      const ms = meta !== null && meta !== void 0 && (_meta$lastBackupAt = meta.lastBackupAt) !== null && _meta$lastBackupAt !== void 0 && _meta$lastBackupAt.toMillis ? meta.lastBackupAt.toMillis() : null;
      if (!ms) {
        setLastBackupText("아직 백업된 적 없어요");
        return;
      }
      const diffDays = Math.floor((Date.now() - ms) / (24 * 60 * 60 * 1000));
      const d = new Date(ms);
      const dateStr = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
      setLastBackupText(diffDays <= 0 ? `${dateStr} (오늘)` : `${dateStr} (${diffDays}일 전)`);
    }).catch(() => {
      if (!cancelled) setLastBackupText("확인 실패");
    });
    return () => {
      cancelled = true;
    };
  }, [showAdminMenu]);
  const [showEtiquetteNotice, setShowEtiquetteNotice] = useState(true); // 로그인할 때마다 한 번 안내
  const [upcomingUnconfirmed, setUpcomingUnconfirmed] = useState([]); // 5일 이내 & 아직 미확인인 내 신청 건
  const [lotteryResultsToShow, setLotteryResultsToShow] = useState([]); // 아직 확인 안 한 명절 추첨 결과
  const [hyuchungdangResultsToShow, setHyuchungdangResultsToShow] = useState([]); // 아직 확인 안 한 휴충당 확정 결과
  const [branchUpcomingUnconfirmed, setBranchUpcomingUnconfirmed] = useState([]); // 운용용 - 소속 전체의 5일 이내 미확인 신청
  const [adjacentRecords, setAdjacentRecords] = useState({
    prev: [],
    next: []
  }); // 운용용 - 전날/다음날 요약

  // 경산 전용 - "전날 낮12시" ~ "오픈 당일 오전 9시"(오픈 시각)까지 공지
  const evenMonthOpenInfo = (() => {
    if (currentUser.branch !== "경산") return null;
    const nowUtcMs = Date.now() + new Date().getTimezoneOffset() * 60000;
    const nowKst = new Date(nowUtcMs + 9 * 60 * 60000);
    const hour = nowKst.getHours();
    const minute = nowKst.getMinutes();
    const isEvenMonthFirst = d => d.getDate() === 1 && (d.getMonth() + 1) % 2 === 0;
    const todayLocal = new Date(nowKst.getFullYear(), nowKst.getMonth(), nowKst.getDate());
    let openDate = null;
    let isOpeningToday = false;
    if (isEvenMonthFirst(todayLocal) && hour < 9) {
      // 오픈 당일 오전 9시 전까지 (08:59까지 표시, 09:00부터 사라짐)
      openDate = todayLocal;
      isOpeningToday = true;
    } else {
      const tomorrow = new Date(todayLocal);
      tomorrow.setDate(tomorrow.getDate() + 1);
      if (isEvenMonthFirst(tomorrow) && hour >= 12) {
        // 오픈 전날 낮12시부터
        openDate = tomorrow;
        isOpeningToday = false;
      }
    }
    if (!openDate) return null;
    const openMonth = openDate.getMonth() + 1;
    const openYear = openDate.getFullYear();
    const wrap = (m, y) => m > 12 ? {
      m: m - 12,
      y: y + 1
    } : {
      m,
      y
    };
    const next1 = wrap(openMonth + 1, openYear);
    const next2 = wrap(openMonth + 2, openYear);
    return {
      openMonth,
      openYear,
      isOpeningToday,
      next1Month: next1.m,
      next1Year: next1.y,
      next2Month: next2.m,
      next2Year: next2.y
    };
  })();
  // PC(넓은 화면)인지 감지 - index.html의 PC용 zoom 미디어쿼리와 같은 640px 기준
  const [isWideScreen, setIsWideScreen] = useState(typeof window !== "undefined" && window.innerWidth >= 640);
  useEffect(() => {
    const onResize = () => setIsWideScreen(window.innerWidth >= 640);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // PC 3칸 모드에서 - 마우스로 날짜 모달 창을 드래그해서 옮기고, 아래쪽으로만 높이를 조절
  // (스와이프 애니메이션과 동일하게, 리렌더 없이 DOM을 직접 움직여서 끊김 없이 부드럽게)
  // 기본 위치는 left:50%+transform, top:vh 같은 CSS 단위로 잡아요 - window.innerWidth 같은 JS 계산값을
  // 쓰면 브라우저 화면 배율(줌)이 바뀔 때 리렌더가 안 일어나 위치가 어긋날 수 있어서, 브라우저가 항상
  // 알아서 다시 계산해주는 CSS 단위를 써요. 드래그한 만큼만 추가로 옮겨요.
  const DAY_MODAL_DEFAULT_W = 1498; // 너비는 고정 (1152에서 30% 추가 증가)
  const [dragPos, setDragPos] = useState({
    x: 0,
    y: 0
  });
  const dragStateRef = useRef({
    dragging: false,
    startX: 0,
    startY: 0,
    baseX: 0,
    baseY: 0
  });
  const dayModalSheetRef = useRef(null); // 크기 조절 시 현재 크기를 재는 용도
  const [heightOverride, setHeightOverride] = useState(null); // 직접 조절한 높이(px, null이면 기본 76vh), 너비는 항상 고정
  const resizeStateRef = useRef({
    resizing: false,
    startY: 0,
    startH: 0
  });
  const dayModalWidth = DAY_MODAL_DEFAULT_W;
  const dayModalHeightStyle = heightOverride != null ? `${heightOverride}px` : "94vh";
  const handleDragStart = e => {
    dragStateRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      baseX: dragPos.x,
      baseY: dragPos.y
    };
  };
  const handleResizeStart = e => {
    e.stopPropagation();
    const rect = dayModalSheetRef.current ? dayModalSheetRef.current.getBoundingClientRect() : null;
    resizeStateRef.current = {
      resizing: true,
      startY: e.clientY,
      startH: rect ? rect.height : 600
    };
  };
  useEffect(() => {
    let rafId = null;
    let pendingEvent = null;
    const applyFrame = () => {
      rafId = null;
      const e = pendingEvent;
      if (!e || !dayModalSheetRef.current) return;
      const d = dragStateRef.current;
      if (d.dragging) {
        const x = d.baseX + (e.clientX - d.startX);
        const y = d.baseY + (e.clientY - d.startY);
        dayModalSheetRef.current.style.transform = `translate(calc(-50% + ${x}px), ${y}px)`;
      }
      const r = resizeStateRef.current;
      if (r.resizing) {
        const nextH = Math.max(300, r.startH + (e.clientY - r.startY));
        dayModalSheetRef.current.style.height = `${nextH}px`;
      }
    };
    const onMove = e => {
      if (!dragStateRef.current.dragging && !resizeStateRef.current.resizing) return;
      pendingEvent = e;
      if (rafId == null) rafId = requestAnimationFrame(applyFrame);
    };
    const onUp = e => {
      if (dragStateRef.current.dragging) {
        dragStateRef.current.dragging = false;
        setDragPos({
          x: dragStateRef.current.baseX + (e.clientX - dragStateRef.current.startX),
          y: dragStateRef.current.baseY + (e.clientY - dragStateRef.current.startY)
        });
      }
      if (resizeStateRef.current.resizing) {
        resizeStateRef.current.resizing = false;
        const rs = resizeStateRef.current;
        const nextH = Math.max(300, rs.startH + (e.clientY - rs.startY));
        setHeightOverride(nextH);
      }
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (rafId != null) cancelAnimationFrame(rafId);
    };
  }, []);

  // 본인 기록 찾기 - 이름+소속으로 우선 찾아요 (스프레드시트에서 "직원ID는 고정, 이름을 서로
  // 바꿔서 자리를 교체하는" 운영 방식과 맞추기 위해서예요 - 교번앱도 이 방식으로 동작해요).
  // 혹시 이름이 명단에서 아예 안 보이면 ID로도 한 번 더 찾아봐요 (최후의 안전장치).
  const myRosterEntry = (employees || []).find(e => e.name === currentUser.name && e.branch === currentUser.branch) || (employees || []).find(e => e.id === currentUser.id);
  const myCode = (myRosterEntry === null || myRosterEntry === void 0 ? void 0 : myRosterEntry.code) || "";
  const myBaseCode = (myRosterEntry === null || myRosterEntry === void 0 ? void 0 : myRosterEntry.baseCode) || "";
  const myTeamKey = REVERSE_TEAM_MAP[currentUser.branch];
  const myOrder = GYOBUN_ORDER[myTeamKey] || [];

  // "대신 기록" DIA 드롭다운용 - 교번틀 코드 목록 (자기 소속 기준)
  const managerBranchEmployees = (employees || []).filter(e => e.branch === currentUser.branch);
  const managerTemplateCodes = myOrder.filter(c => managerBranchEmployees.some(e => e.code === c));
  const managerOtherCodes = [...new Set(managerBranchEmployees.map(e => e.code))].filter(c => !managerTemplateCodes.includes(c));
  const managerBranchCodes = [...managerTemplateCodes, ...managerOtherCodes];

  // 확인란 드롭다운용 - 본인 소속 운용 명단 (이름순)
  const branchManagerNames = (managers || []).filter(m => m.branch === currentUser.branch).map(m => m.name).sort((a, b) => a.localeCompare(b, "ko"));

  // 🚚 소속 이동 예약 - 들어오기 전 날짜·나간 뒤 날짜는 이 앱에서 신청 못 해요
  const myMove_ = myMoveInfo_(currentUser.name, currentUser.branch);
  // 🔄 같은 소속 안에서 내 자리가 바뀌면 - 이미 신청한 휴가 교번을 확인하라고 한 번 알려줘요 (확인 누르면 안 보여요)
  const mySeatMoveInfo_ = mySeatMove_(currentUser.name, currentUser.branch);
  const [seatMoveSeen_, setSeatMoveSeen_] = useState(() => {
    try {
      return localStorage.getItem("seat_move_seen_" + currentUser.id) || "";
    } catch (_) {
      return "";
    }
  });
  const moveBlockMsg_ = d => {
    if (!d) return "";
    if (myMove_.inFrom && d < myMove_.inFrom) return `${mdLabel_(myMove_.inFrom)}부터 ${currentUser.branch} 소속이에요. 그 전 휴가는 원래 소속 휴가앱에서 신청해주세요.`;
    if (myMove_.outFrom && d >= myMove_.outFrom) return `${mdLabel_(myMove_.outFrom)}부터 다른 소속으로 옮겨요. 그날부터의 휴가는 옮겨 갈 소속 휴가앱에서 신청해주세요.`;
    return "";
  };
  // 특정 날짜의 본인 교번을 계산 (기준일 대비 날짜차이만큼 교번틀을 밀어서)
  const codeForDate = dateStr => {
    if (!BASE_DATE || !myOrder.length) return "";
    // 교번 변경 예약이 있으면 그 날짜에 앉아 있는 자리의 교번으로 계산
    const bc = baseCodeForPersonOnDate_(employees, currentUser.name, currentUser.branch, dateStr, myBaseCode);
    if (!bc) return "";
    const offset = diffDays_(BASE_DATE, dateStr);
    return shiftCodeByDays_(myOrder, bc, offset);
  };
  const now = new Date();
  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [viewMonth, setViewMonth] = useState(now.getMonth()); // 0-indexed
  const [monthMap, setMonthMap] = useState({}); // { "YYYY-MM-DD": [records] }
  const monthMapYm_ = useRef(""); // monthMap이 어느 달 자료인지 (5일 이내 알림이 이번 달 자료를 같이 쓰려고)
  // 내가 신청·취소·확인해서 달력이 바뀌면 저장해 둔 그 달 화면도 같이 고쳐요
  useEffect(() => {
    const ym = monthMapYm_.current;
    const c = ym && monthCacheRef.current[ym];
    if (c && c.map !== monthMap) monthCacheRef.current[ym] = {
      map: monthMap,
      at: c.at
    };
  }, [monthMap]);
  // 짝수달 1일 오전 9시 진입/10시 퇴장을 놓치지 않도록 1분마다 다시 확인하되, 실제로 그 시간대에
  // 들어가고 나갈 때만 값이 바뀌게 해요. (예전엔 매분 값이 무조건 바뀌어서, 평상시에도 1분마다
  // 달력을 계속 다시 불러오는 낭비가 있었어요 - 이제는 평상시엔 이 값이 그대로 유지돼요.)
  const [inPeakWindow, setInPeakWindow] = useState(() => currentUser.branch === "경산" && isPeakOpeningWindow());
  useEffect(() => {
    const check = () => {
      const val = currentUser.branch === "경산" && isPeakOpeningWindow();
      setInPeakWindow(prev => prev === val ? prev : val);
    };
    check();
    const id = setInterval(check, 60 * 1000);
    return () => clearInterval(id);
  }, [currentUser.branch]);
  const [loading, setLoading] = useState(true);
  const [holidaySet, setHolidaySet] = useState(new Set());
  const [selectedDate, setSelectedDate] = useState(null); // 모달용
  // 날짜 모달이 닫힐 때마다 드래그 위치/크기 초기화 (다음에 열 때는 항상 기본 상태로 시작)
  useEffect(() => {
    if (!selectedDate) {
      setDragPos({
        x: 0,
        y: 0
      });
      setHeightOverride(null);
    }
  }, [selectedDate]);
  const [showRegisterForm, setShowRegisterForm] = useState(false);
  // 🔔 관심 날짜 빈자리 알림
  const [myWatchDates, setMyWatchDates] = useState(() => getMyWatches_(realCurrentUser));
  const [watchBusy, setWatchBusy] = useState(false);
  const [vacancyNotice, setVacancyNotice] = useState(null); // [{date, remain}]
  // 🤝 휴가 양보 (운용 전용) - 보장휴가를 다른 사람에게 넘기면 받는 사람이 양보한 사람의 순번을 그대로 이어받아요
  const [yieldFrom, setYieldFrom] = useState(null); // 양보하는 기록
  const [yieldPickDate, setYieldPickDate] = useState(null); // 양보 창을 연 날짜 (그날 신청자 중에서 고름)
  const [yieldToId, setYieldToId] = useState("");
  const [yieldType, setYieldType] = useState("연차");
  const [yieldBusy, setYieldBusy] = useState(false);
  useEffect(() => {
    window.__vacHolidaySet = holidaySet;
  }, [holidaySet]);
  useEffect(() => {
    window.__vacSuperAdmin = !!isSuperAdmin;
  }, [isSuperAdmin]);
  const toggleWatch_ = async dateStr => {
    if (!window.WatchAPI) return alert("잠시 후 다시 시도해 주세요.");
    const me = realCurrentUser;
    const on = myWatchDates.includes(dateStr);
    setWatchBusy(true);
    try {
      if (on) {
        await window.WatchAPI.remove(me.branch, dateStr, me.id);
        setMyWatches_(me, myWatchDates.filter(d => d !== dateStr));
        setMyWatchDates(getMyWatches_(me));
        return;
      }
      // 폰 알림 등록 먼저 (알림 허용 창은 버튼을 누른 직후에만 뜰 수 있어요)
      let pushMsg = "자리가 나면 폰 알림으로 바로 알려드려요.";
      try {
        await registerVacPush_(me.branch, me.name);
      } catch (e) {
        pushMsg = "폰 알림은 등록하지 못했어요.\n(" + (e && e.message ? e.message : e) + ")\n대신 휴가앱을 열 때 팝업으로 알려드려요.";
      }
      await window.WatchAPI.add(me.branch, dateStr, {
        id: me.id,
        name: me.name
      });
      setMyWatches_(me, [...myWatchDates, dateStr]);
      setMyWatchDates(getMyWatches_(me));
      alert(`🔔 ${dateStr} 관심 등록했어요.\n${pushMsg}\n\n· 관심 등록한 모두에게 동시에 알려요 (먼저 신청한 분이 가져가요)\n· 짝수달 1일은 폰 알림 없이 팝업으로만 알려드려요`);
    } catch (e) {
      alert("관심 등록 실패: " + (e && e.message ? e.message : e));
    } finally {
      setWatchBusy(false);
    }
  };
  const renderWatchButton_ = () => {
    if (!selectedDate || selectedDate < todayStr()) return null;
    const on = myWatchDates.includes(selectedDate);
    return /*#__PURE__*/React.createElement("button", {
      style: {
        marginTop: "8px",
        padding: "10px 14px",
        borderRadius: "10px",
        fontSize: "14px",
        fontWeight: 800,
        cursor: "pointer",
        border: on ? "1px solid #5DCAA5" : "1px solid #1b3a5c",
        background: on ? "#E1F5EE" : "#fff",
        color: on ? "#085041" : "#1b3a5c",
        opacity: watchBusy ? 0.6 : 1
      },
      disabled: watchBusy,
      onClick: () => toggleWatch_(selectedDate)
    }, watchBusy ? "처리 중..." : on ? "🔔 관심 등록됨 (누르면 해제)" : "🔔 자리 나면 알려주기");
  };
  // 휴가앱을 열 때 - 관심 날짜에 자리가 있으면 팝업 (그날 이미 신청했으면 관심 등록은 자동 정리)
  const checkMyWatches_ = () => {
    const me = realCurrentUser;
    const dates = getMyWatches_(me).slice(0, 10);
    setMyWatchDates(getMyWatches_(me));
    if (!dates.length || !window.WatchAPI) return;
    Promise.all(dates.map(d => VacFacade.getByRange(addDaysStr_(d, -1), d, me.branch).then(recs => {
      const act = x => (recs || []).filter(v => v.date === x && v.branch === me.branch && v.status !== "취소됨");
      const dayAct = act(d);
      if (dayAct.some(v => v.employeeId === me.id)) {
        window.WatchAPI.remove(me.branch, d, me.id).catch(() => {});
        return {
          date: d,
          done: true
        };
      }
      const capacity = gyeongsanCapacity(me.branch, d, dayAct, window.__vacHolidaySet || holidaySet, act(addDaysStr_(d, -1)));
      const remain = capacity - dayAct.filter(v => isCapacityType(v.vacationType)).length;
      return {
        date: d,
        remain
      };
    }).catch(() => null))).then(res => {
      const doneDates = res.filter(r => r && r.done).map(r => r.date);
      if (doneDates.length) {
        setMyWatches_(me, getMyWatches_(me).filter(d => !doneDates.includes(d)));
        setMyWatchDates(getMyWatches_(me));
      }
      const open = res.filter(r => r && !r.done && r.remain > 0);
      setVacancyNotice(open.length ? open : null);
    });
  };
  useEffect(() => {
    let last = 0;
    const run = () => {
      if (Date.now() - last < 3 * 60 * 1000) return;
      last = Date.now();
      waitForFirestore().then(checkMyWatches_).catch(() => {});
    };
    const t0 = setTimeout(run, 2500); // 공휴일 목록을 먼저 불러온 뒤에 (보장인원 계산에 필요)
    const onVis = () => {
      if (document.visibilityState === "visible") run();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearTimeout(t0);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);
  const goToWatchDate_ = dateStr => {
    setVacancyNotice(null);
    const [y, m] = dateStr.split("-").map(Number);
    setViewYear(y);
    setViewMonth(m - 1);
    setSelectedDate(dateStr);
    setShowRegisterForm(false);
    setFormType(VACATION_TYPES[0]);
    setFormDia(codeForDate(dateStr));
    window.history.pushState({
      modal: true
    }, "");
  };
  const [formType, setFormType] = useState(VACATION_TYPES[0]);
  const [formDia, setFormDia] = useState("");
  const [saving, setSaving] = useState(false);
  const [editingPriorityId, setEditingPriorityId] = useState(null); // 순번 수정 중인 기록 id
  const [priorityInput, setPriorityInput] = useState("");
  const [editingNoteId, setEditingNoteId] = useState(null); // 비고 수정 중인 기록 id
  const [editingConfirmId, setEditingConfirmId] = useState(null); // 확인자 수정 중인 기록 id
  const [noteInput, setNoteInput] = useState("");

  // 중간관리자 - 대신 기록 폼 상태
  const [showManagerForm, setShowManagerForm] = useState(false);
  const [managerTargetId, setManagerTargetId] = useState("");
  const [managerFormType, setManagerFormType] = useState(NON_CAPACITY_TYPES[0]);
  const [managerFormDia, setManagerFormDia] = useState("");
  const [managerFormNote, setManagerFormNote] = useState("");
  const [managerFormOtherReason, setManagerFormOtherReason] = useState(""); // "기타" 선택 시 사유
  const [managerFormUnassigned, setManagerFormUnassigned] = useState(false); // 대상자 미정으로 먼저 등록
  const [managerManualName, setManagerManualName] = useState(""); // ✏️ 이름 직접 입력 (공란 등 - 명단에 없는 이름)
  const [managerTrainee, setManagerTrainee] = useState(false); // 🎓 견습기관사 - 보장인원·충당에서 빼요 (휴가명 앞에 "견습: ")
  const [managerSaving, setManagerSaving] = useState(false);
  // 휴충당 신청 (경산 전용) - 본인 교번이 "휴"로 시작하는 날짜에 한해, 언제든 신청 가능.
  // 상태는 "신청중"/"취소됨" 두 가지만 써요. 확정 처리는 별도의 "휴충당 신청 현황" 달력에서 운용이 처리해요.
  const [hyuchungdangByDate, setHyuchungdangByDate] = useState([]);
  useEffect(() => {
    if (!selectedDate) {
      setHyuchungdangByDate([]);
      return;
    }
    let cancelled = false;
    waitForFirestore().then(() => window.HyuchungdangAPI.listByDate(selectedDate, currentUser.branch)).then(list => {
      if (cancelled) return;
      setHyuchungdangByDate((list || []).filter(r => r.status === "신청중"));
    }).catch(err => console.error("휴충당 신청 목록 조회 실패:", err));
    return () => {
      cancelled = true;
    };
  }, [selectedDate]);
  const myHyuchungdangRequest = hyuchungdangByDate.find(r => r.employeeId === currentUser.id);
  const handleApplyHyuchungdang = () => {
    // 누르는 순간 한 번 더 확인 (화면을 자정 넘어 켜둔 경우 대비)
    const hyuCheck = checkHyuchungdangApplyAllowed(selectedDate);
    if (!hyuCheck.ok) {
      alert("⚠️ " + hyuCheck.reason);
      return;
    }
    if (!confirm(`${selectedDate}에 휴충당을 신청할까요?`)) return;
    const id = `${currentUser.id}_${selectedDate}`;
    const originalDia = codeForDate(selectedDate);
    window.HyuchungdangAPI.request(id, {
      employeeId: currentUser.id,
      name: currentUser.name,
      branch: currentUser.branch,
      date: selectedDate,
      originalDia
    }).then(() => {
      setHyuchungdangByDate(prev => [...prev, {
        id,
        employeeId: currentUser.id,
        name: currentUser.name,
        branch: currentUser.branch,
        date: selectedDate,
        originalDia,
        status: "신청중"
      }]);
    }).catch(err => alert("신청 실패: " + (err && err.message ? err.message : err)));
  };
  const handleCancelHyuchungdang = reqId => {
    if (!confirm("휴충당 신청을 취소할까요?")) return;
    window.HyuchungdangAPI.cancel(reqId).then(() => setHyuchungdangByDate(prev => prev.filter(r => r.id !== reqId))).catch(err => alert("취소 실패: " + (err && err.message ? err.message : err)));
  };
  useEffect(() => {
    let cancelled = false;
    // 📅 보고 있는 해만이 아니라 앞뒤 해 공휴일도 같이 (12월에 1월 1일 충당 현황을 볼 때 휴일로 인식 - S교번 등)
    Promise.all([viewYear - 1, viewYear, viewYear + 1].map(y => fetchHolidays(y))).then(sets => {
      if (!cancelled) setHolidaySet(new Set(sets.flatMap(st => Array.from(st || []))));
    });
    return () => {
      cancelled = true;
    };
  }, [viewYear]);

  // 앱 접속(로그인) 시 한 번 - 본인이 신청한 것 중 5일 이내인데 아직 운용 확인 전인 건 알림
  // (몇 년치 전체 이력이 아니라, 딱 "오늘~5일 후" 구간만 좁혀서 읽어와요 - 로그인마다 나가는
  //  조회라 여기서 아끼는 게 누적 효과가 커요)
  // 오늘~5일 후 기록 - 앱을 열 때 이미 불러온 이번 달 달력 자료를 같이 쓰고, 다음 달로 넘어가는 날짜만 따로 읽어요 (읽기 절약, 내용은 똑같아요)
  const upcomingFromMonth_ = (today, limit, mineOnly) => {
    const ym = today.slice(0, 7);
    const monthEnd = `${ym}-${pad2(new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate())}`;
    const inMonth = [];
    Object.keys(monthMap).forEach(dt => {
      if (dt >= today && dt <= limit) (monthMap[dt] || []).forEach(v => {
        if (v.branch === currentUser.branch && (!mineOnly || v.employeeId === currentUser.id)) inMonth.push(v);
      });
    });
    if (limit <= monthEnd) return Promise.resolve(inMonth);
    const nextStart = addDaysStr_(monthEnd, 1);
    const rest = mineOnly ? VacFacade.getMineByRange(currentUser.id, currentUser.branch, nextStart, limit) : VacFacade.getByRange(nextStart, limit, currentUser.branch);
    return rest.then(r => [...inMonth, ...(r || [])]);
  };
  const upcomingDone_ = useRef({});
  useEffect(() => {
    if (isMidManager) return; // 운용은 본인이 확인 주체라 대상 아님
    const today = todayStr();
    if (monthMapYm_.current !== today.slice(0, 7) || upcomingDone_.current.mine) return; // 이번 달 달력을 다 불러온 뒤 한 번만
    upcomingDone_.current.mine = true;
    const d = new Date(today + "T00:00:00");
    d.setDate(d.getDate() + 5);
    const limit = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    waitForFirestore().then(() => upcomingFromMonth_(today, limit, true)).then(records => {
      const upcoming = (records || []).filter(v => v.status !== "취소됨" && !v.confirmedBy && isCapacityType(v.vacationType)).sort((a, b) => a.date.localeCompare(b.date));
      setUpcomingUnconfirmed(upcoming);
    }).catch(err => console.error("확인 대기 알림 조회 실패:", err));
  }, [currentUser.id, monthMap]);

  // 1주일 1회 자동 백업 - 관리자/운용이 앱을 열 때마다 확인해서, 마지막 백업 이후 1주일(BACKUP_INTERVAL_MS)이
  // 지났으면 그 자리에서 바로 전체 휴가 데이터를 스프레드시트("앱_자동백업" 탭)로 백업해요. 서버
  // 스케줄러가 없는 구조라 "누군가 앱을 열 때 확인"하는 방식이에요 (특정 시간대를 기다리지 않아요).
  // ⚠️ 앱을 켜자마자 바로 실행하지 않고, 초기 화면(교번 등)이 다 자리잡은 뒤(15초 후)로 늦춰서
  // 실행해요 - 교번 데이터는 이제 별도 캐시로 즉시 뜨긴 하지만, 혹시 모를 자원 경합을 피하려고요.
  useEffect(() => {
    if (!isAdmin && !isMidManager || currentUser.branch !== "경산") return;
    const timer = setTimeout(() => {
      waitForFirestore().then(() => window.SystemAPI.getBackupMeta()).then(meta => {
        var _meta$lastBackupAt2;
        const lastMs = meta !== null && meta !== void 0 && (_meta$lastBackupAt2 = meta.lastBackupAt) !== null && _meta$lastBackupAt2 !== void 0 && _meta$lastBackupAt2.toMillis ? meta.lastBackupAt.toMillis() : 0;
        const overdueMs = Date.now() - lastMs;
        if (overdueMs < BACKUP_INTERVAL_MS) return null; // 아직 1주일 안 지남
        // Promise.resolve().then()으로 한 번 감싸서, VacFacade.getAll 자체가 즉시(동기적으로)
        // 오류를 던지는 경우(예: index.html이 최신이 아니라 함수가 아예 없는 경우)에도
        // 아래 타임아웃·에러 처리가 정상적으로 붙잡을 수 있게 해요.
        return promiseWithTimeout(Promise.resolve().then(() => VacFacade.getAll(currentUser.branch)), 90000, "백업").then(records => {
          const payload = (records || []).map(r => ({
            date: r.date || "",
            name: r.name || "",
            branch: r.branch || "",
            employeeId: r.employeeId || "",
            vacationType: r.vacationType || "",
            dia: r.dia == null ? "" : String(r.dia),
            status: r.status || "",
            confirmedBy: r.confirmedBy || "",
            priority: r.priority == null ? "" : r.priority,
            // 신청일(YYYY-MM-DD) - "가져오기"에서 신청일을 읽던 것과 반대로, 나중에 이 백업을
            // 다시 불러올(복구) 기능을 만들 때 그대로 재사용할 수 있도록 남겨둬요.
            reqDate: r.createdAt ? formatEntryDateOnly(r.createdAt) : "",
            note: r.note || "",
            recordedBy: r.recordedBy || ""
          })).sort((a, b) => {
            if (a.date !== b.date) return a.date.localeCompare(b.date);
            const pa = a.priority === "" ? Infinity : a.priority;
            const pb = b.priority === "" ? Infinity : b.priority;
            if (pa !== pb) return pa - pb;
            return a.name.localeCompare(b.name, "ko");
          });
          return fetchWithTimeout(VACATION_API_URL, {
            method: "POST",
            headers: {
              "Content-Type": "text/plain;charset=utf-8"
            },
            body: JSON.stringify({
              action: "backup",
              records: payload
            })
          }).then(res => res.json()).then(json => {
            if (!json || !json.ok) throw new Error(json && json.error || "백업 실패");
            return window.SystemAPI.markBackupDone();
          });
        });
      }).catch(err => console.error("자동 백업 실패:", err));
    }, 15000);
    return () => clearTimeout(timer);
  }, [currentUser.id, currentUser.branch, isAdmin, isMidManager]);

  // 앱 접속(로그인) 시 한 번 - 경산 기관사, 오늘 추첨된 이벤트의 결과만 하루 동안 알림 (매너팝업 대신 단독으로)
  useEffect(() => {
    if (isMidManager || currentUser.branch !== "경산") return;
    waitForFirestore().then(() => Promise.all([loadCachedList(LOTTERY_EVENTS_CACHE_KEY, LOTTERY_EVENTS_CACHE_TTL_MS, () => window.LotteryAPI.listEvents()), window.LotteryAPI.listMyEntries(currentUser.id)])).then(([events, entries]) => {
      const today = koreaTodayStr();
      // 응모 기간 중인 이벤트가 있으면 🎋 명절 응모 버튼을 주황색으로 강조해요
      setLotteryOpenNow((events || []).some(e => e.status === "응모중" && e.applyStart <= today && today <= e.applyEnd));
      // 명절 응모 배너 - 응모 기간이면 "응모 중", 응모했으면 명절이 끝날 때까지 "대기 중/결과 보기"
      const myEventIds = new Set((entries || []).map(en => en.eventId));
      const live = (events || []).filter(e => e.branch === currentUser.branch && lotteryEventLastDate_(e) >= today);
      const openEv = live.find(e => e.status === "응모중" && e.applyStart <= today && today <= e.applyEnd);
      const resultEv = live.find(e => e.status === "추첨완료" && myEventIds.has(e.id));
      const waitEv = live.find(e => e.status !== "추첨완료" && myEventIds.has(e.id));
      setLotteryBanner(openEv ? {
        kind: "open",
        event: openEv
      } : resultEv ? {
        kind: "result",
        event: resultEv
      } : waitEv ? {
        kind: "applied",
        event: waitEv
      } : null);
      const drawnTodayEventIds = new Set((events || []).filter(e => e.status === "추첨완료" && e.updatedAt && formatEntryDateOnly(e.updatedAt) === today).map(e => e.id));
      const results = (entries || []).filter(en => en.result !== "대기중" && drawnTodayEventIds.has(en.eventId));
      setLotteryResultsToShow(results);
    }).catch(err => console.error("명절 추첨 결과 조회 실패:", err));
  }, [currentUser.id]);

  // 앱 접속(로그인) 시 한 번 - 경산 기관사, 운용이 확인까지 마친(=확정된) 휴충당 중
  // 아직 그 전날(휴충당 날짜 하루 전) 자정이 지나지 않은 것만 알림. 한 번 닫아도
  // 다음에 다시 들어오면 그 날짜가 되기 전까지는 계속 다시 떠요.
  useEffect(() => {
    if (isMidManager || currentUser.branch !== "경산") return;
    const today = koreaTodayStr();
    waitForFirestore().then(() => window.HyuchungdangAPI.listMineFrom(currentUser.id, today)).then(list => {
      const results = (list || []).filter(r => r.confirmedBy && r.status !== "취소됨");
      setHyuchungdangResultsToShow(results);
    }).catch(err => console.error("휴충당 확정 알림 조회 실패:", err));
  }, [currentUser.id]);

  // 앱 접속(로그인) 시 한 번 - 운용용, 소속 전체에서 5일 이내인데 아직 미확인인 신청 알림
  useEffect(() => {
    if (!isMidManager) return;
    const today = todayStr();
    if (monthMapYm_.current !== today.slice(0, 7) || upcomingDone_.current.branch === currentUser.id) return; // 이번 달 달력을 다 불러온 뒤 한 번만
    upcomingDone_.current.branch = currentUser.id;
    const d = new Date(today + "T00:00:00");
    d.setDate(d.getDate() + 5);
    const limit = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    waitForFirestore().then(() => upcomingFromMonth_(today, limit, false)).then(records => {
      const upcoming = (records || []).filter(v => v.status !== "취소됨" && !v.confirmedBy && isCapacityType(v.vacationType)).sort((a, b) => a.date.localeCompare(b.date));
      setBranchUpcomingUnconfirmed(upcoming);
    }).catch(err => console.error("운용 확인 대기 알림 조회 실패:", err));
  }, [currentUser.id, currentUser.branch, isMidManager, monthMap]);
  // 📉 한 번 본 달은 5분 동안 다시 읽지 않고 그대로 보여줘요 (내가 신청·취소한 건 바로 반영 / 🔄 새로고침하면 새로)
  //  짝수달 1일 9시대(신청이 몰리는 1시간)에는 저장해 둔 화면을 쓰지 않아요
  const monthCacheRef = useRef({});
  const peakRef_ = useRef(false);
  peakRef_.current = inPeakWindow;
  const loadMonth = useCallback((y, m, force) => {
    const start = `${y}-${pad2(m + 1)}-01`;
    const lastDay = new Date(y, m + 1, 0).getDate();
    const end = `${y}-${pad2(m + 1)}-${pad2(lastDay)}`;
    const cym = start.slice(0, 7);
    const cached = monthCacheRef.current[cym];
    if (!force && !peakRef_.current && cached && Date.now() - cached.at < 5 * 60 * 1000) {
      monthMapYm_.current = cym;
      setMonthMap(cached.map);
      setLoading(false);
      return;
    }
    setLoading(true);
    waitForFirestore().then(() => VacFacade.getByRange(start, end, currentUser.branch)).then(list => {
      monthMapYm_.current = start.slice(0, 7);
      const map = {};
      (list || []).forEach(v => {
        if (!map[v.date]) map[v.date] = [];
        map[v.date].push(v);
      });
      Object.values(map).forEach(arr => arr.sort((a, b) => (a.name || "").localeCompare(b.name || "")));
      monthCacheRef.current[start.slice(0, 7)] = {
        map,
        at: Date.now()
      };
      setMonthMap(map);
    }).catch(err => {
      console.error(err);
      alert("데이터를 불러오지 못했어요: " + (err && err.message ? err.message : err));
    }).finally(() => setLoading(false));
  }, [currentUser.branch]);

  // 보고 있는 달이 바뀌거나(월 이동) 소속이 바뀌면(고스트모드 전환) 한 번만 다시 불러와요.
  // (예전엔 항상 실시간 구독(onSnapshot)이었는데, 무료 읽기 한도를 최대한 아끼려고
  //  "켜놓은 동안 계속 감시"가 아니라 "필요할 때 한 번 조회"로 되돌렸어요.
  //  다른 사람이 그 사이에 신청/취소해도 자동으로는 안 보이고, 화면을 나갔다 들어오거나
  //  월을 넘겼다 다시 돌아오거나, 새로고침하면 그때 최신 상태로 반영돼요.
  //  본인이 직접 신청/취소/확인한 건 각 처리 함수에서 즉시 화면에 반영하니 이 effect와 무관해요.
  //
  //  ⭐ 딱 하나 예외: 경산 짝수달 1일 오전 9시대(오픈 직후, 신청이 몰리는 그 1시간)만
  //  자동으로 실시간 구독을 켜요. 새 구조(vacation_days)는 날짜당 문서 1개라 구독 비용도
  //  하루 최대 31개뿐이라 예전(직원+날짜별) 구조보다 훨씬 저렴해요. 그 시간대가 지나면
  //  자동으로 구독을 끊고 평소의 안전한 1회 조회 방식으로 돌아가요.)
  useEffect(() => {
    const start = `${viewYear}-${pad2(viewMonth + 1)}-01`;
    const lastDay = new Date(viewYear, viewMonth + 1, 0).getDate();
    const end = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(lastDay)}`;
    // (9시대에도 달력은 1회 조회만 해요 - 달 전체를 실시간 구독하면 신청 1건마다 보고 있는 모든 사람에게
    //  다시 보내져서 읽기가 폭증했어요. 9시대 실시간은 아래 "열어둔 날짜 1일치"만 해요.)

    // 살짝(200ms) 지연을 둬서, ‹ › 를 빠르게 여러 번 눌러 여러 달을 휙휙 지나칠 때
    // 지나친 중간 달들까지 전부 조회하지 않고 최종적으로 멈춘 달만 조회하게 해요.
    // 최신성엔 전혀 영향 없고, 순전히 낭비되는 중간 요청만 없애는 거예요.
    const timer = setTimeout(() => {
      loadMonth(viewYear, viewMonth);
    }, 200);
    return () => clearTimeout(timer);
  }, [viewYear, viewMonth, currentUser.branch, loadMonth, inPeakWindow]);
  // ⭐ 짝수달 1일 9시대: 날짜 상세창을 열어둔 동안 "그 하루치 문서 1개"만 실시간으로 봐요.
  //  신청하려는 날의 인원은 실시간으로 정확하고, 읽기는 그 날짜에 신청·취소가 있을 때만 생겨요.
  //  받은 최신 내용은 달력(monthMap)에도 그대로 넣어서, 창을 닫으면 달력 숫자도 최신이에요.
  useEffect(() => {
    if (!inPeakWindow || !selectedDate) return;
    let cancelled = false;
    let unsubscribe = null;
    const dateKey = selectedDate;
    waitForFirestore().then(() => {
      if (cancelled) return;
      unsubscribe = VacFacade.subscribeRange(dateKey, dateKey, currentUser.branch, list => {
        const arr = (list || []).filter(v => v.date === dateKey).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
        setMonthMap(prev => ({
          ...prev,
          [dateKey]: arr
        }));
      });
    });
    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [inPeakWindow, selectedDate, currentUser.branch]);
  const changeMonth = delta => {
    let y = viewYear;
    let m = viewMonth + delta;
    if (m < 0) {
      m = 11;
      y -= 1;
    }
    if (m > 11) {
      m = 0;
      y += 1;
    }
    setViewYear(y);
    setViewMonth(m);
  };
  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const todayKey = todayStr();
  const cells = [];
  for (let i = 0; i < firstWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  const openDate = d => {
    const key = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`;
    setSelectedDate(key);
    setShowRegisterForm(false);
    setShowManagerForm(false);
    setFormType(VACATION_TYPES[0]);
    setFormDia(codeForDate(key)); // 선택한 날짜의 실제 교번 (기준일 대비 계산, 수정 가능)
    window.history.pushState({
      modal: true
    }, "");
  };

  // 날짜 상세 모달 안에서 이전/다음 날짜로 바로 이동 (화살표 버튼 + 스와이프 공용)
  const changeDay = delta => {
    if (!selectedDate) return;
    const d = new Date(selectedDate + "T00:00:00");
    d.setDate(d.getDate() + delta);
    const newYear = d.getFullYear();
    const newMonth = d.getMonth();
    const newDateStr = `${newYear}-${pad2(newMonth + 1)}-${pad2(d.getDate())}`;
    if (newYear !== viewYear || newMonth !== viewMonth) {
      setViewYear(newYear);
      setViewMonth(newMonth);
    }
    setSelectedDate(newDateStr);
    setShowRegisterForm(false);
    setShowManagerForm(false);
    setFormType(VACATION_TYPES[0]);
    setFormDia(codeForDate(newDateStr));
  };

  // 날짜 모달/사이드 패널(내 휴가현황·승인 관리·운용 인원·가져오기 테스트) 공통으로 쓰는 닫기 함수.
  // 뒤로가기 버튼을 눌러도 popstate 핸들러가 똑같이 처리해서, 항상 달력 화면으로 돌아가요.
  const closeModal = () => {
    if (selectedDate || showAdmin || showManagerAdmin || showImportTest || showMyVacations || showGuide || showLotteryAdmin || showLotteryApply || showHyuchungdangAdmin || showFillStatus || showAdminMenu || showDataReset || showRosterChange) {
      window.history.back();
    }
  };

  // 사이드 패널을 열 때 히스토리를 하나 쌓아서, 뒤로가기 시 popstate로 자동 닫히게 함
  const openPanel = setter => {
    window.history.pushState({
      modal: true
    }, "");
    setter(true);
  };

  // 뒤로가기/닫기 시 순번 수정 중이던 값을 자동 저장하기 위한 ref (stale closure 방지)
  const editingPriorityRef = useRef(null);

  // 안드로이드/브라우저 뒤로가기 버튼을 누르면 앱을 나가는 대신 모달/패널만 닫히도록 처리
  useEffect(() => {
    const handlePopState = () => {
      if (editingPriorityRef.current) {
        const {
          record,
          input
        } = editingPriorityRef.current;
        const num = parseInt(input, 10);
        if (!Number.isNaN(num) && num >= 1 && num !== record.priority) {
          reorderDayPriority_(record, num).catch(err => console.error("순번 자동저장 실패:", err));
        }
        editingPriorityRef.current = null;
      }
      setSelectedDate(null);
      setShowRegisterForm(false);
      setShowManagerForm(false);
      setShowAdmin(false);
      setShowManagerAdmin(false);
      setShowImportTest(false);
      setShowMyVacations(false);
      setShowGuide(false);
      setShowLotteryAdmin(false);
      setShowLotteryApply(false);
      setShowHyuchungdangAdmin(false);
      setShowFillStatus(false);
      setShowAdminMenu(false);
      setShowDataReset(false);
      setShowRosterChange(false);
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  // 전날/다음날 날짜 문자열 계산
  const prevDateStr = selectedDate ? (() => {
    const d = new Date(selectedDate + "T00:00:00");
    d.setDate(d.getDate() - 1);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  })() : null;
  const nextDateStr = selectedDate ? (() => {
    const d = new Date(selectedDate + "T00:00:00");
    d.setDate(d.getDate() + 1);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  })() : null;

  // 운용(중간관리자)만 - 전날/다음날 기록을 따로 옆에 보여줌.
  // 이미 이번 달 데이터(monthMap)에 있는 날짜면 그걸 그대로 쓰고, 달 경계를 넘어가는 날짜만
  // (예: 1일의 전날, 말일의 다음날) 서버에서 따로 조회해요 - 불필요한 중복 조회를 줄여요.
  useEffect(() => {
    if (!isMidManager || !isWideScreen || !selectedDate) {
      setAdjacentRecords({
        prev: [],
        next: []
      });
      return;
    }
    const selectedMonth = selectedDate.slice(0, 7);
    const prevInSameMonth = prevDateStr && prevDateStr.slice(0, 7) === selectedMonth;
    const nextInSameMonth = nextDateStr && nextDateStr.slice(0, 7) === selectedMonth;
    let cancelled = false;
    const prevPromise = prevInSameMonth ? Promise.resolve((monthMap[prevDateStr] || []).filter(v => v.branch === currentUser.branch)) : prevDateStr ? waitForFirestore().then(() => VacFacade.getByDate(prevDateStr, currentUser.branch)) : Promise.resolve([]);
    const nextPromise = nextInSameMonth ? Promise.resolve((monthMap[nextDateStr] || []).filter(v => v.branch === currentUser.branch)) : nextDateStr ? waitForFirestore().then(() => VacFacade.getByDate(nextDateStr, currentUser.branch)) : Promise.resolve([]);
    Promise.all([prevPromise, nextPromise]).then(([prevList, nextList]) => {
      if (cancelled) return;
      setAdjacentRecords({
        prev: prevList || [],
        next: nextList || []
      });
    }).catch(err => console.error("전날/다음날 조회 실패:", err));
    return () => {
      cancelled = true;
    };
  }, [selectedDate, isMidManager, isWideScreen, monthMap, currentUser.branch]);
  const dayRecords = selectedDate ? (monthMap[selectedDate] || []).filter(v => v.branch === currentUser.branch) : [];
  // 날짜를 열었을 때 순번이 꼬여 있으면(순번 없는 비번 짝, 빈 번호, 같은 번호 2개) 한 번 정리해요.
  // 지금 순서는 그대로 두고 1번부터 다시 매기며, 순번 없는 기록은 맨 뒤 번호를 받아요. 정리되면 다시 실행되지 않아요.
  const missingPriorityKey = selectedDate && (() => {
    const caps = dayRecords.filter(v => isCapacityType(v.vacationType));
    if (caps.some(v => v.priority == null || v.priority === "")) return true;
    const nums = caps.map(v => Number(v.priority)).sort((a, b) => a - b);
    // 1번부터 빠짐없이·겹치지 않게 이어져야 정상 (취소 기록도 번호를 가지고 있어요)
    return nums.some((n, i) => n !== i + 1);
  })() ? selectedDate : null;
  useEffect(() => {
    if (!missingPriorityKey) return;
    renumberDayPriorities(missingPriorityKey, currentUser.branch);
  }, [missingPriorityKey]);
  const sortedDayRecords = sortRecordsForDisplay(dayRecords);
  const activeRecordsForCapacity = dayRecords.filter(v => v.status !== "취소됨");
  const activeCount = activeRecordsForCapacity.length;
  const capacityCount = activeRecordsForCapacity.filter(v => isCapacityType(v.vacationType)).length;

  // 순번 수정 중인 값을 ref에 항상 최신으로 반영 (뒤로가기/닫기 시 자동 저장용)
  useEffect(() => {
    if (editingPriorityId) {
      const rec = dayRecords.find(v => v.id === editingPriorityId);
      editingPriorityRef.current = rec ? {
        record: rec,
        input: priorityInput
      } : null;
    } else {
      editingPriorityRef.current = null;
    }
  });
  const gyeongsanInfo = selectedDate ? (() => {
    const prevDayActive = (monthMap[prevDateStr] || []).filter(v => v.branch === currentUser.branch && v.status !== "취소됨");
    const capacity = gyeongsanCapacity(currentUser.branch, selectedDate, activeRecordsForCapacity, holidaySet, prevDayActive);
    const remain = capacity - capacityCount;
    return {
      capacity,
      remain,
      capacityCount
    };
  })() : null;

  // 야간 근무 신청 시 - 다음날이 이미 꽉 차서 비번 자리를 못 받는 경우를 미리 확인
  const isNightFormEntry = selectedDate && isNightShiftCode(formDia, currentUser.branch);
  // 🎋 명절 첫날 전날 야간 - 다음날(명절 첫날) 비번을 미리 차지하게 되니 신청을 막아요 (병가·공가는 예외, 운용 대신 기록은 가능)
  const nightBeforeLottery = !!(isNightFormEntry && nextDateStr && lotteryDates.has(nextDateStr) && NIGHT_COMPANION_TYPE_MAP[formType] && !/^(병가|공가)/.test(formType));
  const nightNextDayBlock = isNightFormEntry && nextDateStr && isCapacityType(formType) ? (() => {
    const nextDayActive = (monthMap[nextDateStr] || []).filter(v => v.branch === currentUser.branch && v.status !== "취소됨");
    // 비번을 먼저 신청해둔 경우 - 비번 자리는 이미 확보돼 있으니 다음날 정원 확인이 필요 없어요
    if (findCompatibleOffDutyRecord_(nextDayActive, currentUser.id, formType)) return false;
    const nextDayCapacityCount = nextDayActive.filter(v => isCapacityType(v.vacationType)).length;
    const nextDayCapacity = gyeongsanCapacity(currentUser.branch, nextDateStr, nextDayActive, holidaySet, [...activeRecordsForCapacity, {
      dia: formDia,
      vacationType: formType
    }] // 지금 입력 중인 야간 신청 자체가 다음날 비번 자리를 열어주는 조건 (+ 오늘 야간대기 유고 여부 확인용 오늘 기록)
    );
    return nextDayCapacityCount >= nextDayCapacity;
  })() : false;
  // 비번(~) DIA로 신청하면 전날 야간도 같이 자동 신청 (야간 먼저 신청할 때 다음날 비번이 자동으로 들어가는 것과 반대 방향)
  const offDutyNightDia = selectedDate && prevDateStr && NIGHT_COMPANION_TYPE_MAP[formType] ? offDutyDiaToNightDia_(formDia, currentUser.branch) : null;
  const handleSelfCancelClick = record => {
    const check = checkSelfCancelAllowed(currentUser.branch, record);
    if (!check.ok) {
      alert(cancelBlockedMessage_(check.reason));
      return;
    }
    handleCancel(record);
  };
  const handleCancel = record => {
    if (!confirm(`${record.name}님의 ${record.vacationType} 기록을 취소할까요?`)) return;
    if (record && record.hyuLinkId) window.HyuchungdangAPI.remove(record.hyuLinkId).catch(() => {}); // 🔗 연결된 휴충당도 같이 지워요
    VacFacade.cancel(record.branch, record.date, record.id).then(() => {
      // 모달 내 목록에 즉시 "취소됨" 표시 (순번 재정렬 전, 빠른 화면 반응용)
      setMonthMap(prev => {
        const next = {
          ...prev
        };
        next[selectedDate] = (next[selectedDate] || []).map(v => v.id === record.id ? {
          ...v,
          status: "취소됨"
        } : v);
        return next;
      });
      // 야간/비번 짝이 있으면 반대쪽도 같이 취소돼요 - 짝이 있는 그 날짜만 콕 집어서 화면에 반영해요
      // (예전엔 여기서 달 전체를 다시 읽어왔는데, 짝 기록 하나 상태 바꾸는 데 그럴 필요가 없어요)
      // 야간 쪽이 짝으로 같이 취소되면, 그날 순번에도 구멍이 생기니 그 날짜도 같이 순번 정리해요
      // (아래 record.date 쪽 정리는 "직접 취소한 기록"의 날짜만 커버해서, 비번을 먼저 취소해
      //  야간이 연쇄로 취소되는 경우엔 이게 없으면 야간 쪽 날짜 순번이 안 정리됐어요)
      cancelNightPairIfAny(record, pairRecord => {
        setMonthMap(prev => {
          const next = {
            ...prev
          };
          const pairDate = pairRecord.date;
          next[pairDate] = (next[pairDate] || []).map(v => v.id === pairRecord.id ? {
            ...v,
            status: "취소됨"
          } : v);
          return next;
        });
        if (isCapacityType(pairRecord.vacationType)) {
          renumberDayPriorities_(pairRecord.date, pairRecord.branch, freshRecords => {
            setMonthMap(prev => ({
              ...prev,
              [pairRecord.date]: freshRecords
            }));
          });
        }
      });
      // 보장휴가면 그날 순번을 다시 매겨야 해요 - renumberDayPriorities_가 그 날짜 기록만
      // 다시 읽어와서 monthMap에 반영해줘요 (역시 달 전체를 다시 읽을 필요 없음)
      if (isCapacityType(record.vacationType)) {
        renumberDayPriorities_(record.date || selectedDate, record.branch, freshRecords => {
          setMonthMap(prev => ({
            ...prev,
            [record.date || selectedDate]: freshRecords
          }));
        });
      }
    });
  };

  // 짝수달 선착순 신청 순번 수정 (본인이 1~5일에 신청한 기록만, 5일까지 가능)
  const handleStartPriorityEdit = record => {
    setEditingPriorityId(record.id);
    setPriorityInput(String(record.priority != null ? record.priority : ""));
  };
  const handleSavePriorityEdit = record => {
    const num = parseInt(priorityInput, 10);
    if (Number.isNaN(num) || num < 1) {
      alert("1 이상의 숫자를 입력해주세요");
      return;
    }
    reorderDayPriority_(record, num, (fresh, pos) => {
      setMonthMap(prev => ({
        ...prev,
        [record.date]: fresh
      }));
      if (pos !== num) alert(`전체 ${pos}명이라 ${pos}번(맨 끝)으로 맞췄어요.`);
    }).then(() => {
      setEditingPriorityId(null);
    }).catch(err => alert("수정 실패: " + (err && err.message ? err.message : err)));
  };

  // 이미 등록된 기록에 나중에 비고(메모)를 추가/수정 - 운용(중간관리자)만
  const handleStartNoteEdit = record => {
    setEditingNoteId(record.id);
    setNoteInput(record.note || "");
  };
  const handleSaveNoteEdit = record => {
    const trimmed = noteInput.trim();
    VacFacade.update(record.branch, record.date, record.id, {
      note: trimmed
    }).then(() => {
      setMonthMap(prev => {
        const next = {
          ...prev
        };
        next[selectedDate] = (next[selectedDate] || []).map(v => v.id === record.id ? {
          ...v,
          note: trimmed
        } : v);
        return next;
      });
      setEditingNoteId(null);
    }).catch(err => alert("메모 저장 실패: " + (err && err.message ? err.message : err)));
  };

  // 삭제/취소 등으로 생긴 순번 구멍 정리 - 공용 함수를 불러다 쓰고, 화면(monthMap) 갱신만 여기서 해요
  const renumberDayPriorities = (dateStr, branch) => {
    renumberDayPriorities_(dateStr, branch, freshRecords => {
      setMonthMap(prev => ({
        ...prev,
        [dateStr]: freshRecords
      }));
    });
  };
  const handleAdminDelete = record => {
    if (!confirm(`[관리자] ${record.name}님의 ${record.vacationType} 기록을 완전히 삭제할까요?\n되돌릴 수 없어요.`)) return;
    if (record && record.hyuLinkId) window.HyuchungdangAPI.remove(record.hyuLinkId).catch(() => {}); // 🔗 연결된 휴충당도 같이 지워요
    VacFacade.remove(record.branch, record.date, record.id).then(() => {
      setMonthMap(prev => {
        const next = {
          ...prev
        };
        next[selectedDate] = (next[selectedDate] || []).filter(v => v.id !== record.id);
        return next;
      });
      renumberDayPriorities(selectedDate, record.branch);
    });
  };
  const submitVacationRecord = (priority, capacityGuard, existingOffDuty) => {
    const docId = `${currentUser.id}_${selectedDate}`; // 직원ID_날짜 고정 ID - 중복 신청 원천 차단
    const companionType = NIGHT_COMPANION_TYPE_MAP[formType];
    // 🆕 다음날이 명절 추첨 날짜면 비번을 자동으로 넣지 않아요 (명절 첫날 비번 선점 방지)
    const nextIsLottery = !!(nextDateStr && lotteryDates.has(nextDateStr));
    if (nightBeforeLottery) {
      setSaving(false);
      alert(`다음날(${nextDateStr})이 명절 추첨 날짜라, 전날 야간은 신청할 수 없어요.`);
      return;
    }
    if (isNightFormEntry && companionType && nextIsLottery && !confirm(`다음날(${nextDateStr})은 명절 추첨 날짜라 비번(${companionType})은 자동으로 등록되지 않아요.\n명절 첫날 비번은 추첨으로도 응모할 수 없어요.\n\n야간만 신청할까요?`)) {
      setSaving(false);
      return;
    }
    const shouldAddCompanion = isNightFormEntry && companionType && nextDateStr && !nextIsLottery;
    const companionDocId = shouldAddCompanion ? existingOffDuty ? existingOffDuty.id : `${currentUser.id}_${nextDateStr}` : null;
    const savedDia = normalizeSInput_(currentUser.branch, selectedDate, formDia, holidaySet);
    let companionSaved = false;
    VacFacade.addOnce(currentUser.branch, selectedDate, currentUser.id, {
      name: currentUser.name,
      branch: currentUser.branch,
      employeeId: currentUser.id,
      vacationType: formType,
      dia: savedDia,
      date: selectedDate,
      ...(priority != null ? {
        priority
      } : {})
    }, capacityGuard).then(() => {
      if (!shouldAddCompanion) return;
      if (existingOffDuty) {
        // 비번을 먼저 신청해둔 경우 - 새로 만들지 않고 그 기록을 비번 짝(연차비 등)으로 바꿔서 연결해요.
        // (순번·신청시각은 그대로 유지, 종류·DIA만 짝 규칙에 맞춰요 → 야간 취소 시 같이 취소되고 사용개수도 안 겹쳐요)
        return VacFacade.update(currentUser.branch, nextDateStr, existingOffDuty.id, {
          vacationType: companionType,
          dia: nightDiaToOffDutyDia(savedDia)
        }).then(() => {
          companionSaved = true;
        }).catch(err => {
          console.error("비번 연결 실패:", err);
          alert("야간 휴가는 저장됐지만, 먼저 신청한 다음날 비번과 연결하지 못했어요. 운용에 확인을 요청해주세요.");
        });
      }
      // 야간 신청이면 다음날 "비번" 기록도 같이 자동 등록해요 (연차→연차비, 분지→분지비, 장재→장재비)
      return VacFacade.addOnce(currentUser.branch, nextDateStr, currentUser.id, {
        name: currentUser.name,
        branch: currentUser.branch,
        employeeId: currentUser.id,
        vacationType: companionType,
        dia: nightDiaToOffDutyDia(savedDia),
        date: nextDateStr
      }).then(() => {
        companionSaved = true;
        // 자동으로 들어간 비번도 보장인원 자리를 차지하니 순번을 붙여요 (맨 뒤 번호)
        renumberDayPriorities(nextDateStr, currentUser.branch);
      }).catch(err => {
        console.error("비번 자동 등록 실패:", err);
        alert("휴가는 저장됐지만, 다음날 비번 자동 등록에 실패했어요. 다음날에 직접 비번을 추가로 입력해주세요.");
      });
    }).then(() => {
      setShowRegisterForm(false);
      setFormDia("");
      // 방금 저장한 기록(+성공한 경우 짝 비번)만 화면에 콕 집어 반영해요 - 달 전체를 다시 읽지 않아요
      setMonthMap(prev => {
        const next = {
          ...prev
        };
        next[selectedDate] = [...(next[selectedDate] || []), {
          id: docId,
          name: currentUser.name,
          branch: currentUser.branch,
          employeeId: currentUser.id,
          vacationType: formType,
          dia: savedDia,
          date: selectedDate,
          status: "정상",
          ...(priority != null ? {
            priority
          } : {})
        }];
        if (companionSaved && existingOffDuty) {
          next[nextDateStr] = (next[nextDateStr] || []).map(v => v.id === existingOffDuty.id ? {
            ...v,
            vacationType: companionType,
            dia: nightDiaToOffDutyDia(savedDia)
          } : v);
        } else if (companionSaved) {
          next[nextDateStr] = [...(next[nextDateStr] || []), {
            id: companionDocId,
            name: currentUser.name,
            branch: currentUser.branch,
            employeeId: currentUser.id,
            vacationType: companionType,
            dia: nightDiaToOffDutyDia(savedDia),
            date: nextDateStr,
            status: "정상"
          }];
        }
        return next;
      });
    }).catch(err => {
      console.error(err);
      if (err && err.message === "CAPACITY_FULL") {
        alert(`앗, 저장하는 순간 보장인원(${err.capacity}명)이 다 찼어요. 다른 날짜를 선택해주세요.`);
        refreshDays([selectedDate, nextDateStr]);
        setShowRegisterForm(false);
        return;
      }
      if (err && err.message === "DUPLICATE_ENTRY") {
        alert("이미 이 날짜에 신청하신 기록이 있어요. 화면을 새로고침할게요.");
        refreshDays([selectedDate, nextDateStr]);
        setShowRegisterForm(false);
        return;
      }
      alert("등록에 실패했어요: " + (err && err.message ? err.message : err));
    }).finally(() => setSaving(false));
  };
  // 오류(마감·중복 등) 뒤 화면 갱신용 - 달 전체(최대 31회 읽기) 대신 관련 날짜만 다시 읽어요.
  // 오픈 직후 9시대엔 열어둔 날짜가 실시간으로 반영되니 그 날짜만 빼고 읽어요.
  const refreshDays = dates => {
    const list = [...new Set((dates || []).filter(Boolean))].filter(d => !(inPeakWindow && d === selectedDate));
    if (!list.length) return;
    waitForFirestore().then(() => Promise.all(list.map(d => VacFacade.getByDate(d, currentUser.branch).then(recs => [d, recs])))).then(pairs => {
      setMonthMap(prev => {
        const next = {
          ...prev
        };
        pairs.forEach(([d, recs]) => {
          next[d] = (recs || []).filter(v => v.branch === currentUser.branch).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
        });
        return next;
      });
    }).catch(err => console.error("날짜 갱신 실패:", err));
  };
  // 비번 먼저 신청 → 전날 야간 + 오늘 비번(연차비 등)을 한 번에 저장해요. 두 날짜 정원을 모두 확인하고,
  // 비번 저장이 실패하면 방금 넣은 야간도 되돌려서 반쪽만 남지 않게 해요.
  const handleSubmitOffDutyFirst = () => {
    const branch = currentUser.branch;
    const nightDate = prevDateStr;
    const nightPrevDate = shiftDateStr_(nightDate, -1);
    // 🆕 전날 야간이 명절 추첨 날짜면 일반 신청으로 같이 넣지 않아요 - 명절 야간은 추첨으로만
    if (lotteryDates.has(nightDate)) {
      alert(`전날(${nightDate})은 명절 추첨 날짜라 야간을 일반 신청으로 같이 등록할 수 없어요.\n명절 야간은 명절 추첨 응모로 신청해주세요.`);
      return;
    }
    const companionType = NIGHT_COMPANION_TYPE_MAP[formType];
    const capType = isCapacityType(formType);
    const nightDia = normalizeSInput_(branch, nightDate, offDutyNightDia, holidaySet);
    const offDia = String(formDia || "").trim();
    const activeOf = list => (list || []).filter(v => v.branch === branch && v.status !== "취소됨");
    const fail = msg => {
      alert(msg);
      refreshDays([nightDate, selectedDate]);
      setShowRegisterForm(false);
    };
    setSaving(true);
    waitForFirestore().then(() => Promise.all([VacFacade.getByDate(selectedDate, branch), VacFacade.getByDate(nightDate, branch), VacFacade.getByDate(nightPrevDate, branch)])).then(([dayRecs, nightRecs, nightPrevRecs]) => {
      const dayActive = activeOf(dayRecs);
      const nightActive = activeOf(nightRecs);
      const nightPrevActive = activeOf(nightPrevRecs);
      if (dayActive.some(v => v.employeeId === currentUser.id)) return fail("이미 이 날짜에 신청하신 기록이 있어요. 화면을 새로고침할게요.");
      if (nightActive.some(v => v.employeeId === currentUser.id)) return fail(`전날(${nightDate})에 이미 본인 기록이 있어서 야간을 자동으로 넣을 수 없어요. 전날 기록을 먼저 확인해주세요.`);
      const makeErr = (code, cap) => {
        const e = new Error(code);
        e.capacity = cap;
        return e;
      };
      // 전날(야간) 정원 - 전전날 야간 여부까지 반영
      const nightGuard = list => {
        if (!capType) return;
        const act = activeOf(list);
        const cnt = act.filter(v => isCapacityType(v.vacationType)).length;
        const cap = gyeongsanCapacity(branch, nightDate, act, holidaySet, nightPrevActive);
        if (cnt >= cap) throw makeErr("CAPACITY_FULL_NIGHT", cap);
      };
      // 오늘(비번) 정원 - 방금 넣을 야간이 비번 자리를 열어주는 조건으로 계산
      const nightAsPrev = [...nightActive, {
        dia: nightDia,
        vacationType: formType
      }];
      const offGuard = list => {
        if (!capType) return;
        const act = activeOf(list);
        const cnt = act.filter(v => isCapacityType(v.vacationType)).length;
        const cap = gyeongsanCapacity(branch, selectedDate, act, holidaySet, nightAsPrev);
        if (cnt >= cap) throw makeErr("CAPACITY_FULL_OFF", cap);
      };
      nightGuard(nightRecs); // 미리 확인 (실패하면 아래 catch로)
      offGuard(dayRecs);
      const nightPriority = branch === "경산" && capType ? nextPriorityFor_(nightRecs, branch) : null;
      const base = {
        name: currentUser.name,
        branch,
        employeeId: currentUser.id
      };
      const nightRecord = {
        ...base,
        vacationType: formType,
        dia: nightDia,
        date: nightDate,
        ...(nightPriority != null ? {
          priority: nightPriority
        } : {})
      };
      const offRecord = {
        ...base,
        vacationType: companionType,
        dia: offDia,
        date: selectedDate
      };
      return VacFacade.addOnce(branch, nightDate, currentUser.id, nightRecord, nightGuard).then(() => VacFacade.addOnce(branch, selectedDate, currentUser.id, offRecord, offGuard).catch(err => {
        // 비번 저장 실패 → 방금 넣은 야간도 지워서 되돌려요
        return VacFacade.remove(branch, nightDate, `${currentUser.id}_${nightDate}`).catch(e2 => console.error("야간 되돌리기 실패:", e2)).then(() => {
          throw err;
        });
      })).then(() => {
        setShowRegisterForm(false);
        setFormDia("");
        setMonthMap(prev => ({
          ...prev,
          [nightDate]: [...(prev[nightDate] || []), {
            id: `${currentUser.id}_${nightDate}`,
            ...nightRecord,
            status: "정상"
          }],
          [selectedDate]: [...(prev[selectedDate] || []), {
            id: `${currentUser.id}_${selectedDate}`,
            ...offRecord,
            status: "정상"
          }]
        }));
        renumberDayPriorities(selectedDate, branch); // 비번에도 순번을 붙여요
        alert(`전날(${nightDate}) 야간 ${nightDia}와 오늘 비번 ${offDia}가 같이 신청됐어요.`);
      });
    }).catch(err => {
      console.error(err);
      const code = err && err.message;
      if (code === "CAPACITY_FULL_NIGHT") return fail(`전날(${nightDate}) 보장인원(${err.capacity}명)이 다 차서 야간을 같이 신청할 수 없어요. 비번만 따로 신청할 수 없으니 다른 날짜를 선택해주세요.`);
      if (code === "CAPACITY_FULL_OFF") return fail(`이 날짜 보장인원(${err.capacity}명)이 다 차서 신청할 수 없어요.`);
      if (code === "DUPLICATE_ENTRY") return fail("이미 신청하신 기록이 있어요. 화면을 새로고침할게요.");
      alert("등록에 실패했어요: " + (code || err));
    }).finally(() => setSaving(false));
  };
  const handleSubmitRegister = () => {
    const moveMsg_ = moveBlockMsg_(selectedDate) || (offDutyNightDia && prevDateStr ? moveBlockMsg_(prevDateStr) : "");
    if (moveMsg_) {
      alert(moveMsg_);
      return;
    }
    if (offDutyNightDia) return handleSubmitOffDutyFirst();
    setSaving(true);
    // 저장 시점에 그날의 최신 데이터로 중복신청 여부와 보장인원 정원을 다시 확인해요
    // (동시 신청으로 인한 중복/초과 방지).
    waitForFirestore().then(() => Promise.all([VacFacade.getByDate(selectedDate, currentUser.branch), prevDateStr ? VacFacade.getByDate(prevDateStr, currentUser.branch) : Promise.resolve([]), isNightFormEntry && nextDateStr ? VacFacade.getByDate(nextDateStr, currentUser.branch) : Promise.resolve([])])).then(([freshDayRecords, prevDayRecords, nextDayRecords]) => {
      const freshActive = (freshDayRecords || []).filter(v => v.branch === currentUser.branch && v.status !== "취소됨");
      const prevDayActive = (prevDayRecords || []).filter(v => v.branch === currentUser.branch && v.status !== "취소됨");
      const alreadyMine = freshActive.some(v => v.employeeId === currentUser.id);
      if (alreadyMine) {
        setSaving(false);
        alert("이미 이 날짜에 신청하신 기록이 있어요. 화면을 새로고침할게요.");
        refreshDays([selectedDate]);
        setShowRegisterForm(false);
        return;
      }
      const freshCapacityCount = freshActive.filter(v => isCapacityType(v.vacationType)).length;
      const capacity = gyeongsanCapacity(currentUser.branch, selectedDate, freshActive, holidaySet, prevDayActive);
      if (freshCapacityCount >= capacity) {
        setSaving(false);
        alert(`앗, 방금 다른 분이 신청해서 이 날짜의 보장인원(${capacity}명)이 다 찼어요. 다른 날짜를 선택해주세요.`);
        refreshDays([selectedDate]); // 화면도 최신 상태로 갱신
        setShowRegisterForm(false);
        return;
      }

      // 야간 근무면 다음날 상황도 최신 데이터로 재확인해요
      let existingOffDuty = null; // 비번을 먼저 신청해둔 기록 (있으면 새로 만들지 않고 짝으로 연결)
      // (다음날이 명절 추첨 날짜면 비번을 넣지 않으니 다음날 확인도 건너뛰어요)
      if (isNightFormEntry && nextDateStr && !lotteryDates.has(nextDateStr)) {
        const nextDayActive = (nextDayRecords || []).filter(v => v.branch === currentUser.branch && v.status !== "취소됨");
        existingOffDuty = findCompatibleOffDutyRecord_(nextDayActive, currentUser.id, formType);
        // 보장인원 포함 종류(연차/분지/장재)만 다음날 자리(정원) 확인이 필요해요.
        // 청휴비/병가비 같은 미포함 짝은 자리를 안 차지하니 이 확인 자체가 필요 없어요.
        // 비번을 먼저 신청해둔 경우도 자리가 이미 확보돼 있어서 확인이 필요 없어요.
        if (isCapacityType(formType) && !existingOffDuty) {
          const nextDayCapacityCount = nextDayActive.filter(v => isCapacityType(v.vacationType)).length;
          const nextDayCapacity = gyeongsanCapacity(currentUser.branch, nextDateStr, nextDayActive, holidaySet, [...freshActive, {
            dia: formDia,
            vacationType: formType
          }]);
          if (nextDayCapacityCount >= nextDayCapacity) {
            setSaving(false);
            alert(`앗, 다음날(${nextDateStr})이 이미 다 차서 야간 신청을 저장할 수 없어요. 다른 날짜를 선택해주세요.`);
            refreshDays([selectedDate, nextDateStr]);
            setShowRegisterForm(false);
            return;
          }
        }
        // 다음날에 본인이 이미 다른 기록을 갖고 있으면, 비번 자동등록이 그 기록을 덮어쓸 수 있어 미리 막아요
        // (종류(capacity 여부)와 무관하게 항상 확인해야 해요)
        if (NIGHT_COMPANION_TYPE_MAP[formType] && !existingOffDuty && nextDayActive.some(v => v.employeeId === currentUser.id)) {
          setSaving(false);
          alert(`다음날(${nextDateStr})에 이미 본인 기록이 있는데, 이 야간의 비번(DIA가 ~로 끝나는 같은 종류 휴가)이 아니라서 연결할 수 없어요. 다음날 기록을 먼저 확인해주세요.`);
          refreshDays([selectedDate, nextDateStr]);
          setShowRegisterForm(false);
          return;
        }
      }

      // 순번(짝수달 1일 선착순 신청용) - 그 날짜 보장휴가 기록 수(취소 포함) 다음 번호로 자동 부여
      const capRecs = (freshDayRecords || []).filter(v => v.branch === currentUser.branch && isCapacityType(v.vacationType));
      const maxPriority = capRecs.reduce((m, v) => Math.max(m, Number(v.priority) || 0), 0);
      // 기록 수와 가장 큰 번호 중 큰 쪽 다음 번호 - 순번에 빈칸·중복이 있어도 겹치지 않게
      const priorityBase = Math.max(capRecs.length, maxPriority);
      const nextPriority = currentUser.branch === "경산" && isCapacityType(formType) ? priorityBase + 1 : null;
      // 트랜잭션 안에서 한 번 더 정원을 확인하는 검사 함수 - 위의 확인과 저장 사이에
      // 다른 사람이 끼어들어도 여기서 막혀요
      const capacityGuard = latestEntries => {
        const act = latestEntries.filter(v => v.branch === currentUser.branch && v.status !== "취소됨");
        const cnt = act.filter(v => isCapacityType(v.vacationType)).length;
        const cap = gyeongsanCapacity(currentUser.branch, selectedDate, act, holidaySet, prevDayActive);
        if (cnt >= cap) {
          const e = new Error("CAPACITY_FULL");
          e.capacity = cap;
          throw e;
        }
      };
      submitVacationRecord(nextPriority, capacityGuard, existingOffDuty);
    }).catch(err => {
      console.error(err);
      setSaving(false);
      alert("확인 중 오류가 발생했어요: " + (err && err.message ? err.message : err));
    });
  };

  // 중간관리자 확인 도장
  const handleConfirmStamp = (record, managerName) => {
    VacFacade.confirm(record.branch, record.date, record.id, managerName).then(() => {
      setMonthMap(prev => {
        const next = {
          ...prev
        };
        next[selectedDate] = (next[selectedDate] || []).map(v => v.id === record.id ? {
          ...v,
          confirmedBy: managerName
        } : v);
        return next;
      });
      // 야간/비번 짝이 있으면 반대쪽도 같이 확인 처리 - 짝이 있는 그 날짜만 콕 집어 반영해요
      confirmNightPairIfAny(record, managerName, pairRecord => {
        setMonthMap(prev => {
          const next = {
            ...prev
          };
          const pairDate = pairRecord.date;
          next[pairDate] = (next[pairDate] || []).map(v => v.id === pairRecord.id ? {
            ...v,
            confirmedBy: managerName
          } : v);
          return next;
        });
      });
    });
  };

  // 실수로 확인 처리한 기록을 다시 "대기중"으로 되돌려요 - 야간/비번 짝이 있고 그 짝도 확인된
  // 상태면, 짝도 같이 대기중으로 되돌려요 (확인 처리할 때 짝도 같이 확인되는 것과 대칭이에요).
  const handleUnconfirm = record => {
    if (!confirm(`${record.name}님의 ${record.vacationType} 확인을 취소하고 대기중으로 되돌릴까요?`)) return;
    VacFacade.update(record.branch, record.date, record.id, {
      confirmedBy: null,
      confirmedAt: null
    }).then(() => {
      setMonthMap(prev => {
        const next = {
          ...prev
        };
        next[selectedDate] = (next[selectedDate] || []).map(v => v.id === record.id ? {
          ...v,
          confirmedBy: null
        } : v);
        return next;
      });
      findNightPair(record).then(pairRecord => {
        if (!pairRecord || !pairRecord.confirmedBy) return;
        VacFacade.update(pairRecord.branch, pairRecord.date, pairRecord.id, {
          confirmedBy: null,
          confirmedAt: null
        }).then(() => {
          setMonthMap(prev => {
            const next = {
              ...prev
            };
            const pairDate = pairRecord.date;
            next[pairDate] = (next[pairDate] || []).map(v => v.id === pairRecord.id ? {
              ...v,
              confirmedBy: null
            } : v);
            return next;
          });
        });
      });
    });
  };

  // 중간관리자 - 대신 기록 폼 열기
  const openManagerForm = () => {
    setManagerTargetId("");
    setManagerFormType(NON_CAPACITY_TYPES[0]);
    setManagerFormDia("");
    setManagerFormNote("");
    setManagerFormOtherReason("");
    setManagerFormUnassigned(false);
    setManagerManualName("");
    setManagerTrainee(false);
    setShowManagerForm(true);
  };
  const branchAllEmployees = employees.filter(e => e.branch === currentUser.branch);
  // 🚚 대신 기록 대상자 - 고른 날짜 기준 명단이에요 (소속 이동 예약으로 들어올 사람은 미리 가입 번호로 넣고, 나간 사람은 빼요)
  const managerTargetList_ = (() => {
    const inc = incomingEmployees_(LAST_RAW_EMPLOYEES).filter(x => x.branch === currentUser.branch);
    return employeesOnDate_(branchAllEmployees, selectedDate || koreaTodayStr()).map(e => {
      const i = inc.find(x => x.name === e.name);
      return i ? {
        ...e,
        id: i.id,
        futureFrom: i.futureFrom
      } : e;
    });
  })();
  const handleSubmitManagerRecord = checked => {
    // ✏️ 이름 직접 입력(공란 등) - 명단에 없는 이름이라 직원 번호 없이 이름만 저장해요
    const isManual = !managerFormUnassigned && managerTargetId === "__manual__";
    if (isManual && !managerManualName.trim()) {
      alert("이름을 입력해주세요 (예: 공란)");
      return;
    }
    const target = isManual ? {
      id: "",
      name: managerManualName.trim()
    } : managerTargetList_.find(e => e.id === managerTargetId);

    // 대상자를 지정하는 경우에만 대상자 선택 확인
    if (!managerFormUnassigned && !target) {
      alert("대상자를 선택해주세요");
      return;
    }

    // 대상자 미정이면 DIA도 미지정으로 자동 처리
    // 대상자가 지정된 경우에는 DIA 선택 필수
    if (!managerFormUnassigned && !managerFormDia.trim()) {
      alert("DIA를 입력해주세요");
      return;
    }
    if (!managerFormUnassigned && managerFormType === "기타" && !managerFormOtherReason.trim()) {
      alert("기타 사유를 입력해주세요");
      return;
    }
    // 대상자 미정은 보통 "기타" - 사유를 비워두면 고른 근무 이름(임시1·시운전 등)이 사유가 돼요
    const otherReason_ = managerFormOtherReason.trim() || (managerFormUnassigned && managerFormDia.trim() ? managerFormDia.trim() : "");
    const baseVacationType_ = managerFormType === "기타" ? otherReason_ ? `기타: ${otherReason_}` : "기타" : managerFormType;
    // 🎓 견습기관사 휴가는 "견습: 연차"처럼 저장해요 - 보장인원 종류가 아니게 돼서 정원에 안 잡히고, 충당 현황에서도 충당 불필요(又)
    const finalVacationType = isManual && managerTrainee ? `견습: ${baseVacationType_}` : baseVacationType_;

    // ★ 대상자 미정이면 이름과 DIA 모두 미지정
    const finalName = managerFormUnassigned ? "미지정" : target.name;
    // 대상자 미정이어도 DIA(임시열차·시운전 등)를 골랐으면 그대로 저장해요 - 안 고르면 "미지정"
    const finalDia = managerFormUnassigned && !managerFormDia.trim() ? "미지정" : normalizeSInput_(currentUser.branch, selectedDate, managerFormDia, holidaySet);

    // 🆕 저장 전 확인 (최신 기록 기준) - 같은 사람을 같은 날 두 번 넣는 건 막고,
    // 보장인원을 넘으면 한 번 물어봐요 (운용 판단으로 넘겨서 기록하는 건 가능)
    if (checked !== true) {
      setManagerSaving(true);
      waitForFirestore().then(() => Promise.all([VacFacade.getByDate(selectedDate, currentUser.branch), prevDateStr ? VacFacade.getByDate(prevDateStr, currentUser.branch) : Promise.resolve([])])).then(([dayRecs, prevRecs]) => {
        setManagerSaving(false);
        const active = (dayRecs || []).filter(v => v.branch === currentUser.branch && v.status !== "취소됨");
        const prevActive = (prevRecs || []).filter(v => v.branch === currentUser.branch && v.status !== "취소됨");
        // 직접 입력(공란 등)은 같은 날 여러 칸이 있을 수 있어서, 이름과 DIA가 둘 다 같을 때만 막아요
        if (isManual && active.some(v => !v.unassigned && v.name === target.name && v.dia === finalDia)) {
          alert(`이 날짜(${selectedDate})에 ${target.name} ${finalDia} 기록이 이미 있어요. 기존 기록을 확인해주세요.`);
          return;
        }
        if (!isManual && !managerFormUnassigned && target && active.some(v => !v.unassigned && (v.employeeId === target.id || v.name === target.name))) {
          alert(`${target.name}님은 이 날짜(${selectedDate})에 이미 기록이 있어요.\n같은 사람을 같은 날 두 번 기록할 수 없어요. 기존 기록을 확인해주세요.`);
          return;
        }
        if (isCapacityType(finalVacationType)) {
          const cnt = active.filter(v => isCapacityType(v.vacationType)).length;
          const cap = gyeongsanCapacity(currentUser.branch, selectedDate, active, holidaySet, prevActive);
          if (cnt >= cap && !confirm(`이 날짜는 보장인원(${cap}명)이 다 찼어요. (지금 ${cnt}명)\n그래도 기록할까요?`)) return;
        }
        handleSubmitManagerRecord(true);
      }).catch(err => {
        setManagerSaving(false);
        console.error(err);
        alert("확인 중 오류가 발생했어요: " + (err && err.message ? err.message : err));
      });
      return;
    }

    // 비번(~)으로 입력하면 전날 야간도 같이 기록해요 (본인 신청과 같은 규칙, 운용은 정원 확인 없음)
    // 병가·청휴 같은 보장인원 미포함 종류는 운용이 확인 후 야간·비번을 각각 직접 입력해요 (자동 짝 입력 안 함)
    const offNightDia = !managerFormUnassigned && !isManual && isCapacityType(finalVacationType) && NIGHT_COMPANION_TYPE_MAP[finalVacationType] && prevDateStr ? offDutyDiaToNightDia_(finalDia, currentUser.branch) : null;
    if (offNightDia) {
      const branch = currentUser.branch;
      const nightDate = prevDateStr;
      const nightDia = normalizeSInput_(branch, nightDate, offNightDia, holidaySet);
      const companionTypeOff = NIGHT_COMPANION_TYPE_MAP[finalVacationType];
      setManagerSaving(true);
      VacFacade.getByDate(nightDate, branch).then(nightRecs => {
        const nightActive = (nightRecs || []).filter(v => v.branch === branch && v.status !== "취소됨");
        if (nightActive.some(v => v.employeeId === target.id)) {
          alert(`${target.name}님은 전날(${nightDate})에 이미 기록이 있어서 야간을 자동으로 넣을 수 없어요. 전날 기록을 먼저 확인해주세요.`);
          return;
        }
        const nightPriority = isCapacityType(finalVacationType) ? nextPriorityFor_(nightRecs, branch) : null;
        const common = {
          name: target.name,
          branch,
          employeeId: target.id,
          recordedBy: currentUser.name
        };
        const nightRecord = {
          ...common,
          vacationType: finalVacationType,
          dia: nightDia,
          date: nightDate,
          ...(nightPriority != null ? {
            priority: nightPriority
          } : {}),
          ...(managerFormNote.trim() ? {
            note: managerFormNote.trim()
          } : {})
        };
        const offRecord = {
          ...common,
          vacationType: companionTypeOff,
          dia: finalDia,
          date: selectedDate
        };
        return VacFacade.add(branch, nightDate, nightRecord).then(nightId => VacFacade.add(branch, selectedDate, offRecord).catch(err => {
          // 비번 저장 실패 → 방금 넣은 야간도 지워서 되돌려요
          return VacFacade.remove(branch, nightDate, nightId).catch(e2 => console.error("야간 되돌리기 실패:", e2)).then(() => {
            throw err;
          });
        }).then(offId => {
          setShowManagerForm(false);
          setMonthMap(prev => ({
            ...prev,
            [nightDate]: [...(prev[nightDate] || []), {
              id: nightId,
              ...nightRecord,
              status: "정상"
            }],
            [selectedDate]: [...(prev[selectedDate] || []), {
              id: offId,
              ...offRecord,
              status: "정상"
            }]
          }));
          if (isCapacityType(companionTypeOff)) renumberDayPriorities(selectedDate, branch);
          alert(`${target.name}님 전날(${nightDate}) 야간 ${nightDia}와 비번 ${finalDia}를 같이 기록했어요.`);
        }));
      }).catch(err => {
        console.error(err);
        alert("등록에 실패했어요: " + (err && err.message ? err.message : err));
      }).finally(() => setManagerSaving(false));
      return;
    }
    setManagerSaving(true);

    // 본인 신청과 동일한 방식으로 순번을 자동 부여해요 - 그날 그 소속의 보장휴가 기록 수(취소 포함)
    // 다음 번호로. "대상자 미정"이나 보장인원 미포함 항목(기타 등)은 순번 자체가 필요 없어요.
    const assignPriority = () => {
      if (managerFormUnassigned || !isCapacityType(finalVacationType)) return Promise.resolve(null);
      return VacFacade.getByDate(selectedDate, currentUser.branch).then(dayRecords => {
        const count = (dayRecords || []).filter(v => isCapacityType(v.vacationType)).length;
        return count + 1;
      });
    };

    // 야간 근무면 다음날 "비번" 기록도 자동으로 같이 등록해요 (본인 신청과 동일한 규칙).
    // 대상자 미정인 경우엔 실제 DIA가 없어서 야간 판단 자체가 불가능하니 건너뛰어요.
    const companionType = NIGHT_COMPANION_TYPE_MAP[finalVacationType];
    // 병가·청휴(보장인원 미포함)는 다음날 병가비·청휴비를 자동으로 넣지 않아요 - 운용이 따로 입력
    const shouldAddCompanion = !managerFormUnassigned && !isManual && isCapacityType(finalVacationType) && companionType && nextDateStr && isNightShiftCode(finalDia, currentUser.branch);
    assignPriority().then(priority => {
      const newRecord = {
        name: finalName,
        branch: currentUser.branch,
        employeeId: managerFormUnassigned ? "" : target.id,
        vacationType: finalVacationType,
        // ★ 대상자 미정이면 미지정
        dia: finalDia,
        date: selectedDate,
        recordedBy: currentUser.name,
        ...(priority != null ? {
          priority
        } : {}),
        ...(managerFormUnassigned ? {
          unassigned: true
        } : {}),
        ...(managerFormNote.trim() ? {
          note: managerFormNote.trim()
        } : {})
      };
      return VacFacade.add(currentUser.branch, selectedDate, newRecord).then(id => ({
        id,
        ...newRecord
      }));
    }).then(savedRecord => {
      if (!shouldAddCompanion) return {
        savedRecord,
        companionRecord: null
      };
      const companionRecord = {
        name: finalName,
        branch: currentUser.branch,
        employeeId: target.id,
        vacationType: companionType,
        dia: nightDiaToOffDutyDia(finalDia),
        date: nextDateStr,
        recordedBy: currentUser.name
      };
      return VacFacade.getByDate(nextDateStr, currentUser.branch).then(nextRecs => {
        const nextActive = (nextRecs || []).filter(v => v.branch === currentUser.branch && v.status !== "취소됨");
        // 대상자가 다음날 비번을 이미 갖고 있으면 새로 만들지 않고 짝으로 연결해요 (중복 방지)
        const existing = findCompatibleOffDutyRecord_(nextActive, target.id, finalVacationType);
        if (existing) {
          const patch = {
            vacationType: companionType,
            dia: nightDiaToOffDutyDia(finalDia)
          };
          return VacFacade.update(currentUser.branch, nextDateStr, existing.id, patch).then(() => ({
            savedRecord,
            companionRecord: {
              ...existing,
              ...patch
            },
            companionLinked: true
          }));
        }
        if (nextActive.some(v => v.employeeId === target.id)) {
          alert(`기록은 저장됐어요. 다만 ${target.name}님은 다음날(${nextDateStr})에 이미 다른 기록이 있어서 비번은 자동으로 넣지 않았어요.`);
          return {
            savedRecord,
            companionRecord: null
          };
        }
        return VacFacade.add(currentUser.branch, nextDateStr, companionRecord).then(id => {
          if (isCapacityType(companionType)) renumberDayPriorities(nextDateStr, currentUser.branch);
          return id;
        }).then(id => ({
          savedRecord,
          companionRecord: {
            id,
            ...companionRecord
          }
        }));
      }).catch(err => {
        console.error("비번 자동 등록 실패:", err);
        alert("기록은 저장됐지만, 다음날 비번 자동 등록에 실패했어요. 다음날에 직접 비번을 추가로 입력해주세요.");
        return {
          savedRecord,
          companionRecord: null
        };
      });
    }).then(({
      savedRecord,
      companionRecord,
      companionLinked
    }) => {
      setShowManagerForm(false);
      // 방금 등록한 기록(+성공한 경우 짝 비번)만 화면에 콕 집어 반영해요 - 달 전체를 다시 읽지 않아요
      setMonthMap(prev => {
        const next = {
          ...prev
        };
        next[selectedDate] = [...(next[selectedDate] || []), {
          ...savedRecord,
          status: "정상"
        }];
        if (companionRecord && companionLinked) {
          next[nextDateStr] = (next[nextDateStr] || []).map(v => v.id === companionRecord.id ? {
            ...v,
            ...companionRecord
          } : v);
        } else if (companionRecord) {
          next[nextDateStr] = [...(next[nextDateStr] || []), {
            ...companionRecord,
            status: "정상"
          }];
        }
        return next;
      });
    }).catch(err => {
      console.error(err);
      alert("등록에 실패했어요: " + (err && err.message ? err.message : err));
    }).finally(() => {
      setManagerSaving(false);
    });
  };
  // "대상자 미정"으로 먼저 등록해둔 기록에, 나중에 실제 사람+DIA를 같이 배정해요.
  // employeeId는 보안규칙상 수정이 안 돼서, 기존 기록을 지우고 그 내용 그대로 새로 등록하는 방식이에요.
  const [assigningRecordId, setAssigningRecordId] = useState(null);
  const [assignPersonId, setAssignPersonId] = useState("");
  const [assignDia, setAssignDia] = useState("");

  // 선택한 직원의 그 날짜 원래(평소) 교번을 자동으로 계산 - DIA 기본값 채워주기용
  const codeForEmployeeOnDate = (empId, dateStr) => {
    const emp = branchAllEmployees.find(e => e.id === empId) || managerTargetList_.find(e => e.id === empId);
    const teamKey = REVERSE_TEAM_MAP[currentUser.branch];
    const order = GYOBUN_ORDER[teamKey] || [];
    if (!emp || !BASE_DATE || !order.length) return "";
    const bc = baseCodeForPersonOnDate_(employees, emp.name, emp.branch, dateStr, emp.baseCode);
    if (!bc) return "";
    const offset = diffDays_(BASE_DATE, dateStr);
    return shiftCodeByDays_(order, bc, offset);
  };
  const isNightish_ = dia => {
    const d = String(dia || "").trim();
    return !!d && (d.endsWith("~") || isNightShiftCode(d, currentUser.branch));
  };
  const closeYield_ = () => {
    setYieldFrom(null);
    setYieldPickDate(null);
  };
  const openYield_ = record => {
    setYieldFrom(record);
    setYieldToId("");
    setYieldType(CAPACITY_TYPES.includes(record.vacationType) ? record.vacationType : "연차");
  };
  const doYield_ = () => {
    const from = yieldFrom;
    const to = branchAllEmployees.find(e => e.id === yieldToId);
    if (!from || !to) return alert("양보받을 분을 골라주세요.");
    const toDia = codeForEmployeeOnDate(to.id, from.date);
    if (!confirm(`${from.date} ${from.name}님(${from.vacationType}, 순번 ${from.priority || "-"})의 휴가를\n${to.name}님(${yieldType}, ${toDia || "교번 없음"})에게 양보할까요?\n\n${to.name}님이 ${from.priority || "-"}번 순번을 그대로 이어받아요.`)) return;
    setYieldBusy(true);
    const branch = from.branch;
    VacFacade.getByDate(from.date, branch).then(recs => {
      const active = (recs || []).filter(v => v.branch === branch && v.status !== "취소됨");
      if (active.some(v => v.employeeId === to.id || v.name === to.name)) throw new Error(`${to.name}님은 이날 이미 휴가 기록이 있어요.`);
      const maxP = Math.max(0, ...(recs || []).map(v => Number(v.priority) || 0));
      // 양보한 기록은 취소 처리 + 맨 뒤 순번으로 (취소 기록도 순번을 차지하니 받는 분과 번호가 겹치지 않게)
      // 빈자리 알림이 잘못 가지 않게 cancel 대신 update로 처리해요 (자리는 그대로 받는 분이 차지)
      return VacFacade.update(branch, from.date, from.id, {
        status: "취소됨",
        priority: maxP + 1,
        yieldedTo: to.name,
        yieldedBy: currentUser.name,
        note: `${from.note ? from.note + " · " : ""}${to.name}님에게 양보`
      }).then(() => VacFacade.add(branch, from.date, {
        name: to.name,
        branch,
        employeeId: to.id,
        vacationType: yieldType,
        dia: toDia,
        date: from.date,
        recordedBy: currentUser.name,
        ...(from.priority != null && from.priority !== "" ? {
          priority: from.priority
        } : {}),
        yieldedFrom: from.name,
        note: `${from.name}님 양보`
      }));
    }).then(() => VacFacade.getByDate(from.date, branch)).then(fresh => {
      setMonthMap(prev => ({
        ...prev,
        [from.date]: fresh || []
      }));
      closeYield_();
      // 야간·비번은 짝 날짜도 따로 양보해야 해요 (양보는 짝을 자동으로 같이 취소하지 않아요)
      const pairHint = isNightish_(from.dia) ? `\n\n🌙 야간·비번 휴가예요. ${String(from.dia).endsWith("~") ? "전날 야간" : "다음날 비번"}도 ${to.name}님에게 따로 양보 처리해 주세요.` : "";
      alert(`🤝 ${to.name}님에게 양보 처리했어요.${pairHint}`);
    }).catch(err => alert("양보 처리 실패: " + (err && err.message ? err.message : err))).finally(() => setYieldBusy(false));
  };
  const startAssigning = record => {
    setAssigningRecordId(record.id);
    setAssignPersonId("");
    setAssignDia("");
  };
  const handleAssignPersonSelect = (record, personId) => {
    setAssignPersonId(personId);
    // 사람을 고르면, 그 사람의 그날 원래 교번을 DIA 기본값으로 자동으로 채워줘요 (원하면 아래에서 바꿀 수 있어요)
    const autoDia = personId ? codeForEmployeeOnDate(personId, record.date) : "";
    setAssignDia(autoDia || "");
  };
  const handleConfirmAssign = record => {
    const target = branchAllEmployees.find(e => e.id === assignPersonId);
    if (!target) {
      alert("사람을 선택해주세요");
      return;
    }
    if (!assignDia.trim()) {
      alert("DIA를 선택해주세요");
      return;
    }
    // 🔗 쉬는 날(휴N)인 사람에게 배정하면 = 휴충당 - 휴충당 현황에 "확정"으로 자동 등록하고, 충당 현황 휴충당 줄에도 들어가요
    const linkDuty = record.dia && record.dia !== "미지정" ? record.dia : String(record.vacationType || "").startsWith("기타: ") ? String(record.vacationType).slice(4).trim() : "";
    const isRestAssign = /^휴/.test(assignDia.trim());
    const hyuId = isRestAssign ? `${target.id}_${record.date}` : null;
    if (!confirm(`${target.name}님 / ${assignDia}(으)로 배정할까요?${isRestAssign ? `\n\n쉬는 날이라 휴충당(${linkDuty || "근무 미정"})으로도 자동 등록돼요.` : ""}`)) return;
    if (record && record.hyuLinkId) window.HyuchungdangAPI.remove(record.hyuLinkId).catch(() => {}); // 🔗 연결된 휴충당도 같이 지워요
    VacFacade.remove(record.branch, record.date, record.id).then(() => {
      const newRecord = {
        name: target.name,
        branch: currentUser.branch,
        employeeId: target.id,
        vacationType: record.vacationType,
        dia: assignDia.trim(),
        date: record.date,
        recordedBy: currentUser.name,
        ...(isRestAssign ? {
          hyuLinkId: hyuId,
          hyuDuty: linkDuty,
          confirmedBy: currentUser.name
        } : {}),
        ...(record.note ? {
          note: record.note
        } : {})
      };
      return VacFacade.add(currentUser.branch, record.date, newRecord).then(id => {
        if (!isRestAssign) return {
          id,
          ...newRecord
        };
        return window.HyuchungdangAPI.request(hyuId, {
          employeeId: target.id,
          name: target.name,
          branch: currentUser.branch,
          date: record.date,
          originalDia: assignDia.trim(),
          assignedByAdmin: true,
          linkedVacationId: id,
          ...(linkDuty ? {
            substituteDia: linkDuty
          } : {})
        }).then(() => linkDuty ? window.HyuchungdangAPI.update(hyuId, {
          confirmedBy: newRecord.confirmedBy,
          notified: false
        }) : null).catch(err => alert("휴충당 자동 등록 실패 - 휴충당 관리에서 직접 넣어주세요: " + (err && err.message ? err.message : err))).then(() => ({
          id,
          ...newRecord
        }));
      });
    }).then(savedRecord => {
      setAssigningRecordId(null);
      setAssignPersonId("");
      setAssignDia("");
      // 지운 "미지정" 기록을 새로 배정된 기록으로 콕 집어 교체해요 - 달 전체를 다시 읽지 않아요
      setMonthMap(prev => {
        const next = {
          ...prev
        };
        const dateKey = savedRecord.date;
        next[dateKey] = (next[dateKey] || []).filter(v => v.id !== record.id).concat({
          ...savedRecord,
          status: "정상"
        });
        return next;
      });
    }).catch(err => {
      console.error(err);
      alert("배정에 실패했어요: " + (err && err.message ? err.message : err));
    });
  };
  const touchStartX = useRef(null);
  const dayTouchStartX = useRef(null); // 날짜 상세 모달 스와이프용
  const dayGridRef = useRef(null);
  // 날짜 상세 휴가 표 - 날짜를 넘기면 항상 맨 앞(이름)부터, 표가 넓으면 손으로 밀어서 오른쪽을 봐요
  const dayTableScrollRef = useRef(null);
  useEffect(() => {
    if (dayTableScrollRef.current) dayTableScrollRef.current.scrollLeft = 0;
  }, [selectedDate]);
  // 표가 화면보다 넓을 때는 표 위에서 미는 동작이 날짜 넘기기가 아니라 표 옆으로 밀기가 되게 해요
  const stopIfDayTableScrolls_ = e => {
    const el = dayTableScrollRef.current;
    if (el && el.scrollWidth > el.clientWidth + 2) e.stopPropagation();
  };
  const [daySlideX, setDaySlideX] = useState(0);
  const [daySlideTransition, setDaySlideTransition] = useState(false);
  const gridRef = useRef(null);
  const [slideX, setSlideX] = useState(0);
  const [slideTransition, setSlideTransition] = useState(false);
  const handleTouchStart = e => {
    touchStartX.current = e.touches[0].clientX;
    setSlideTransition(false);
  };
  const handleTouchMove = e => {
    if (touchStartX.current == null) return;
    setSlideX(e.touches[0].clientX - touchStartX.current);
  };
  const handleTouchEnd = () => {
    if (touchStartX.current == null) return;
    const dx = slideX;
    touchStartX.current = null;
    const width = gridRef.current ? gridRef.current.offsetWidth : 320;
    if (Math.abs(dx) > 60) {
      const dir = dx < 0 ? 1 : -1; // dir 1 = 다음달(왼쪽으로 스와이프), -1 = 이전달
      setSlideTransition(true);
      setSlideX(-dir * width); // 현재 페이지가 화면 밖으로 완전히 빠져나감
      setTimeout(() => {
        changeMonth(dir);
        setSlideTransition(false);
        setSlideX(dir * width); // 다음 페이지를 반대편 화면 밖에 미리 배치
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            setSlideTransition(true);
            setSlideX(0); // 화면 안으로 슬라이드 인
          });
        });
      }, 220);
    } else {
      setSlideTransition(true);
      setSlideX(0);
    }
  };

  // 날짜 상세 모달 스와이프 - 월 달력과 같은 방식의 슬라이드 애니메이션
  const handleDayTouchStart = e => {
    dayTouchStartX.current = e.touches[0].clientX;
    setDaySlideTransition(false);
  };
  const handleDayTouchMove = e => {
    if (dayTouchStartX.current == null) return;
    if (showManagerForm || showRegisterForm) return; // 폼 작성 중엔 드래그 무시
    setDaySlideX(e.touches[0].clientX - dayTouchStartX.current);
  };
  const handleDayTouchEnd = () => {
    if (dayTouchStartX.current == null) return;
    dayTouchStartX.current = null;
    if (showManagerForm || showRegisterForm) {
      setDaySlideX(0);
      return;
    }
    const dx = daySlideX;
    const width = dayGridRef.current ? dayGridRef.current.offsetWidth : 320;
    if (Math.abs(dx) > 60) {
      const dir = dx < 0 ? 1 : -1; // dir 1 = 다음날(왼쪽으로 스와이프), -1 = 이전날
      setDaySlideTransition(true);
      setDaySlideX(-dir * width);
      setTimeout(() => {
        changeDay(dir);
        setDaySlideTransition(false);
        setDaySlideX(dir * width);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            setDaySlideTransition(true);
            setDaySlideX(0);
          });
        });
      }, 220);
    } else {
      setDaySlideTransition(true);
      setDaySlideX(0);
    }
  };

  // 운용 전용 - 전날/다음날 요약 칸 (읽기 전용, 간략하게)
  const renderCompactDayColumn = (dateStr, records, label) => {
    const branchRecords = sortRecordsForDisplay(records);
    const activeRecs = branchRecords.filter(v => v.status !== "취소됨");
    const capacityActive = activeRecs.filter(v => isCapacityType(v.vacationType));
    const colPrevDate = new Date(dateStr + "T00:00:00");
    colPrevDate.setDate(colPrevDate.getDate() - 1);
    const colPrevKey = `${colPrevDate.getFullYear()}-${pad2(colPrevDate.getMonth() + 1)}-${pad2(colPrevDate.getDate())}`;
    const colPrevActive = (monthMap[colPrevKey] || []).filter(v => v.branch === currentUser.branch && v.status !== "취소됨");
    const capacity = gyeongsanCapacity(currentUser.branch, dateStr, activeRecs, holidaySet, colPrevActive);
    return /*#__PURE__*/React.createElement("div", {
      style: {
        flex: "3 3 0",
        minWidth: 0,
        background: "#fff",
        border: "1px solid #eee",
        borderRadius: "10px",
        padding: "14px",
        height: "63vh",
        overflowY: "auto",
        boxSizing: "border-box"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        height: "64px",
        boxSizing: "border-box"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        fontWeight: 700,
        color: "#888",
        marginBottom: "2px"
      }
    }, label), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "15px",
        fontWeight: 700,
        marginBottom: "2px",
        lineHeight: "22px",
        color: dateHeaderColor(dateStr, holidaySet)
      }
    }, dateStr, " (", weekdayShort(dateStr), ")"), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        color: "#666"
      }
    }, "휴가자 ", activeRecs.length, "명 · 보장대상 ", capacityActive.length, "/", capacity, "명")), branchRecords.length === 0 ? /*#__PURE__*/React.createElement("div", {
      style: {
        textAlign: "center",
        color: "#aaa",
        padding: "16px 0",
        fontSize: "12px"
      }
    }, "등록된 휴가가 없어요") : /*#__PURE__*/React.createElement("table", {
      style: {
        width: "100%",
        borderCollapse: "collapse",
        fontSize: "12px"
      }
    }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
      style: {
        borderBottom: "2px solid #333"
      }
    }, /*#__PURE__*/React.createElement("th", {
      style: {
        ...tbl.th,
        fontSize: "11px",
        padding: "5px 3px"
      }
    }, "#"), /*#__PURE__*/React.createElement("th", {
      style: {
        ...tbl.th,
        textAlign: "left",
        fontSize: "11px",
        padding: "5px 3px"
      }
    }, "이름"), /*#__PURE__*/React.createElement("th", {
      style: {
        ...tbl.th,
        textAlign: "left",
        fontSize: "11px",
        padding: "5px 3px"
      }
    }, "휴가명"), /*#__PURE__*/React.createElement("th", {
      style: {
        ...tbl.th,
        fontSize: "11px",
        padding: "5px 3px"
      }
    }, "DIA"), /*#__PURE__*/React.createElement("th", {
      style: {
        ...tbl.th,
        textAlign: "left",
        fontSize: "11px",
        padding: "5px 3px"
      }
    }, "확인"))), /*#__PURE__*/React.createElement("tbody", null, branchRecords.map((v, idx) => {
      const cancelled = v.status === "취소됨";
      const cap = isCapacityType(v.vacationType);
      const prevCap = idx > 0 ? isCapacityType(branchRecords[idx - 1].vacationType) : null;
      const showGroupHeader = idx === 0 || cap !== prevCap;
      return /*#__PURE__*/React.createElement(React.Fragment, {
        key: v.id
      }, showGroupHeader && /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
        colSpan: 5,
        style: {
          padding: "6px 3px 4px",
          fontSize: "13px",
          fontWeight: 800,
          color: cap ? "#1b3a5c" : "#666",
          background: cap ? "#eaf1ff" : "#f2f2f2"
        }
      }, cap ? "🟢 보장인원 포함" : "⚪ 보장인원 미포함")), /*#__PURE__*/React.createElement("tr", {
        style: {
          borderBottom: "1px solid #eee",
          opacity: cancelled ? 0.45 : 1,
          textDecoration: cancelled ? "line-through" : "none"
        }
      }, /*#__PURE__*/React.createElement("td", {
        style: {
          ...tbl.td,
          padding: "6px 3px"
        }
      }, isCapacityType(v.vacationType) && v.priority != null && v.priority !== "" ? v.priority : idx + 1), /*#__PURE__*/React.createElement("td", {
        style: {
          ...tbl.td,
          textAlign: "left",
          padding: "6px 3px"
        }
      }, /*#__PURE__*/React.createElement("span", {
        style: {
          color: v.unassigned ? "#e08a20" : undefined,
          fontWeight: v.unassigned ? 700 : undefined
        }
      }, v.unassigned ? "🔔" : TYPE_ICON[v.vacationType] || "📌", " ", v.unassigned && v.dia && v.dia !== "미지정" ? v.dia : v.name)), /*#__PURE__*/React.createElement("td", {
        style: {
          ...tbl.td,
          textAlign: "left",
          padding: "6px 3px"
        }
      }, v.vacationType), /*#__PURE__*/React.createElement("td", {
        style: {
          ...tbl.td,
          fontWeight: 700,
          color: "#1b3a5c",
          padding: "6px 3px"
        }
      }, withSLabel(v.branch, v.date, v.dia, holidaySet)), /*#__PURE__*/React.createElement("td", {
        style: {
          ...tbl.td,
          textAlign: "left",
          padding: "6px 3px"
        }
      }, cancelled ? "-" : v.confirmedBy ? /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#1caa5c"
        }
      }, "✅", v.confirmedBy) : /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#ccc"
        }
      }, "대기중"))));
    }))));
  };
  return /*#__PURE__*/React.createElement("div", {
    style: cal.wrap
  }, isSuperAdmin && /*#__PURE__*/React.createElement(ReadMeterBadge_, null), /*#__PURE__*/React.createElement("div", {
    style: {
      ...cal.header,
      position: "relative"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: cal.headerTop
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      alignItems: "center",
      // 새로고침이 있으면 이름 줄이 한 줄을 다 쓰고, 메뉴는 항상 다음 줄로 내려가요 (겹치지 않게)
      ...(onRefresh ? {
        width: "100%"
      } : {})
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: cal.userName
  }, currentUser === null || currentUser === void 0 ? void 0 : currentUser.name, "님"), isMidManager && /*#__PURE__*/React.createElement("button", {
    style: cal.switchUserBtn,
    onClick: onSwitchUser
  }, "전환"), canActAsManager && actingAsManager && /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: "11px",
      fontWeight: 700,
      background: "#FAEEDA",
      color: "#633806",
      padding: "2px 7px",
      borderRadius: "6px",
      marginLeft: "6px",
      whiteSpace: "nowrap"
    }
  }, "운용 중"), onRefresh && /*#__PURE__*/React.createElement("button", {
    "aria-label": "새로고침",
    style: {
      marginLeft: "auto",
      border: "none",
      background: "rgba(255,255,255,0.10)",
      borderRadius: "16px",
      padding: "5px 9px",
      display: "flex",
      flexDirection: "row",
      alignItems: "center",
      gap: "4px",
      cursor: "pointer",
      flexShrink: 0
    },
    onClick: e => {
      // 기관사는 1분에 한 번만 새로 읽어요 (계속 눌러도 읽기가 늘지 않게) - 운용은 제한 없이
      if (!isMidManager && Date.now() - (window.__lastRefreshAt_ || 0) < 60000) {
        onRefresh(true);
        return;
      }
      try {
        e.currentTarget.firstChild.animate([{
          transform: "rotate(0deg)"
        }, {
          transform: "rotate(360deg)"
        }], {
          duration: 500
        });
      } catch (_) {}
      window.__lastRefreshAt_ = Date.now();
      window.__keepActingAsManager = actingAsManager;
      setTimeout(() => onRefresh(), 350);
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: "16px",
      lineHeight: 1,
      display: "inline-block"
    }
  }, "🔄"), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: "13px",
      color: "#e6ebf2",
      fontWeight: 700
    }
  }, "새로고침"))), /*#__PURE__*/React.createElement("div", {
    style: {
      ...cal.headerBtnRow,
      marginLeft: "auto",
      flexWrap: "nowrap",
      alignItems: "center",
      gap: "6px"
    }
  }, (isAdmin || isSuperAdmin) && !ghosting && /*#__PURE__*/React.createElement("button", {
    "aria-label": "관리자 메뉴",
    style: {
      ...HEADER_ICON_BTN_,
      position: "relative"
    },
    onClick: () => isAdmin ? openPanel(setShowAdminMenu) : setActingAsManager(v => !v)
  }, headerBtnInner_("⚙️", "관리자"), isAdmin && adminAlertCount > 0 && /*#__PURE__*/React.createElement("span", {
    style: ALERT_BADGE_
  }, adminAlertCount)), currentUser.branch === "경산" && !isMidManager && !ghosting && /*#__PURE__*/React.createElement("a", {
    href: BAND_URL,
    target: "_blank",
    rel: "noopener noreferrer",
    "aria-label": "밴드",
    style: {
      ...HEADER_ICON_BTN_,
      background: "#06C755"
    }
  }, headerBtnInner_(/*#__PURE__*/React.createElement("img", {
    src: BAND_ICON_SRC,
    alt: "",
    style: {
      width: "20px",
      height: "20px",
      borderRadius: "5px",
      display: "block"
    }
  }), "밴드")), !isMidManager && /*#__PURE__*/React.createElement("button", {
    "aria-label": "사용법",
    style: HEADER_ICON_BTN_,
    onClick: () => openPanel(setShowGuide)
  }, headerBtnInner_("📖", "사용법")), !isMidManager && !ghosting && /*#__PURE__*/React.createElement("button", {
    "aria-label": "내 휴가현황",
    style: {
      ...HEADER_ICON_BTN_,
      background: "rgba(255,255,255,0.28)"
    },
    onClick: () => openPanel(setShowMyVacations)
  }, headerBtnInner_("🗓️", "내 휴가")), currentUser.branch === "경산" && isMidManager && !ghosting && /*#__PURE__*/React.createElement("button", {
    style: {
      ...HEADER_ICON_BTN_,
      width: "auto",
      padding: "0 12px"
    },
    onClick: () => openPanel(setShowHyuchungdangAdmin)
  }, headerBtnInner_("🔁", "휴충당 현황")), isMidManager && !ghosting && canSeeFill && (isSuperAdmin || isMidManagerUser(currentUser, managers)) && /*#__PURE__*/React.createElement("button", {
    style: {
      ...HEADER_ICON_BTN_,
      width: "auto",
      padding: "0 12px"
    },
    onClick: () => openPanel(setShowFillStatus)
  }, headerBtnInner_("📋", "충당 현황")))), !isMidManager && !ghosting && mySeatMoveInfo_ && seatMoveSeen_ !== mySeatMoveInfo_.groupId && koreaTodayStr() <= shiftDateStr_(mySeatMoveInfo_.date, 14) && (() => {
    const mv = mySeatMoveInfo_;
    const fromC = codeOnBase_(currentUser.branch, mv.fromBase, mv.date);
    const toC = codeOnBase_(currentUser.branch, mv.toBase, mv.date);
    const future = mv.date > koreaTodayStr();
    return /*#__PURE__*/React.createElement("div", {
      style: {
        margin: "10px 12px 0",
        padding: "10px 12px",
        borderRadius: "12px",
        background: "#E6F1FB",
        border: "1px solid #85B7EB",
        color: "#0C447C",
        fontSize: "13px",
        fontWeight: 700,
        lineHeight: 1.5
      }
    }, "🔄 ", mdLabel_(mv.date), "부터 내 자리가 바뀌", future ? "어요" : "었어요", fromC && toC ? ` (${mv.date} 기준 ${fromC} → ${toC})` : "", /*#__PURE__*/React.createElement("div", {
      style: {
        fontWeight: 600,
        fontSize: "12px",
        marginTop: "2px"
      }
    }, "그날 이후로 신청해 둔 휴가는 교번이 예전 자리 기준일 수 있어요 · 내 휴가현황에서 확인해 주세요"), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: "8px",
        marginTop: "8px"
      }
    }, /*#__PURE__*/React.createElement("button", {
      style: {
        padding: "6px 12px",
        borderRadius: "8px",
        border: "none",
        background: "#185FA5",
        color: "#fff",
        fontWeight: 800,
        fontSize: "13px",
        cursor: "pointer"
      },
      onClick: () => openPanel(setShowMyVacations)
    }, "내 휴가 확인"), /*#__PURE__*/React.createElement("button", {
      style: {
        padding: "6px 12px",
        borderRadius: "8px",
        border: "1px solid #85B7EB",
        background: "#fff",
        color: "#0C447C",
        fontWeight: 800,
        fontSize: "13px",
        cursor: "pointer"
      },
      onClick: () => {
        try {
          localStorage.setItem("seat_move_seen_" + currentUser.id, mv.groupId);
        } catch (_) {}
        setSeatMoveSeen_(mv.groupId);
      }
    }, "확인")));
  })(), currentUser.branch === "경산" && !isMidManager && !ghosting && lotteryBanner && (() => {
    // 명절 응모 배너 - 평소엔 안 보이고, 응모 기간·응모 후 명절이 끝날 때까지만 보여요
    const ev = lotteryBanner.event || {};
    const title = `${ev.year ? ev.year + " " : ""}${ev.holidayName || "명절"}`; // 폰에서 한 줄로 보이게 짧게 (예: 2027 설날)
    const end = String(ev.applyEnd || "");
    const endLabel = end.length >= 10 ? `${Number(end.slice(5, 7))}/${Number(end.slice(8, 10))} 마감` : "";
    const isOpen = lotteryBanner.kind === "open";
    const text = isOpen ? `${title} 응모 중${endLabel ? " · " + endLabel : ""}` : lotteryBanner.kind === "result" ? `${title} 추첨 결과가 나왔어요` : `${title} 응모 완료 · 추첨 대기 중`;
    const action = isOpen ? "응모하기" : lotteryBanner.kind === "result" ? "결과 보기" : "응모 확인";
    return /*#__PURE__*/React.createElement("button", {
      type: "button",
      onClick: () => openPanel(setShowLotteryApply),
      style: {
        width: "100%",
        display: "flex",
        alignItems: "center",
        gap: "8px",
        background: isOpen ? "#FAECE7" : "rgba(255,255,255,0.12)",
        color: isOpen ? "#712B13" : "#fff",
        border: "none",
        borderRadius: "10px",
        padding: "9px 12px",
        marginBottom: "6px",
        fontSize: "13px",
        fontWeight: 700,
        textAlign: "left",
        fontFamily: "inherit"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "16px"
      }
    }, "🎋"), /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        minWidth: 0,
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        fontSize: "clamp(11px, 3.6vw, 13px)"
      }
    }, text), /*#__PURE__*/React.createElement("span", {
      style: {
        background: isOpen ? "#D85A30" : "rgba(255,255,255,0.9)",
        color: isOpen ? "#fff" : "#1b3a5c",
        borderRadius: "8px",
        padding: "4px 9px",
        fontSize: "12px",
        whiteSpace: "nowrap"
      }
    }, action));
  })(), /*#__PURE__*/React.createElement("div", {
    style: cal.navRow
  }, /*#__PURE__*/React.createElement("button", {
    style: cal.navBtn,
    onClick: () => changeMonth(-1)
  }, "‹"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: "2px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: cal.monthTitle
  }, viewYear, "년 ", viewMonth + 1, "월"), inPeakWindow && /*#__PURE__*/React.createElement("button", {
    style: {
      border: "1px solid rgba(255,255,255,0.6)",
      background: "rgba(255,255,255,0.12)",
      color: "#ffffff",
      fontSize: "11px",
      fontWeight: 700,
      padding: "2px 8px",
      borderRadius: "6px"
    },
    onClick: () => loadMonth(viewYear, viewMonth, true)
  }, loading ? "불러오는 중..." : "🔄 달력 새로고침"), (viewYear !== now.getFullYear() || viewMonth !== now.getMonth()) && /*#__PURE__*/React.createElement("button", {
    style: {
      border: "1px solid rgba(255,255,255,0.4)",
      background: "transparent",
      color: "#cfe0ff",
      fontSize: "11px",
      fontWeight: 700,
      padding: "2px 8px",
      borderRadius: "6px"
    },
    onClick: () => {
      setViewYear(now.getFullYear());
      setViewMonth(now.getMonth());
    }
  }, "오늘로")), /*#__PURE__*/React.createElement("button", {
    style: cal.navBtn,
    onClick: () => changeMonth(1)
  }, "›")), /*#__PURE__*/React.createElement("div", {
    style: cal.weekRow
  }, WEEKDAYS.map((w, i) => /*#__PURE__*/React.createElement("div", {
    key: w,
    style: {
      color: i === 0 ? "#ff8a80" : i === 6 ? "#8ecdff" : "#c9d4de"
    }
  }, w))), /*#__PURE__*/React.createElement("div", {
    style: cal.railDivider
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      overflow: "hidden",
      width: "100%"
    },
    onTouchStart: handleTouchStart,
    onTouchMove: handleTouchMove,
    onTouchEnd: handleTouchEnd
  }, /*#__PURE__*/React.createElement("div", {
    ref: gridRef,
    style: {
      ...cal.grid,
      transform: `translateX(${slideX}px)`,
      transition: slideTransition ? "transform 220ms ease" : "none"
    }
  }, cells.map((d, i) => {
    if (d === null) return /*#__PURE__*/React.createElement("div", {
      key: i,
      style: cal.emptyCell
    });
    const key = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`;
    const dayType = getDayType(key, holidaySet);
    const branchRecords = (monthMap[key] || []).filter(v => v.branch === currentUser.branch);
    const activeRecords = branchRecords.filter(v => v.status !== "취소됨");
    const capacityCount = activeRecords.filter(v => isCapacityType(v.vacationType)).length;
    const prevKeyDate = new Date(viewYear, viewMonth, d - 1);
    const prevKey = `${prevKeyDate.getFullYear()}-${pad2(prevKeyDate.getMonth() + 1)}-${pad2(prevKeyDate.getDate())}`;
    const prevDayActive = (monthMap[prevKey] || []).filter(v => v.branch === currentUser.branch && v.status !== "취소됨");
    const capacity = gyeongsanCapacity(currentUser.branch, key, activeRecords, holidaySet, prevDayActive);
    const remain = capacity - capacityCount;
    const badge = /*#__PURE__*/React.createElement("div", {
      style: cal.dayBadge(gyeongsanColor(remain))
    }, activeRecords.length);
    const rawCodeForCell = codeForDate(key);
    const sLabelForCell = getSLabelOnly(currentUser.branch, key, rawCodeForCell, holidaySet);
    return /*#__PURE__*/React.createElement("div", {
      key: i,
      style: cal.dayCell(key === todayKey),
      onClick: () => openDate(d)
    }, /*#__PURE__*/React.createElement("div", {
      style: cal.dayNum(dayType)
    }, d), /*#__PURE__*/React.createElement("div", {
      style: cal.dayDivider
    }), /*#__PURE__*/React.createElement("div", {
      style: {
        ...cal.dayCode(dayType),
        fontSize: sLabelForCell ? "10px" : cal.dayCode(dayType).fontSize
      }
    }, sLabelForCell ? `${rawCodeForCell}(${sLabelForCell})` : rawCodeForCell), badge);
  }))), loading && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "10px"
    }
  }, "불러오는 중..."), selectedDate && (() => {
    const dayModalNode = /*#__PURE__*/React.createElement("div", {
      style: modal.overlay,
      onClick: isMidManager && isWideScreen ? undefined : closeModal
    }, /*#__PURE__*/React.createElement("div", {
      ref: dayModalSheetRef,
      style: {
        ...modal.sheet,
        ...(isMidManager && isWideScreen ? {
          position: "fixed",
          left: "50%",
          top: "3vh",
          transform: `translate(calc(-50% + ${dragPos.x}px), ${dragPos.y}px)`,
          margin: 0,
          maxWidth: "none",
          maxHeight: "none",
          width: `${dayModalWidth}px`,
          height: dayModalHeightStyle,
          padding: 0,
          overflow: "hidden"
        } : {})
      },
      onClick: e => e.stopPropagation()
    }, isMidManager && isWideScreen && /*#__PURE__*/React.createElement("button", {
      onClick: closeModal,
      style: {
        position: "absolute",
        top: "8px",
        right: "10px",
        border: "none",
        background: "transparent",
        color: "#999",
        fontSize: "20px",
        lineHeight: 1,
        cursor: "pointer",
        padding: "4px 6px",
        zIndex: 2
      },
      title: "닫기"
    }, "✕"), /*#__PURE__*/React.createElement("div", {
      style: isMidManager && isWideScreen ? {
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        padding: "20px",
        boxSizing: "border-box",
        overflow: "hidden"
      } : {
        display: "contents"
      }
    }, isMidManager && isWideScreen && /*#__PURE__*/React.createElement("div", {
      onMouseDown: handleDragStart,
      style: {
        cursor: "grab",
        padding: "6px 0",
        marginBottom: "8px",
        textAlign: "center",
        color: "#ccc",
        fontSize: "16px",
        userSelect: "none",
        flexShrink: 0
      },
      title: "드래그해서 창 옮기기"
    }, "⋯⋯⋯"), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: "8px",
        flex: "1 1 auto",
        minHeight: 0
      }
    }, isMidManager && isWideScreen && prevDateStr && renderCompactDayColumn(prevDateStr, adjacentRecords.prev, "전날"), /*#__PURE__*/React.createElement("div", {
      style: {
        flex: isMidManager && isWideScreen ? "4 4 0" : undefined,
        minWidth: 0,
        width: "100%",
        boxSizing: "border-box",
        ...(isMidManager && isWideScreen ? {
          height: "100%",
          overflowY: "auto",
          padding: "14px"
        } : {})
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        overflowX: "hidden"
      },
      onTouchStart: handleDayTouchStart,
      onTouchMove: handleDayTouchMove,
      onTouchEnd: handleDayTouchEnd
    }, /*#__PURE__*/React.createElement("div", {
      ref: dayGridRef,
      style: {
        transform: `translateX(${daySlideX}px)`,
        transition: daySlideTransition ? "transform 220ms ease" : "none"
      }
    }, showManagerForm ? /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.dateTitle,
        color: dateHeaderColor(selectedDate, holidaySet)
      }
    }, formatDateHeader(selectedDate), " 대신 기록"), /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.countText,
        marginBottom: "20px"
      }
    }, "중간관리자(", currentUser.name, ") 기록"), /*#__PURE__*/React.createElement("div", {
      style: modal.formRow
    }, /*#__PURE__*/React.createElement("label", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        fontSize: "13px",
        color: "#555",
        marginBottom: "8px",
        cursor: "pointer"
      }
    }, /*#__PURE__*/React.createElement("input", {
      type: "checkbox",
      checked: managerFormUnassigned,
      onChange: e => {
        setManagerFormUnassigned(e.target.checked);
        if (e.target.checked) {
          setManagerTargetId("");
          setManagerFormType("기타"); // 미지정 근무(시운전·임시열차 등)는 보통 기타 - 다른 종류로 바꿔도 돼요
        }
      }
    }), "대상자 미정으로 먼저 등록 (시운전 등 - 나중에 사람 배정)"), managerFormUnassigned && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        color: "#7a6fb0",
        marginTop: "-4px"
      }
    }, "휴가명은 기본 \"기타\"예요 · 아래 근무에서 🚆 임시·특수로 임시열차·시운전·직접 입력을 고르거나, 미지정으로 두고 나중에 정해요 (기타 사유를 비우면 근무 이름이 사유가 돼요)")), !managerFormUnassigned && /*#__PURE__*/React.createElement("div", {
      style: modal.formRow
    }, /*#__PURE__*/React.createElement("label", {
      style: modal.label
    }, "대상자"), /*#__PURE__*/React.createElement("select", {
      style: modal.input,
      value: managerTargetId,
      onChange: e => {
        const empId = e.target.value;
        setManagerTargetId(empId);
        if (empId === "__manual__") {
          // ✏️ 직접 입력 - 보통 공란이라 이름·휴가명을 "공란"으로 채워둬요 (바꿔도 돼요). DIA는 직접 골라요
          setManagerManualName(prev => prev || "공란");
          setManagerFormType("공란");
          setManagerFormDia("");
          return;
        }
        // 대상자를 고르면 그 사람 본인의 오늘 교번을 자동으로 채워줘요 - 운용이 매번
        // 목록에서 그 사람 교번을 따로 찾아 고를 필요 없게. 물론 그 뒤에 자유롭게 바꿀 수 있어요.
        setManagerFormDia(empId ? codeForEmployeeOnDate(empId, selectedDate) : "");
      }
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "이름 선택"), /*#__PURE__*/React.createElement("option", {
      value: "__manual__"
    }, "✏️ 직접 입력 (공란 등)"), [...managerTargetList_].sort((a, b) => a.name.localeCompare(b.name, "ko")).map(emp => /*#__PURE__*/React.createElement("option", {
      key: emp.id,
      value: emp.id
    }, emp.name, emp.futureFrom ? ` (${mdLabel_(emp.futureFrom)} 전입)` : ""))), managerTargetId === "__manual__" && /*#__PURE__*/React.createElement("input", {
      type: "text",
      style: {
        ...modal.input,
        marginTop: "8px"
      },
      value: managerManualName,
      maxLength: 20,
      placeholder: "이름 직접 입력 (예: 공란)",
      onChange: e => setManagerManualName(e.target.value)
    }), managerTargetId === "__manual__" && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        color: "#7a6fb0",
        marginTop: "4px"
      }
    }, "명단에 없는 이름으로 기록해요 · 아래에서 DIA를 골라주세요 (야간이어도 비번은 자동으로 안 넣어요)"), managerTargetId === "__manual__" && /*#__PURE__*/React.createElement("label", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        fontSize: "13px",
        color: "#3C3489",
        fontWeight: 700,
        marginTop: "8px",
        cursor: "pointer"
      }
    }, /*#__PURE__*/React.createElement("input", {
      type: "checkbox",
      checked: managerTrainee,
      onChange: e => {
        setManagerTrainee(e.target.checked);
        // 견습은 보통 연차 등 실제 휴가 종류로 내요 - "공란"으로 채워져 있으면 첫 휴가 종류로 바꿔둬요
        if (e.target.checked && managerFormType === "공란") setManagerFormType(CAPACITY_TYPES[0]);
        if (e.target.checked && managerManualName === "공란") setManagerManualName("");
      }
    }), "🎓 견습기관사 (보장인원·충당 제외)"), managerTargetId === "__manual__" && managerTrainee && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        color: "#534AB7",
        marginTop: "2px"
      }
    }, "휴가명은 실제 종류(연차 등), DIA는 사수 교번으로 골라주세요 · \"견습: 연차\"로 저장돼요")), /*#__PURE__*/React.createElement("div", {
      style: modal.formRow
    }, /*#__PURE__*/React.createElement("label", {
      style: modal.label
    }, "휴가명"), /*#__PURE__*/React.createElement("select", {
      style: modal.input,
      value: managerFormType,
      onChange: e => setManagerFormType(e.target.value)
    }, /*#__PURE__*/React.createElement("optgroup", {
      label: "⚪ 보장인원 미포함"
    }, NON_CAPACITY_TYPES.map(t => /*#__PURE__*/React.createElement("option", {
      key: t,
      value: t
    }, t))), /*#__PURE__*/React.createElement("optgroup", {
      label: "🟢 보장인원 포함"
    }, CAPACITY_TYPES.map(t => /*#__PURE__*/React.createElement("option", {
      key: t,
      value: t
    }, t))))), managerFormType === "기타" && /*#__PURE__*/React.createElement("div", {
      style: modal.formRow
    }, /*#__PURE__*/React.createElement("label", {
      style: modal.label
    }, "기타 사유"), /*#__PURE__*/React.createElement("input", {
      style: modal.input,
      value: managerFormOtherReason,
      onChange: e => setManagerFormOtherReason(e.target.value),
      placeholder: managerFormUnassigned ? "비워두면 근무 이름(임시1·시운전 등)이 사유가 돼요" : "예: 예비군훈련, 법원 출석 등"
    })), /*#__PURE__*/React.createElement("div", {
      style: modal.formRow
    }, /*#__PURE__*/React.createElement("label", {
      style: modal.label
    }, managerFormUnassigned ? "근무" : "DIA"), /*#__PURE__*/React.createElement(SpecialCodeSelect, {
      // 🚆 충당 현황처럼 임시1~4·직접 입력(예: 시운전)도 고를 수 있어요
      style: modal.input,
      value: managerFormDia,
      options: [{
        value: "",
        label: managerFormUnassigned ? "미지정 (이름 나중에 정하기)" : "교번을 선택해주세요"
      }, ...(managerFormDia && !managerBranchCodes.includes(managerFormDia) && !isSpecialFillCode_(currentUser.branch, managerFormDia) ? [{
        value: managerFormDia,
        label: managerFormDia + " (본인 교번)"
      }] : []), ...managerBranchCodes.map(c => ({
        value: c,
        label: withSLabel(currentUser.branch, selectedDate, c, holidaySet)
      }))],
      onChange: v => setManagerFormDia(v)
    })), /*#__PURE__*/React.createElement("div", {
      style: modal.formRow
    }, /*#__PURE__*/React.createElement("label", {
      style: modal.label
    }, "비고 (선택)"), /*#__PURE__*/React.createElement("input", {
      style: modal.input,
      value: managerFormNote,
      onChange: e => setManagerFormNote(e.target.value),
      placeholder: "예: 제8차 재직자 보수교육(7.20~7.22)"
    })), /*#__PURE__*/React.createElement("button", {
      style: modal.addBtn,
      onClick: handleSubmitManagerRecord,
      disabled: managerSaving
    }, managerSaving ? "저장 중..." : "저장"), /*#__PURE__*/React.createElement("button", {
      style: modal.closeBtn,
      onClick: () => setShowManagerForm(false)
    }, "취소")) : showRegisterForm ? /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.dateTitle,
        color: dateHeaderColor(selectedDate, holidaySet)
      }
    }, formatDateHeader(selectedDate), " 휴가 신청"), /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.countText,
        marginBottom: "20px"
      }
    }, currentUser.name, "님 이름으로 등록돼요 · 내 교번: ", /*#__PURE__*/React.createElement("strong", null, withSLabel(currentUser.branch, selectedDate, codeForDate(selectedDate), holidaySet) || "-")), /*#__PURE__*/React.createElement("div", {
      style: modal.formRow
    }, /*#__PURE__*/React.createElement("label", {
      style: modal.label
    }, "휴가명"), /*#__PURE__*/React.createElement("select", {
      style: modal.input,
      value: formType,
      onChange: e => setFormType(e.target.value)
    }, /*#__PURE__*/React.createElement("optgroup", {
      label: "🟢 보장인원 포함"
    }, CAPACITY_TYPES.map(t => /*#__PURE__*/React.createElement("option", {
      key: t,
      value: t
    }, t))), /*#__PURE__*/React.createElement("optgroup", {
      label: "⚪ 보장인원 미포함"
    }, /*#__PURE__*/React.createElement("option", {
      value: "청휴"
    }, "청휴"))), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        marginTop: "6px",
        color: "#888"
      }
    }, "병가·교육 등은 중간관리자가 대신 기록해요")), /*#__PURE__*/React.createElement("div", {
      style: modal.formRow
    }, /*#__PURE__*/React.createElement("label", {
      style: modal.label
    }, "DIA"), /*#__PURE__*/React.createElement("select", {
      style: modal.input,
      value: formDia,
      onChange: e => setFormDia(e.target.value)
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "교번을 선택해주세요"), managerBranchCodes.map(c => /*#__PURE__*/React.createElement("option", {
      key: c,
      value: c
    }, withSLabel(currentUser.branch, selectedDate, c, holidaySet)))), currentUser.branch === "경산" && isThreeRoundTripCode(selectedDate, formDia, holidaySet) && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        marginTop: "6px",
        color: "#e08a20",
        fontWeight: 600
      }
    }, "⚠️ 이 교번은 3왕복이에요 - 가급적 휴가를 피해달라는 약속이 있어요 (부득이하면 그대로 신청하셔도 돼요)"), offDutyNightDia && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        marginTop: "6px",
        color: "#1b3a5c",
        fontWeight: 600
      }
    }, "🌙 비번이라 전날(", prevDateStr, ") 야간 ", offDutyNightDia, "도 같이 신청돼요 (두 날짜 자리 모두 확인해요)"), nightNextDayBlock && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        marginTop: "6px",
        color: "#e02020",
        fontWeight: 700
      }
    }, "🌙 야간 근무라 다음날(", nextDateStr, ")이 비번으로 이어지는데, 다음날 자리가 이미 다 차서 신청할 수 없어요."), nightBeforeLottery && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        marginTop: "6px",
        color: "#e02020",
        fontWeight: 700
      }
    }, "🎋 다음날(", nextDateStr, ")이 명절 추첨 날짜라, 전날 야간은 신청할 수 없어요. (야간 다음날 비번으로 명절 첫날을 미리 차지하게 돼요)")), /*#__PURE__*/React.createElement("button", {
      style: modal.addBtn,
      onClick: handleSubmitRegister,
      disabled: saving || nightNextDayBlock || nightBeforeLottery
    }, saving ? "저장 중..." : "저장"), /*#__PURE__*/React.createElement("button", {
      style: modal.closeBtn,
      onClick: () => setShowRegisterForm(false)
    }, "취소")) : /*#__PURE__*/React.createElement(React.Fragment, null, isMidManager && isWideScreen && /*#__PURE__*/React.createElement("div", {
      style: {
        height: "64px",
        boxSizing: "border-box"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        fontWeight: 700,
        color: "#888",
        marginBottom: "2px"
      }
    }, "오늘"), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        marginBottom: "2px"
      }
    }, /*#__PURE__*/React.createElement("button", {
      style: {
        ...adminStyles.adminBtn,
        padding: "5px 9px",
        fontSize: "13px"
      },
      onClick: () => changeDay(-1)
    }, "‹"), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "15px",
        fontWeight: 700,
        lineHeight: "22px",
        color: dateHeaderColor(selectedDate, holidaySet)
      }
    }, formatDateHeader(selectedDate)), /*#__PURE__*/React.createElement("button", {
      style: {
        ...adminStyles.adminBtn,
        padding: "5px 9px",
        fontSize: "13px"
      },
      onClick: () => changeDay(1)
    }, "›")), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        color: "#1a1a1a",
        fontWeight: 600,
        display: "flex",
        alignItems: "center",
        gap: "8px"
      }
    }, "휴가자 ", activeCount, "명", gyeongsanInfo && ` · 보장대상 ${gyeongsanInfo.capacityCount}/${gyeongsanInfo.capacity}명 (여유 ${gyeongsanInfo.remain}명)`)), !(isMidManager && isWideScreen) && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        marginBottom: "4px"
      }
    }, /*#__PURE__*/React.createElement("button", {
      style: {
        ...adminStyles.adminBtn,
        padding: "6px 10px",
        fontSize: "14px"
      },
      onClick: () => changeDay(-1)
    }, "‹"), /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.dateTitle,
        marginBottom: 0,
        color: dateHeaderColor(selectedDate, holidaySet)
      }
    }, formatDateHeader(selectedDate)), /*#__PURE__*/React.createElement("button", {
      style: {
        ...adminStyles.adminBtn,
        padding: "6px 10px",
        fontSize: "14px"
      },
      onClick: () => changeDay(1)
    }, "›")), /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.countText,
        marginBottom: "4px",
        display: "flex",
        alignItems: "center",
        gap: "8px",
        flexWrap: "wrap"
      }
    }, "휴가자 ", activeCount, "명", gyeongsanInfo && ` · 보장대상 ${gyeongsanInfo.capacityCount}/${gyeongsanInfo.capacity}명 (여유 ${gyeongsanInfo.remain}명)`), !isMidManager && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "13px",
        color: "#1b3a5c",
        fontWeight: 700,
        marginTop: "2px",
        marginBottom: "6px"
      }
    }, "내 교번: ", withSLabel(currentUser.branch, selectedDate, codeForDate(selectedDate), holidaySet) || "-")), dayRecords.length === 0 && /*#__PURE__*/React.createElement("div", {
      style: {
        textAlign: "center",
        color: "#aaa",
        padding: "20px 0"
      }
    }, "등록된 휴가가 없어요"), dayRecords.length > 0 && /*#__PURE__*/React.createElement("div", {
      ref: dayTableScrollRef,
      onTouchStart: stopIfDayTableScrolls_,
      onTouchMove: stopIfDayTableScrolls_,
      onTouchEnd: stopIfDayTableScrolls_,
      style: {
        overflowX: "auto",
        marginBottom: "12px",
        WebkitOverflowScrolling: "touch"
      }
    }, /*#__PURE__*/React.createElement("table", {
      style: {
        width: "max-content",
        minWidth: "100%",
        borderCollapse: "collapse",
        fontSize: "13px"
      }
    }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
      style: {
        borderBottom: "2px solid #333"
      }
    }, /*#__PURE__*/React.createElement("th", {
      style: tbl.th
    }, "#"), /*#__PURE__*/React.createElement("th", {
      style: {
        ...tbl.th,
        textAlign: "left"
      }
    }, "이름"), /*#__PURE__*/React.createElement("th", {
      style: {
        ...tbl.th,
        textAlign: "left"
      }
    }, "휴가명"), /*#__PURE__*/React.createElement("th", {
      style: tbl.th
    }, "DIA"), /*#__PURE__*/React.createElement("th", {
      style: {
        ...tbl.th,
        textAlign: "left"
      }
    }, "확인"), /*#__PURE__*/React.createElement("th", {
      style: tbl.th
    }))), /*#__PURE__*/React.createElement("tbody", null, sortedDayRecords.map((v, idx) => {
      const cancelled = v.status === "취소됨";
      const cap = isCapacityType(v.vacationType);
      const prevCap = idx > 0 ? isCapacityType(sortedDayRecords[idx - 1].vacationType) : null;
      const showGroupHeader = idx === 0 || cap !== prevCap;
      const canEditPriority = currentUser.branch === "경산" && !cancelled && v.employeeId === currentUser.id && isCapacityType(v.vacationType) && v.createdAt && isEvenMonthPriorityWindow() && isCreatedInPriorityWindow_(v.createdAt);
      return /*#__PURE__*/React.createElement(React.Fragment, {
        key: v.id
      }, showGroupHeader && /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
        colSpan: 6,
        style: {
          padding: "10px 4px 6px",
          fontSize: "15px",
          fontWeight: 800,
          color: cap ? "#1b3a5c" : "#666",
          background: cap ? "#eaf1ff" : "#f2f2f2",
          borderBottom: "1px solid #ddd"
        }
      }, cap ? "🟢 보장인원 포함" : "⚪ 보장인원 미포함")), /*#__PURE__*/React.createElement("tr", {
        style: {
          borderBottom: "1px solid #eee",
          opacity: cancelled ? 0.45 : 1,
          textDecoration: cancelled ? "line-through" : "none"
        }
      }, /*#__PURE__*/React.createElement("td", {
        style: tbl.td
      }, editingPriorityId === v.id ? /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          gap: "2px",
          alignItems: "center"
        }
      }, /*#__PURE__*/React.createElement("input", {
        type: "number",
        value: priorityInput,
        onChange: e => setPriorityInput(e.target.value),
        style: {
          width: "36px",
          fontSize: "12px",
          padding: "2px"
        }
      }), /*#__PURE__*/React.createElement("button", {
        style: {
          ...modal.smallCancelBtn,
          margin: 0,
          color: "#1b3a5c"
        },
        onClick: () => handleSavePriorityEdit(v)
      }, "✓")) : canEditPriority ? /*#__PURE__*/React.createElement("span", {
        style: {
          textDecoration: "underline",
          cursor: "pointer",
          color: "#1b3a5c"
        },
        onClick: () => handleStartPriorityEdit(v)
      }, isCapacityType(v.vacationType) && v.priority != null && v.priority !== "" ? v.priority : idx + 1, "✏️") : isCapacityType(v.vacationType) && v.priority != null && v.priority !== "" ? v.priority : idx + 1), /*#__PURE__*/React.createElement("td", {
        style: {
          ...tbl.td,
          textAlign: "left"
        }
      }, /*#__PURE__*/React.createElement("div", {
        style: {
          fontWeight: 700,
          fontSize: "13px",
          color: v.unassigned ? "#e08a20" : undefined
        }
      }, v.unassigned ? "🔔" : TYPE_ICON[v.vacationType] || "📌", " ", v.unassigned && v.dia && v.dia !== "미지정" ? v.dia : v.name), v.unassigned && isMidManager && (assigningRecordId === v.id ? /*#__PURE__*/React.createElement("div", {
        style: {
          marginTop: "4px",
          padding: "8px",
          background: "#fff7e6",
          border: "1px solid #f5cf7a",
          borderRadius: "8px",
          display: "flex",
          flexDirection: "column",
          gap: "4px",
          maxWidth: "150px"
        }
      }, /*#__PURE__*/React.createElement("select", {
        value: assignPersonId,
        onChange: e => handleAssignPersonSelect(v, e.target.value),
        style: {
          fontSize: "11px",
          padding: "3px"
        },
        autoFocus: true
      }, /*#__PURE__*/React.createElement("option", {
        value: ""
      }, "사람 선택"), [...branchAllEmployees].sort((a, b) => a.name.localeCompare(b.name, "ko")).map(emp => /*#__PURE__*/React.createElement("option", {
        key: emp.id,
        value: emp.id
      }, emp.name))), /*#__PURE__*/React.createElement(SpecialCodeSelect, {
        // 🚆 임시1~4·직접 입력(예: 시운전)도 고를 수 있어요 (칸이 좁아서 가운데 작은 창으로 떠요)
        popup: true,
        value: assignDia,
        options: [{
          value: "",
          label: "DIA 선택"
        }, ...managerBranchCodes.map(c => ({
          value: c,
          label: c
        }))],
        onChange: v => setAssignDia(v),
        style: {
          fontSize: "11px",
          padding: "3px"
        }
      }), /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          gap: "4px"
        }
      }, /*#__PURE__*/React.createElement("button", {
        style: {
          ...modal.smallCancelBtn,
          margin: 0,
          flex: 1,
          color: "#1caa5c"
        },
        onClick: () => handleConfirmAssign(v)
      }, "확정"), /*#__PURE__*/React.createElement("button", {
        style: {
          ...modal.smallCancelBtn,
          margin: 0,
          flex: 1
        },
        onClick: () => setAssigningRecordId(null)
      }, "취소"))) : /*#__PURE__*/React.createElement("span", {
        style: {
          fontSize: "11px",
          color: "#e08a20",
          textDecoration: "underline",
          cursor: "pointer"
        },
        onClick: () => startAssigning(v)
      }, "배정하기")), v.unassigned && isMidManager && !cancelled && assigningRecordId !== v.id && /*#__PURE__*/React.createElement("div", {
        style: {
          marginTop: "4px"
        }
      }, /*#__PURE__*/React.createElement(SpecialCodeSelect, {
        // ✏️ 근무 정하기 - 미지정 → 시운전·임시열차·직접 입력 (나중에 이름이 정해지면 여기서 바꿔요)
        popup: true,
        value: v.dia && v.dia !== "미지정" ? v.dia : "",
        options: [{
          value: "",
          label: "✏️ 근무: 미지정"
        }],
        onChange: code => {
          // 휴가명이 "기타"(사유 없음)거나 사유가 예전 근무 이름이면, 사유도 새 근무 이름으로 같이 바꿔요
          const oldDia = v.dia && v.dia !== "미지정" ? v.dia : "";
          const t = String(v.vacationType || "");
          const syncType = t === "기타" || oldDia && t === `기타: ${oldDia}`;
          VacFacade.update(v.branch, v.date, v.id, {
            dia: code || "미지정",
            ...(syncType ? {
              vacationType: code ? `기타: ${code}` : "기타"
            } : {})
          }).then(() => refreshDays([v.date])).catch(err => alert("근무 저장 실패: " + (err && err.message ? err.message : err)));
        },
        style: {
          fontSize: "11px",
          padding: "2px 4px",
          maxWidth: "140px"
        }
      })), v.createdAt && /*#__PURE__*/React.createElement("div", {
        style: {
          fontSize: "12px",
          color: "#333"
        }
      }, formatEntryTime(v.createdAt, v.createdAtDateOnly))), /*#__PURE__*/React.createElement("td", {
        style: {
          ...tbl.td,
          textAlign: "left"
        }
      }, v.vacationType && v.vacationType.startsWith("기타:") ? "기타" : v.vacationType), /*#__PURE__*/React.createElement("td", {
        style: {
          ...tbl.td,
          fontWeight: 700,
          color: v.unassigned ? "#e08a20" : "#1b3a5c"
        }
      }, withSLabel(v.branch, v.date, v.dia, holidaySet)), /*#__PURE__*/React.createElement("td", {
        style: {
          ...tbl.td,
          textAlign: "left"
        }
      }, cancelled ? "-" : v.confirmedBy ? isMidManager && editingConfirmId === v.id ? /*#__PURE__*/React.createElement("select", {
        value: v.confirmedBy,
        onChange: e => {
          if (e.target.value === "__UNCONFIRM__") {
            handleUnconfirm(v);
          } else if (e.target.value) {
            handleConfirmStamp(v, e.target.value);
          }
          setEditingConfirmId(null);
        },
        onBlur: () => setEditingConfirmId(null),
        style: {
          fontSize: "11px",
          padding: "2px",
          maxWidth: "80px"
        },
        autoFocus: true
      }, branchManagerNames.map(name => /*#__PURE__*/React.createElement("option", {
        key: name,
        value: name
      }, name)), /*#__PURE__*/React.createElement("option", {
        value: "__UNCONFIRM__"
      }, "↩️ 확인 취소")) : /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#1caa5c",
          cursor: isMidManager ? "pointer" : "default"
        },
        onClick: () => isMidManager && setEditingConfirmId(v.id)
      }, "✅", v.confirmedBy, isMidManager && " ✏️") : isMidManager ? /*#__PURE__*/React.createElement("select", {
        value: "",
        onChange: e => {
          if (e.target.value) handleConfirmStamp(v, e.target.value);
        },
        style: {
          fontSize: "11px",
          padding: "2px",
          maxWidth: "80px"
        }
      }, /*#__PURE__*/React.createElement("option", {
        value: ""
      }, "확인"), branchManagerNames.map(name => /*#__PURE__*/React.createElement("option", {
        key: name,
        value: name
      }, name))) : /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#ccc"
        }
      }, "대기중")), /*#__PURE__*/React.createElement("td", {
        style: tbl.td
      }, !cancelled && v.employeeId === currentUser.id && !v.confirmedBy && !v.recordedBy && (() => {
        const cancelOk = checkSelfCancelAllowed(currentUser.branch, v).ok;
        return /*#__PURE__*/React.createElement("button", {
          style: {
            ...modal.smallCancelBtn,
            margin: 0,
            ...(cancelOk ? {} : CANCEL_BLOCKED_STYLE_)
          },
          onClick: () => handleSelfCancelClick(v)
        }, cancelOk ? "취소" : "취소불가");
      })(), !cancelled && isMidManager && v.employeeId !== currentUser.id && isCapacityType(v.vacationType) && /*#__PURE__*/React.createElement("button", {
        style: {
          ...modal.smallCancelBtn,
          margin: 0
        },
        onClick: () => handleCancel(v)
      }, "취소"), !cancelled && isMidManager && v.employeeId !== currentUser.id && !isCapacityType(v.vacationType) && /*#__PURE__*/React.createElement("button", {
        style: {
          ...modal.smallCancelBtn,
          color: "#e02020",
          margin: 0
        },
        onClick: () => handleAdminDelete(v)
      }, "삭제"), isAdmin && /*#__PURE__*/React.createElement("button", {
        style: {
          ...modal.smallCancelBtn,
          color: "#999",
          margin: 0
        },
        onClick: () => handleAdminDelete(v)
      }, "🗑"))), (v.note || v.vacationType && v.vacationType.startsWith("기타:") || editingNoteId === v.id || !cap && isMidManager && !cancelled) && /*#__PURE__*/React.createElement("tr", {
        style: {
          borderBottom: "1px solid #eee"
        }
      }, /*#__PURE__*/React.createElement("td", null), /*#__PURE__*/React.createElement("td", {
        colSpan: 5,
        style: {
          padding: "0 3px 6px",
          fontSize: "11px"
        }
      }, v.vacationType && v.vacationType.startsWith("기타:") && /*#__PURE__*/React.createElement("div", {
        style: {
          color: "#e08a20",
          marginBottom: "2px"
        }
      }, v.vacationType), editingNoteId === v.id ? /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          gap: "4px",
          alignItems: "center"
        }
      }, /*#__PURE__*/React.createElement("input", {
        value: noteInput,
        onChange: e => setNoteInput(e.target.value),
        placeholder: "비고 메모",
        style: {
          flex: 1,
          fontSize: "12px",
          padding: "3px 6px"
        }
      }), /*#__PURE__*/React.createElement("button", {
        style: {
          ...modal.smallCancelBtn,
          margin: 0,
          color: "#1b3a5c"
        },
        onClick: () => handleSaveNoteEdit(v)
      }, "✓")) : /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          alignItems: "center",
          gap: "6px"
        }
      }, v.note && /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#999"
        }
      }, "📝 ", v.note), !cap && isMidManager && !cancelled && /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#1b3a5c",
          textDecoration: "underline",
          cursor: "pointer"
        },
        onClick: () => handleStartNoteEdit(v)
      }, v.note ? "메모수정" : "+메모")))));
    })))), !isMidManager && !ghosting && (moveBlockMsg_(selectedDate) ? /*#__PURE__*/React.createElement("div", {
      style: {
        textAlign: "center",
        color: "#185FA5",
        fontSize: "13px",
        padding: "10px 0",
        lineHeight: 1.5
      }
    }, "🚚 ", moveBlockMsg_(selectedDate)) : dayRecords.some(v => v.employeeId === currentUser.id && v.status !== "취소됨") ? /*#__PURE__*/React.createElement("div", {
      style: {
        textAlign: "center",
        color: "#999",
        fontSize: "13px",
        padding: "10px 0"
      }
    }, "이미 이 날짜에 신청하셨어요") : gyeongsanInfo && gyeongsanInfo.remain <= 0 ? /*#__PURE__*/React.createElement("div", {
      style: {
        textAlign: "center",
        color: "#e02020",
        fontSize: "13px",
        padding: "10px 0"
      }
    }, "이 날짜는 보장인원이 다 찼어요 (여유 0명)", /*#__PURE__*/React.createElement("div", null, renderWatchButton_())) : /*#__PURE__*/React.createElement("button", {
      style: modal.addBtn,
      onClick: () => setShowRegisterForm(true)
    }, "+ 휴가 신청")), isMidManager && /*#__PURE__*/React.createElement("button", {
      style: {
        ...modal.addBtn,
        background: "#F2FBF7",
        color: "#085041",
        border: "2px solid #1D9E75"
      },
      onClick: () => {
        setYieldFrom(null);
        setYieldToId("");
        setYieldPickDate(selectedDate);
      }
    }, "🤝 휴가 양보"), isMidManager && /*#__PURE__*/React.createElement("button", {
      style: {
        ...modal.addBtn,
        background: "#1a73e8"
      },
      onClick: openManagerForm
    }, "+ 대신 기록 (병가·청휴·교육 등)"), !isMidManager && !ghosting && currentUser.branch === "경산" && String(codeForDate(selectedDate) || "").startsWith("휴") && (myHyuchungdangRequest ? /*#__PURE__*/React.createElement("div", {
      style: {
        textAlign: "center",
        fontSize: "13px",
        padding: "10px 0",
        color: "#e08a20",
        fontWeight: 600
      }
    }, "🔁 휴충당 신청 완료", " ", /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#e02020",
        textDecoration: "underline",
        cursor: "pointer",
        fontWeight: 400
      },
      onClick: () => handleCancelHyuchungdang(myHyuchungdangRequest.id)
    }, "신청취소")) : checkHyuchungdangApplyAllowed(selectedDate).ok ? /*#__PURE__*/React.createElement("button", {
      style: {
        ...modal.addBtn,
        background: "#e08a20",
        marginTop: "6px"
      },
      onClick: handleApplyHyuchungdang
    }, "🔁 휴충당 신청") : /*#__PURE__*/React.createElement("button", {
      style: {
        ...modal.addBtn,
        background: "#bbb",
        marginTop: "6px"
      },
      onClick: handleApplyHyuchungdang
    }, "🔁 휴충당 신청불가 (7일 이내)")), /*#__PURE__*/React.createElement("button", {
      style: modal.closeBtn,
      onClick: closeModal
    }, "닫기"))))), isMidManager && isWideScreen && nextDateStr && renderCompactDayColumn(nextDateStr, adjacentRecords.next, "다음날"))), isMidManager && isWideScreen && /*#__PURE__*/React.createElement("div", {
      onMouseDown: handleResizeStart,
      style: {
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: "10px",
        cursor: "ns-resize"
      },
      title: "아래로 드래그해서 높이 조절"
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        width: "36px",
        height: "4px",
        borderRadius: "2px",
        background: "#ccc",
        margin: "3px auto 0"
      }
    }))));
    return isMidManager && isWideScreen ? ReactDOM.createPortal(dayModalNode, document.body) : dayModalNode;
  })(), showAdminMenu && /*#__PURE__*/React.createElement("div", {
    style: modal.overlay,
    onClick: closeModal
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.sheet,
      maxWidth: "340px"
    },
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.dateTitle
  }, "⚙️ 관리자 메뉴"), canActAsManager && /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      background: "#E6F1FB",
      color: "#0C447C",
      border: "1px solid #85B7EB",
      marginBottom: "12px"
    },
    onClick: () => {
      setShowAdminMenu(false);
      setActingAsManager(v => !v);
    }
  }, actingAsManager ? "🔄 기관사 화면으로 전환" : "🔄 운용 화면으로 전환"), isSuperAdmin && currentUser.branch === "경산" && window.FillAPI && !fillConfig.published && /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      background: fillConfig.published ? "#E1F5EE" : "#f8f9fb",
      color: fillConfig.published ? "#085041" : "#666",
      border: `1px solid ${fillConfig.published ? "#5DCAA5" : "#ddd"}`,
      marginBottom: "12px"
    },
    onClick: toggleFillPublished
  }, "📋 충당 현황 전체 공개: ", fillConfig.published ? "켜짐 (모든 기관사 교번앱 반영·알림)" : "꺼짐 (운용·관리자만 시험 중)"), currentUser.branch === "경산" && /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#f8f9fb",
      borderRadius: "10px",
      padding: "8px 12px",
      marginBottom: "14px",
      fontSize: "12px",
      color: "#666"
    }
  }, "📤 마지막 백업: ", /*#__PURE__*/React.createElement("strong", {
    style: {
      color: "#1b3a5c"
    }
  }, lastBackupText)), /*#__PURE__*/React.createElement("button", {
    style: styles.button,
    onClick: () => {
      setShowAdminMenu(false);
      openPanel(setShowAdmin);
    }
  }, "승인 관리", adminAlertCount > 0 && /*#__PURE__*/React.createElement("span", {
    style: {
      ...ALERT_BADGE_,
      position: "static",
      marginLeft: "6px",
      display: "inline-block"
    }
  }, adminAlert.reset ? `PIN ${adminAlert.reset}` : "", adminAlert.reset && adminAlert.pending ? " · " : "", adminAlert.pending ? `대기 ${adminAlert.pending}` : "")), /*#__PURE__*/React.createElement("button", {
    style: styles.button,
    onClick: () => {
      setShowAdminMenu(false);
      openPanel(setShowManagerAdmin);
    }
  }, "운용 인원"), /*#__PURE__*/React.createElement("button", {
    style: styles.button,
    onClick: () => {
      setShowAdminMenu(false);
      openPanel(setShowRosterChange);
    }
  }, "🔀 교번 변경 예약"), currentUser.branch === "경산" && /*#__PURE__*/React.createElement("button", {
    style: styles.button,
    onClick: () => {
      setShowAdminMenu(false);
      openPanel(setShowLotteryAdmin);
    }
  }, "🎋 명절 추첨 관리"), TEST_MODE && /*#__PURE__*/React.createElement("button", {
    style: styles.button,
    onClick: () => {
      setShowAdminMenu(false);
      openPanel(setShowImportTest);
    }
  }, "가져오기 테스트"), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: closeModal
  }, "닫기"))), showAdmin && /*#__PURE__*/React.createElement(ErrorBoundary, {
    onClose: closeModal
  }, /*#__PURE__*/React.createElement(AdminPanel, {
    branch: currentUser.branch,
    isSuperAdmin: isSuperAdmin,
    onClose: () => {
      closeModal();
      loadAdminAlert_(false);
    },
    employees: employees,
    managers: managers
  })), showManagerAdmin && /*#__PURE__*/React.createElement(ErrorBoundary, {
    onClose: closeModal
  }, /*#__PURE__*/React.createElement(ManagerAdminPanel, {
    branch: currentUser.branch,
    isSuperAdmin: isSuperAdmin,
    onClose: closeModal
  })), showRosterChange && /*#__PURE__*/React.createElement(ErrorBoundary, {
    onClose: closeModal
  }, /*#__PURE__*/React.createElement(RosterChangePanel, {
    branch: currentUser.branch,
    isSuperAdmin: isSuperAdmin,
    onClose: closeModal,
    employees: employees,
    currentUser: currentUser
  })), showDataReset && /*#__PURE__*/React.createElement(ErrorBoundary, {
    onClose: closeModal
  }, /*#__PURE__*/React.createElement(DataResetPanel, {
    onClose: closeModal,
    branch: currentUser.branch
  })), showImportTest && /*#__PURE__*/React.createElement(ErrorBoundary, {
    onClose: closeModal
  }, /*#__PURE__*/React.createElement(ImportTestPanel, {
    onClose: closeModal,
    employees: employees,
    managers: managers
  })), showGuide && /*#__PURE__*/React.createElement(ErrorBoundary, {
    onClose: closeModal
  }, /*#__PURE__*/React.createElement(GuidePanel, {
    onClose: closeModal
  })), showMyVacations && /*#__PURE__*/React.createElement(ErrorBoundary, {
    onClose: closeModal
  }, /*#__PURE__*/React.createElement(MyVacationsPanel, {
    currentUser: currentUser,
    getMonthCache: ym => monthCacheRef.current[ym],
    onChangePin: ghosting ? null : onChangePin,
    onClose: closeModal,
    employees: employees,
    holidaySet: holidaySet,
    onGoDate: d => {
      setShowMyVacations(false);
      goToWatchDate_(d);
    },
    onWatchChange: () => setMyWatchDates(getMyWatches_(realCurrentUser))
  })), showLotteryAdmin && /*#__PURE__*/React.createElement(ErrorBoundary, {
    onClose: closeModal
  }, /*#__PURE__*/React.createElement(LotteryAdminPanel, {
    branch: currentUser.branch,
    isSuperAdmin: isSuperAdmin,
    onClose: closeModal,
    employees: employees,
    managers: managers,
    holidaySet: holidaySet
  })), showLotteryApply && /*#__PURE__*/React.createElement(ErrorBoundary, {
    onClose: closeModal
  }, /*#__PURE__*/React.createElement(LotteryApplyPanel, {
    currentUser: currentUser,
    onClose: closeModal,
    employees: employees,
    holidaySet: holidaySet
  })), showHyuchungdangAdmin && /*#__PURE__*/React.createElement(ErrorBoundary, {
    onClose: closeModal
  }, /*#__PURE__*/React.createElement(HyuchungdangAdminPanel, {
    branch: currentUser.branch,
    onClose: closeModal,
    employees: employees,
    managers: managers,
    holidaySet: holidaySet,
    monthMap: monthMap,
    monthMapYm: monthMapYm_.current
  })), showFillStatus && /*#__PURE__*/React.createElement(ErrorBoundary, {
    onClose: closeModal
  }, /*#__PURE__*/React.createElement(FillStatusPanel, {
    branch: currentUser.branch,
    getMonthCache: ym => monthCacheRef.current[ym],
    onClose: closeModal,
    employees: employees,
    managers: managers,
    holidaySet: holidaySet,
    currentUser: currentUser
  })), (yieldFrom || yieldPickDate) && ReactDOM.createPortal(/*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.overlay,
      alignItems: "safe center",
      justifyContent: "center",
      zIndex: 470
    },
    onClick: () => !yieldBusy && closeYield_()
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#fff",
      borderRadius: "16px",
      padding: "18px",
      width: "92%",
      maxWidth: "420px",
      margin: "auto"
    },
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "17px",
      fontWeight: 800,
      color: "#1b3a5c"
    }
  }, "🤝 휴가 양보 · ", (() => {
    const dd = (yieldFrom ? yieldFrom.date : yieldPickDate) || "";
    return dd ? `${parseInt(dd.slice(5, 7), 10)}/${parseInt(dd.slice(8, 10), 10)} (${weekdayShort(dd)})` : "";
  })()), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      color: "#666",
      margin: "4px 0 12px"
    }
  }, "받는 분이 양보한 분의 순번을 그대로 이어받아요"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      fontWeight: 700,
      color: "#555",
      marginBottom: "6px"
    }
  }, "1. 양보하는 분 (이날 신청자)"), /*#__PURE__*/React.createElement("div", {
    style: {
      border: "1px solid #ddd",
      borderRadius: "10px",
      overflow: "hidden",
      marginBottom: "12px",
      maxHeight: "260px",
      overflowY: "auto"
    }
  }, (() => {
    const dd = (yieldFrom ? yieldFrom.date : yieldPickDate) || "";
    const cands = (monthMap[dd] || []).filter(v => v.status !== "취소됨" && isCapacityType(v.vacationType)).slice().sort((a, b) => (Number(a.priority) || 999) - (Number(b.priority) || 999));
    if (!cands.length) return /*#__PURE__*/React.createElement("div", {
      style: {
        padding: "12px",
        fontSize: "13px",
        color: "#999",
        textAlign: "center"
      }
    }, "이날 보장인원 포함 신청자가 없어요");
    return cands.map(v => {
      const sel = yieldFrom && yieldFrom.id === v.id;
      return /*#__PURE__*/React.createElement("div", {
        key: v.id,
        onClick: () => openYield_(v),
        style: {
          display: "flex",
          gap: "8px",
          padding: "9px 12px",
          borderBottom: "1px solid #f0f0f0",
          fontSize: "14px",
          cursor: "pointer",
          background: sel ? "#E1F5EE" : "#fff",
          borderLeft: sel ? "4px solid #1D9E75" : "4px solid transparent"
        }
      }, /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#888",
          width: "18px"
        }
      }, v.priority || "-"), /*#__PURE__*/React.createElement("span", {
        style: {
          flex: 1,
          fontWeight: sel ? 800 : 700,
          color: sel ? "#085041" : "#222"
        }
      }, v.name, sel ? " ✓" : ""), /*#__PURE__*/React.createElement("span", {
        style: {
          color: sel ? "#085041" : "#555"
        }
      }, v.vacationType, " · ", v.dia || "-", isNightish_(v.dia) ? " 🌙" : ""));
    });
  })()), yieldFrom && isNightish_(yieldFrom.dia) && /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      fontWeight: 700,
      color: "#b26a00",
      background: "#FFF8EC",
      borderRadius: "8px",
      padding: "8px 10px",
      marginBottom: "10px",
      lineHeight: 1.5
    }
  }, "🌙 야간·비번 휴가예요. ", String(yieldFrom.dia).endsWith("~") ? "전날 야간" : "다음날 비번", "도 같은 분에게 따로 양보 처리해 주세요.", String(yieldFrom.dia).endsWith("~") ? " (이 날은 보통 \"○○비\" 종류)" : ""), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      fontWeight: 700,
      color: "#555",
      marginBottom: "4px"
    }
  }, "2. 받는 분"), /*#__PURE__*/React.createElement("select", {
    disabled: !yieldFrom,
    value: yieldToId,
    onChange: e => setYieldToId(e.target.value),
    style: {
      ...modal.input,
      width: "100%",
      marginBottom: "10px"
    }
  }, /*#__PURE__*/React.createElement("option", {
    value: ""
  }, "선택해 주세요"), yieldFrom && branchAllEmployees.filter(e => e.id !== yieldFrom.employeeId && !(monthMap[yieldFrom.date] || []).some(v => v.status !== "취소됨" && (v.employeeId === e.id || v.name === e.name))).slice().sort((a, b) => (a.name || "").localeCompare(b.name || "", "ko")).map(e => {
    const c = codeForEmployeeOnDate(e.id, yieldFrom.date);
    return /*#__PURE__*/React.createElement("option", {
      key: e.id,
      value: e.id
    }, e.name, c ? ` (${c})` : "");
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      fontWeight: 700,
      color: "#555",
      marginBottom: "4px"
    }
  }, "3. 받는 분 휴가 종류"), /*#__PURE__*/React.createElement("select", {
    disabled: !yieldFrom,
    value: yieldType,
    onChange: e => setYieldType(e.target.value),
    style: {
      ...modal.input,
      width: "100%",
      marginBottom: "14px"
    }
  }, CAPACITY_TYPES.map(t => /*#__PURE__*/React.createElement("option", {
    key: t,
    value: t
  }, t))), yieldFrom && yieldToId && (() => {
    const to = branchAllEmployees.find(e => e.id === yieldToId);
    if (!to) return null;
    const c = codeForEmployeeOnDate(to.id, yieldFrom.date);
    return /*#__PURE__*/React.createElement("div", {
      style: {
        background: "#f4f6fa",
        borderRadius: "8px",
        padding: "8px 10px",
        fontSize: "13px",
        color: "#1b3a5c",
        marginBottom: "12px"
      }
    }, yieldFrom.name, "(", yieldFrom.priority || "-", "번, ", yieldFrom.vacationType, ") → ", /*#__PURE__*/React.createElement("b", null, to.name), "(", yieldFrom.priority || "-", "번, ", yieldType, c ? `, ${c}` : "", ")");
  })(), /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.primaryButton,
      margin: 0,
      opacity: yieldBusy || !yieldFrom || !yieldToId ? 0.6 : 1
    },
    disabled: yieldBusy || !yieldFrom || !yieldToId,
    onClick: doYield_
  }, yieldBusy ? "처리 중..." : "양보 처리"), /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      marginTop: "8px"
    },
    disabled: yieldBusy,
    onClick: closeYield_
  }, "닫기"))), document.body), vacancyNotice && /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.overlay,
      alignItems: "safe center",
      justifyContent: "center",
      zIndex: 260
    },
    onClick: () => setVacancyNotice(null)
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#fff",
      borderRadius: "16px",
      padding: "18px",
      width: "92%",
      maxWidth: "420px",
      margin: "auto"
    },
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "17px",
      fontWeight: 800,
      color: "#1b3a5c"
    }
  }, "🔔 관심 날짜에 자리가 있어요"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      color: "#666",
      margin: "6px 0 12px"
    }
  }, "먼저 신청하는 분이 가져가요."), vacancyNotice.map(r => {
    const d = new Date(r.date + "T00:00:00");
    return /*#__PURE__*/React.createElement("div", {
      key: r.date,
      style: {
        display: "flex",
        alignItems: "center",
        gap: "10px",
        padding: "10px 12px",
        borderRadius: "10px",
        background: "#f4f6fa",
        marginBottom: "6px"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "15px",
        fontWeight: 800,
        flex: 1
      }
    }, d.getMonth() + 1, "/", d.getDate(), " (", WEEKDAYS[d.getDay()], ") · 여유 ", r.remain, "명"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.primaryButton,
        margin: 0,
        width: "auto",
        padding: "8px 12px",
        fontSize: "14px"
      },
      onClick: () => goToWatchDate_(r.date)
    }, "신청하러 가기"));
  }), /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      marginTop: "8px"
    },
    onClick: () => setVacancyNotice(null)
  }, "닫기"))), /*#__PURE__*/React.createElement(PushPermissionNotice, {
    currentUser: currentUser,
    managers: managers
  }), !isMidManager && hyuchungdangResultsToShow.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.overlay,
      alignItems: "safe center",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.sheet,
      maxWidth: "340px",
      borderRadius: "16px",
      textAlign: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "26px",
      marginBottom: "10px"
    }
  }, "🔁"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "15px",
      fontWeight: 700,
      marginBottom: "12px"
    }
  }, "휴충당이 확정됐어요"), /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "left"
    }
  }, hyuchungdangResultsToShow.map(r => /*#__PURE__*/React.createElement("div", {
    key: r.id,
    style: {
      background: "#fff7e6",
      border: "1px solid #f5cf7a",
      borderRadius: "10px",
      padding: "10px 12px",
      marginBottom: "8px",
      fontSize: "13px"
    }
  }, r.name, "기관사님, ", r.date, " (", weekdayShort(r.date), ") ", r.originalDia, "이(가)", " ", /*#__PURE__*/React.createElement("span", {
    style: {
      fontWeight: 700,
      color: "#e08a20"
    }
  }, r.substituteDia), "로 휴충당 확정 되었습니다."))), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: () => setHyuchungdangResultsToShow([])
  }, "확인"))), showEtiquetteNotice && !isMidManager && hyuchungdangResultsToShow.length === 0 && lotteryResultsToShow.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.overlay,
      alignItems: "safe center",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.sheet,
      maxWidth: "340px",
      borderRadius: "16px",
      textAlign: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "26px",
      marginBottom: "10px"
    }
  }, "🎋"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "15px",
      fontWeight: 700,
      marginBottom: "12px"
    }
  }, "명절 연휴 추첨 결과가 나왔어요"), /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "left"
    }
  }, lotteryResultsToShow.map(en => /*#__PURE__*/React.createElement("div", {
    key: en.id,
    style: {
      background: "#f3eaff",
      border: "1px solid #d3b8f5",
      borderRadius: "10px",
      padding: "10px 12px",
      marginBottom: "8px",
      fontSize: "13px"
    }
  }, en.date, " (", weekdayShort(en.date), ") · ", en.vacationType, " ·", " ", /*#__PURE__*/React.createElement("span", {
    style: {
      fontWeight: 700,
      color: en.result === "당첨" ? "#1caa5c" : "#e02020"
    }
  }, en.result)))), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: () => setShowEtiquetteNotice(false)
  }, "확인"))), showEtiquetteNotice && !isMidManager && hyuchungdangResultsToShow.length === 0 && lotteryResultsToShow.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.overlay,
      alignItems: "safe center",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.sheet,
      maxWidth: "340px",
      borderRadius: "16px",
      textAlign: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "26px",
      marginBottom: "10px"
    }
  }, "🙏"), !evenMonthOpenInfo && /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "15px",
      fontWeight: 600,
      lineHeight: 1.5,
      marginBottom: "18px"
    }
  }, "휴가 자리는 여러 사람이 함께 쓰는 만큼, 서로 배려하는 마음으로 신청·취소는 신중하게 부탁드려요^^"), evenMonthOpenInfo && /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#eaf1ff",
      border: "1px solid #b8d0f5",
      borderRadius: "10px",
      padding: "12px",
      marginBottom: "14px",
      textAlign: "left"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "14px",
      fontWeight: 800,
      color: "#1b3a5c",
      marginBottom: "8px"
    }
  }, "📢 ", evenMonthOpenInfo.next1Year, "년 ", evenMonthOpenInfo.next1Month, "·", evenMonthOpenInfo.next2Month, "월 휴가 장부 오픈 안내"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      color: "#333",
      lineHeight: 1.7
    }
  }, "-오픈 일시: ", evenMonthOpenInfo.openMonth, "월1일(", evenMonthOpenInfo.isOpeningToday ? "오늘" : "내일", ") 오전 9시", /*#__PURE__*/React.createElement("br", null), "-작성 방법: 밴드에 휴가작성 → D휴가앱에 직접 작성(밴드 작성순서 필히 확인)"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      fontWeight: 700,
      color: "#e02020",
      marginTop: "10px",
      marginBottom: "2px"
    }
  }, "⚠️ 유의사항"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      color: "#333",
      lineHeight: 1.7
    }
  }, "- ", evenMonthOpenInfo.openMonth, "/1 ~ ", evenMonthOpenInfo.openMonth, "/5 신청 휴가 : 취소 불가 (단, ", evenMonthOpenInfo.openMonth, "/1 신청분은 ", evenMonthOpenInfo.openMonth, "/1 당일에 한해 취소 가능)", /*#__PURE__*/React.createElement("br", null), "- 휴가 취소 규정 : 휴가일 기준 최소 7일 전까지 취소 필수(예: 휴가일에서 -7일 계산)", /*#__PURE__*/React.createElement("br", null), "- 작성 순서 준수 : 밴드 순서 확인 후 → D휴가앱에 해당 순번에 맞게 작성"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "12px",
      color: "#666",
      marginTop: "10px"
    }
  }, "서로 간의 약속이니, 동료들을 위해 배려와 규정 준수 부탁드립니다.")), upcomingUnconfirmed.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#fff7e6",
      border: "1px solid #f5cf7a",
      borderRadius: "10px",
      padding: "12px",
      marginBottom: "14px",
      textAlign: "left"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      fontWeight: 700,
      color: "#e08a20",
      marginBottom: "6px"
    }
  }, "⏰ 5일 이내 확인 대기중인 신청이 있어요"), upcomingUnconfirmed.map(v => /*#__PURE__*/React.createElement("div", {
    key: v.id,
    style: {
      fontSize: "13px",
      color: "#333",
      marginTop: "2px"
    }
  }, v.date, " (", weekdayShort(v.date), ") · ", v.vacationType))), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: () => setShowEtiquetteNotice(false)
  }, "확인"))), showEtiquetteNotice && isMidManager && (branchUpcomingUnconfirmed.length > 0 || evenMonthOpenInfo) && /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.overlay,
      alignItems: "safe center",
      justifyContent: "center"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.sheet,
      maxWidth: "360px",
      borderRadius: "16px"
    }
  }, evenMonthOpenInfo && /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#eaf1ff",
      border: "1px solid #b8d0f5",
      borderRadius: "10px",
      padding: "12px",
      marginBottom: "14px",
      textAlign: "left"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "14px",
      fontWeight: 800,
      color: "#1b3a5c",
      marginBottom: "6px"
    }
  }, "📢 ", evenMonthOpenInfo.next1Year, "년 ", evenMonthOpenInfo.next1Month, "·", evenMonthOpenInfo.next2Month, "월 휴가 장부 오픈 안내"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      color: "#333",
      lineHeight: 1.6
    }
  }, "-오픈 일시: ", evenMonthOpenInfo.openMonth, "월1일(", evenMonthOpenInfo.isOpeningToday ? "오늘" : "내일", ") 오전 9시", /*#__PURE__*/React.createElement("br", null), "-", evenMonthOpenInfo.openMonth, "/1 ~ ", evenMonthOpenInfo.openMonth, "/5 신청 휴가 : 취소 불가", /*#__PURE__*/React.createElement("br", null), "-휴가 취소는 휴가일 기준 최소 7일 전까지 필수")), branchUpcomingUnconfirmed.length > 0 && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "15px",
      fontWeight: 700,
      marginBottom: "12px",
      textAlign: "center"
    }
  }, "⏰ 5일 이내 확인 대기중인 신청 (", branchUpcomingUnconfirmed.length, "건)"), /*#__PURE__*/React.createElement("div", {
    style: {
      maxHeight: "50vh",
      overflowY: "auto",
      marginBottom: "14px"
    }
  }, branchUpcomingUnconfirmed.map(v => /*#__PURE__*/React.createElement("div", {
    key: v.id,
    style: {
      background: "#fff7e6",
      border: "1px solid #f5cf7a",
      borderRadius: "10px",
      padding: "8px 10px",
      marginBottom: "6px",
      fontSize: "13px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700
    }
  }, v.date, " (", weekdayShort(v.date), ") · ", v.name), /*#__PURE__*/React.createElement("div", {
    style: {
      color: "#666"
    }
  }, v.vacationType, " · ", v.dia))))), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: () => setShowEtiquetteNotice(false)
  }, "확인"))));
}

/* ------------------------------------------------------------------ */
/* 관리자 승인 패널 (관리자 이름으로 로그인했을 때만 버튼 노출)             */
/* ------------------------------------------------------------------ */
// 관리자로 지정할 이름 목록. 나중에 관리자가 바뀌면 여기 이름만 수정/추가하면 돼요.
const ADMIN_NAMES = [{
  name: "권재림",
  branch: "경산"
}, {
  name: "권세환",
  branch: "경산"
}];

// 이름뿐 아니라 소속까지 같아야 관리자로 인정 (다른 소속 동명이인 방지)
function isAdminUser(user) {
  if (!user) return false;
  return ADMIN_NAMES.some(a => a.name === user.name && a.branch === user.branch);
}

// 전체관리자(앱 총괄) - 소속과 무관하게 모든 소속의 승인관리·운용인원·명절추첨을 볼 수 있고,
// 운용 등록 여부와 무관하게 운용 화면(대신 기록·확인·휴충당 관리 등)에도 자유롭게 접근할 수 있어요.
// 로그인은 평소처럼 한 소속으로 하되, 관리 화면 안에서 소속을 전환(고스트 모드)할 수 있어요.
//
// ⚠️ 나중에 안정화되면 이 SUPER_ADMIN_CROSS_BRANCH 한 줄만 false로 바꾸면 깔끔하게 종료돼요.
// (TEST_MODE와 같은 방식) - 꺼지면 "🔀 전환" 버튼, 관리 화면의 소속 탭, 운용 자동부여가
// 전부 자동으로 사라지고, 권재림님도 평소처럼 본인 소속(경산)에만 묶여요.
const SUPER_ADMIN_CROSS_BRANCH = true;
const SUPER_ADMIN_NAMES = ["권재림"];
// 🚆 임시·특수 교번 - 선택칸 목록에는 "🚆 임시·특수…" 한 줄만 두고, 고르면 임시1~4 + 직접 입력(예: 시운전)이 펼쳐져요
const SPECIAL_TEMP_CODES = ["임시1", "임시2", "임시3", "임시4"];
const SPECIAL_PICK_ = "__special__";
const SPECIAL_STYLE_ = {
  color: "#3C3489",
  background: "#EEEDFE",
  border: "1px solid #AFA9EC",
  fontWeight: 800
};
// 교번틀에 없는 글자(임시1~4, 시운전 등)면 임시·특수로 봐요
// 📌 이 날 "대상자 미정"으로 등록해 둔 근무 이름들 (시운전·임시열차 등) - 휴충당·충당 현황에서 DIA처럼 골라요
function registeredDuties_(records) {
  const out = [];
  (records || []).forEach(v => {
    const d = v && String(v.dia || "").trim();
    if (v && v.unassigned && v.status !== "취소됨" && d && d !== "미지정" && !out.includes(d)) out.push(d);
  });
  return out;
}
function isSpecialFillCode_(branch, f) {
  const c = String(f || "").trim();
  if (!c || ["대기", "대기확정", "又", "대기휴무"].includes(c)) return false;
  if (SPECIAL_TEMP_CODES.includes(c)) return true;
  const order = GYOBUN_ORDER[REVERSE_TEAM_MAP[branch]] || [];
  if (order.includes(c)) return false;
  return !/^(\d+[a-zA-Z]*~?|대\d+~?|[Ss]\d+)$/.test(c);
}
function SpecialCodeSelect({
  value,
  options,
  onChange,
  style,
  popup,
  row
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const v = value || "";
  const opts = (options || []).filter(o => !SPECIAL_TEMP_CODES.includes(o.value));
  const isSpecial = !!v && !opts.some(o => o.value === v);
  const pick = code => {
    const c = String(code || "").trim().slice(0, 10);
    if (!c) {
      alert("교번 이름을 적어주세요. (예: 시운전)");
      return;
    }
    setOpen(false);
    setText("");
    onChange(c);
  };
  const sel = /*#__PURE__*/React.createElement("select", {
    key: "sel",
    value: open ? SPECIAL_PICK_ : v,
    onChange: e => {
      const x = e.target.value;
      if (x === SPECIAL_PICK_) {
        setText(isSpecial && !SPECIAL_TEMP_CODES.includes(v) ? v : "");
        setOpen(true);
      } else {
        setOpen(false);
        onChange(x);
      }
    },
    style: {
      ...style,
      ...(isSpecial || open ? SPECIAL_STYLE_ : {})
    }
  }, opts.map(o => /*#__PURE__*/React.createElement("option", {
    key: o.value,
    value: o.value
  }, o.label)), isSpecial && /*#__PURE__*/React.createElement("option", {
    key: "cur",
    value: v
  }, "🚆 " + v), /*#__PURE__*/React.createElement("option", {
    key: "sp",
    value: SPECIAL_PICK_
  }, "🚆 임시·특수…"));
  if (!open) return row ? sel : /*#__PURE__*/React.createElement("div", null, sel);
  const chip = c => /*#__PURE__*/React.createElement("button", {
    key: c,
    type: "button",
    onClick: () => pick(c),
    style: {
      fontSize: "13px",
      fontWeight: 800,
      borderRadius: "999px",
      padding: "4px 10px",
      cursor: "pointer",
      color: v === c ? "#fff" : "#3C3489",
      background: v === c ? "#534AB7" : "#fff",
      border: v === c ? "1px solid #534AB7" : "1px solid #AFA9EC"
    }
  }, c);
  const panel = /*#__PURE__*/React.createElement("div", {
    key: "panel",
    style: {
      border: "1px solid #AFA9EC",
      background: "#F7F6FE",
      borderRadius: "10px",
      padding: "8px",
      marginTop: popup ? 0 : "4px",
      boxSizing: "border-box",
      width: "100%",
      flexBasis: "100%"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexWrap: "wrap",
      gap: "6px",
      marginBottom: "6px"
    }
  }, SPECIAL_TEMP_CODES.map(chip)), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: "6px"
    }
  }, /*#__PURE__*/React.createElement("input", {
    value: text,
    maxLength: 10,
    placeholder: "✏️ 직접 입력 (예: 시운전)",
    onChange: e => setText(e.target.value),
    onKeyDown: e => {
      if (e.key === "Enter") pick(text);
    },
    style: {
      flex: 1,
      minWidth: 0,
      border: "1px solid #ccc",
      borderRadius: "8px",
      padding: "6px 8px",
      fontSize: "14px"
    }
  }), /*#__PURE__*/React.createElement("button", {
    type: "button",
    onClick: () => pick(text),
    style: {
      fontSize: "13px",
      fontWeight: 800,
      color: "#fff",
      background: "#534AB7",
      border: "none",
      borderRadius: "8px",
      padding: "6px 10px",
      cursor: "pointer"
    }
  }, "확인"), /*#__PURE__*/React.createElement("button", {
    type: "button",
    onClick: () => setOpen(false),
    style: {
      fontSize: "13px",
      color: "#666",
      background: "#fff",
      border: "1px solid #ccc",
      borderRadius: "8px",
      padding: "6px 8px",
      cursor: "pointer"
    }
  }, "닫기")));
  if (popup) {
    return /*#__PURE__*/React.createElement("div", null, sel, ReactDOM.createPortal(/*#__PURE__*/React.createElement("div", {
      onClick: () => setOpen(false),
      style: {
        position: "fixed",
        inset: 0,
        zIndex: 10000,
        background: "rgba(0,0,0,0.35)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      onClick: e => e.stopPropagation(),
      style: {
        background: "#fff",
        borderRadius: "14px",
        padding: "14px",
        width: "100%",
        maxWidth: "360px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "15px",
        fontWeight: 800,
        color: "#3C3489",
        marginBottom: "8px"
      }
    }, "🚆 임시·특수 교번"), panel)), document.body));
  }
  return row ? /*#__PURE__*/React.createElement(React.Fragment, null, sel, panel) : /*#__PURE__*/React.createElement("div", null, sel, panel);
}

// 🔔 휴가앱 알림 허용 안내 - 휴가앱 알림이 꺼져 있으면, 같은 주소인 교번앱의 푸시 등록이 휴가앱을 열 때마다 끊겨요
const LS_PUSH_NOTICE_LATER = "vac_push_notice_later";
function PushPermissionNotice({
  currentUser,
  managers
}) {
  const [hidden, setHidden] = useState(false);
  if (hidden || !currentUser || currentUser.branch !== "경산") return null;
  // 시험 기간이라 운용 + 관리자(교번앱 충당 반영 대상)에게만 안내해요
  if (!(FILL_PUSH_PUBLIC || isSuperAdminUser(currentUser) || isAdminUser(currentUser) || isFillTester_(currentUser) || isMidManagerUser(currentUser, managers))) return null;
  if (typeof window === "undefined" || !("Notification" in window) || Notification.permission === "granted") return null;
  try {
    const later = parseInt(localStorage.getItem(LS_PUSH_NOTICE_LATER) || "0", 10);
    if (later && Date.now() < later) return null;
  } catch (_) {}
  const later = () => {
    try {
      localStorage.setItem(LS_PUSH_NOTICE_LATER, String(Date.now() + 3 * 24 * 60 * 60 * 1000));
    } catch (_) {}
    setHidden(true);
  };
  const allow = () => {
    const guide = "폰 설정 → 애플리케이션 → 휴가앱 → 알림 → 허용으로 바꿔주세요.";
    if (Notification.permission === "denied") {
      alert("알림이 막혀 있어요.\n" + guide);
      return;
    }
    Notification.requestPermission().then(p => {
      if (p === "granted") {
        alert("🔔 휴가앱 알림을 허용했어요.\n교번앱에서도 설정 → 🔔 폰 알림 받기를 한 번 눌러주세요.");
        setHidden(true);
      } else alert("알림이 허용되지 않았어요.\n" + guide);
    }).catch(() => alert(guide));
  };
  return /*#__PURE__*/React.createElement("div", {
    style: {
      position: "fixed",
      left: "12px",
      right: "12px",
      bottom: "16px",
      zIndex: 300,
      maxWidth: "456px",
      margin: "0 auto",
      background: "#fff",
      border: "2px solid #1b3a5c",
      borderRadius: "14px",
      padding: "14px",
      boxShadow: "0 6px 20px rgba(0,0,0,0.18)"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "15px",
      fontWeight: 800,
      color: "#1b3a5c",
      marginBottom: "6px"
    }
  }, "🔔 휴가앱 알림도 허용해 주세요"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      color: "#555",
      lineHeight: 1.6
    }
  }, "교번앱 충당 알림을 받으려면 휴가앱 알림도 켜져 있어야 해요. 같은 주소를 쓰는 앱이라, 휴가앱 알림이 꺼져 있으면 휴가앱을 열 때 교번앱 알림이 끊겨요."), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: "8px",
      marginTop: "10px"
    }
  }, /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.primaryButton,
      margin: 0,
      flex: 1
    },
    onClick: allow
  }, "알림 허용"), /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      margin: 0,
      width: "auto",
      padding: "0 16px"
    },
    onClick: later
  }, "나중에")));
}
function isSuperAdminUser(user) {
  if (!SUPER_ADMIN_CROSS_BRANCH) return false;
  if (!user) return false;
  return SUPER_ADMIN_NAMES.includes(user.name);
}
const adminStyles = {
  approveBtn: {
    padding: "8px 14px",
    borderRadius: "8px",
    border: "none",
    background: "#1caa5c",
    color: "#fff",
    fontWeight: 700,
    fontSize: "13px"
  },
  rejectBtn: {
    padding: "8px 14px",
    borderRadius: "8px",
    border: "none",
    background: "#e02020",
    color: "#fff",
    fontWeight: 700,
    fontSize: "13px"
  },
  adminBtn: {
    padding: "5px 8px",
    borderRadius: "7px",
    border: "1px solid #ddd",
    background: "#fff",
    color: "#1b3a5c",
    fontWeight: 700,
    fontSize: "11px",
    whiteSpace: "nowrap",
    flexShrink: 0
  },
  tabBtn: {
    flex: 1,
    padding: "9px 0",
    borderRadius: "8px",
    border: "1px solid #ddd",
    background: "#fff",
    color: "#888",
    fontWeight: 700,
    fontSize: "13px"
  },
  tabBtnActive: {
    flex: 1,
    padding: "9px 0",
    borderRadius: "8px",
    border: "1px solid #1b3a5c",
    background: "#1b3a5c",
    color: "#fff",
    fontWeight: 700,
    fontSize: "13px"
  },
  resetBtn: {
    padding: "8px 14px",
    borderRadius: "8px",
    border: "none",
    background: "#e08a20",
    color: "#fff",
    fontWeight: 700,
    fontSize: "13px"
  },
  bandBtn: {
    padding: "5px 10px",
    borderRadius: "7px",
    border: "none",
    background: "#00c73c",
    color: "#fff",
    fontWeight: 700,
    fontSize: "11px",
    whiteSpace: "nowrap",
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: "3px"
  }
};
/* ------------------------------------------------------------------ */
/* 📖 사용법 (기관사용) - 자주 받는 질문 모음. 누르면 답이 펼쳐져요.          */
/* 내용 수정은 아래 GUIDE_ITEMS만 고치면 돼요.                              */
/* - 문장 안의 **글자**는 굵게 표시돼요                                     */
/* - "• "로 시작하는 줄은 목록처럼 들여쓰기돼요                             */
/* ------------------------------------------------------------------ */
const GUIDE_ITEMS = [{
  q: "휴가는 어떻게 신청해요?",
  a: ["달력에서 날짜를 누르고 **+ 휴가 신청** → 휴가 종류를 고르고 저장하면 돼요.", "DIA는 내 교번에 맞춰 자동으로 채워져요."]
}, {
  q: "\"보장대상 4/4명 (여유 0명)\"은 뭐예요?",
  a: ["그날 연차·분지·장재로 쉴 수 있는 인원이에요. **여유가 0명이면 신청할 수 없어요.**", "청휴·병가 등은 이 인원에 포함되지 않아요.", "휴가자 중에 비번(DIA가 ~로 끝남)이 있거나 전날 야간 휴가가 있으면 1명이 더 늘어나요."]
}, {
  q: "야간 휴가는 어떻게 내요?",
  a: ["야간 날짜(예: 25d)나 다음날 비번(예: 25~) **중 하나만** 신청하면 나머지 날짜는 자동으로 같이 들어가요.", "두 날짜 모두 자리가 있어야 신청돼요.", "취소할 때도 한쪽만 취소하면 다른 쪽이 같이 취소돼요."]
}, {
  q: "짝수달 1일 신청은 어떻게 돼요?",
  a: ["짝수달 1일 **오전 9시**부터 다음 두 달 휴가를 신청할 수 있어요.", "신청한 순서대로 순번이 붙어요. **밴드 순서를 확인하고 그 순번에 맞게** 신청해 주세요."]
}, {
  q: "짝수달 신청 순번은 어떻게 고쳐요?",
  a: ["날짜를 눌러 목록에서 본인 순번(밑줄과 ✏️ 표시)을 누르고 숫자를 바꾼 뒤 **✓**를 누르면 돼요.", "다른 사람 순번은 자동으로 당겨지거나 밀려요. 예) 1번을 4로 고치면 기존 2·3·4번이 1·2·3번이 되고 본인이 4번이 돼요.", "**짝수달 1일 ~ 5일에 신청한 본인 기록만, 5일까지** 고칠 수 있어요."]
}, {
  q: "해외여행을 가는데 휴가를 미리 예약할 수 있나요?",
  a: ["**밴드에 비행기표를 인증한 뒤** 휴가를 미리 선예약할 수 있어요.", "• **연 1회** 제한 (매년 1월 1일 ~ 12월 31일 기준)", "아래 기간은 사전 예약이 **불가**해요.", "• 명절 연휴 (설날 및 추석 연휴 기간 전체)", "• 어린이날 (5/5)", "• 크리스마스 (12/24 ~ 25)", "• 연말 (12/31 ~ 1/1)"]
}, {
  q: "해외여행 기간 중에 3왕복 교번이 있어요.",
  a: ["기본적으로 청원휴가 외에 **3왕복 휴가는 제한**돼요.", "하지만 해외여행 기간 중에 3왕복이 포함될 때는 아래 방법으로 사용할 수 있어요.", "• 사전에 **교번 변경**이나 **대기 기관사와 조율** 후 사용", "• **2왕복으로 교번 변경** 후 휴가 신청"]
}, {
  q: "휴가 취소는 어떻게 하나요?",
  a: ["두 군데서 할 수 있어요.", "• 달력에서 날짜를 누르고, 목록의 내 이름 줄에 있는 빨간 **취소** 누르기", "• **내 휴가현황**에서 해당 날짜 옆 **취소** 누르기", "야간 휴가는 한쪽만 취소해도 비번까지 같이 취소돼요."]
}, {
  q: "휴가 취소가 안 돼요.",
  a: ["아래 경우는 앱에서 **개인 취소가 제한**돼요.", "• 짝수월 1일 ~ 5일에 신청한 휴가", "• 휴가일 기준 7일 전부터", "단, **짝수월 1일에 신청한 휴가는 1일 당일에 한해** 직접 취소할 수 있어요.", "교육, 병가 등 **부득이한 특수 사유**가 생긴 경우에는 사유를 **운용에 전달**해 주시면 확인 후 취소해 드려요."]
}, {
  q: "휴가 종류를 잘못 입력했어요.",
  a: ["**내 휴가현황** → 해당 날짜 옆 **수정**에서 바꿀 수 있어요.", "야간 휴가는 야간 날짜에서 수정하면 비번도 같이 바뀌어요.", "청휴·병가를 연차 등으로 바꿀 때는 그날 자리가 있어야 해요.", "운용이 이미 확인했거나 대신 입력한 기록은 운용에 말씀해 주세요."]
}, {
  q: "내 휴가는 어디서 봐요?",
  a: ["**내 휴가현황**에서 예정된 휴가, 올해 종류별 사용 개수, 신청한 휴충당을 볼 수 있어요."]
}, {
  q: "다른 사람과 교번 자리를 바꾸게 됐어요.",
  a: ["**관리자에게 바꾸는 날짜와 상대방을 알려주세요.** 관리자가 앱에 미리 등록해 두면, 그 날짜부터는 앱이 자동으로 새 교번 기준으로 DIA를 채우고 계산해요. 그 전 날짜는 원래 교번 그대로예요.", "짝수달 1일 신청 전에 미리 알려주시면 가장 좋아요.", "등록 전에 이미 신청한 휴가는 DIA가 옛 교번으로 남아 있으니 **내 휴가현황 → 수정**에서 DIA를 고쳐주세요."]
}, {
  q: "휴충당은 어떻게 신청해요?",
  a: ["내 교번이 휴무인 날짜를 누르면 **🔁 휴충당 신청** 버튼이 보여요.", "휴충당 날짜 기준 **7일 전부터는 신청할 수 없어요.** (2026년 11월 1일부터 적용)", "확정되면 앱을 열 때 알림이 떠요."]
}, {
  q: "명절 연휴 휴가는 어떻게 신청해요?",
  a: ["명절 응모 기간에는 달력 위에 **🎋 응모 배너**가 나타나요. 배너의 **응모하기**를 눌러 신청하면 추첨으로 정해져요.", "응모한 뒤에는 명절이 끝날 때까지 배너에서 응모 내역과 결과를 확인할 수 있어요.", "**야간**은 다음날(비번)과 묶어서 **🌙 연계 응모**로만 신청할 수 있어요. 이틀 모두 당첨돼야 확정되고, 하루만 당첨되는 일은 없어요.", "**명절 첫날 비번**과 **명절 마지막 날 야간**은 응모할 수 없어요. (명절 밖의 날짜를 먼저 잡게 되는 경우라서요)", "결과는 앱을 열 때 알림으로도 알려드려요."]
}, {
  q: "다른 폰에서도 쓸 수 있어요?",
  a: ["한 사람은 **한 기기에서만** 쓸 수 있어요.", "새 폰에서 이름을 고르고 원래 PIN을 넣으면, **\"다른 기기에서 로그인되어 있어요\"** 안내가 떠요. 확인을 누르면 새 폰으로 넘어오고 예전 폰은 로그아웃돼요.", "새 폰에서 **원래 PIN이 기억나지 않으면**, 그 화면의 **PIN을 잊으셨나요? 관리자에게 재설정 요청**을 눌러주세요. (아래 \"PIN을 잊었어요\" 참고)", "카카오톡·밴드에서 링크를 누르면 다른 기기로 인식될 수 있어요. 휴가앱은 **홈 화면 아이콘**으로 열어주세요."]
}, {
  q: "PIN을 여러 번 틀렸더니 잠겼어요.",
  a: ["다른 사람이 아무 번호나 계속 넣어보는 걸 막으려고, PIN을 **5번 틀리면 10분 동안** 넣을 수 없어요.", "10분 뒤에 다시 넣으면 돼요. PIN이 정말 기억 안 나면 **PIN을 잊으셨나요? 관리자에게 재설정 요청**을 눌러주세요."]
}, {
  q: "PIN을 바꾸고 싶어요.",
  a: ["**내 휴가현황** 맨 아래 **🔒 PIN 변경**에서 지금 PIN과 새 PIN을 넣으면 바로 바뀌어요.", "승인은 그대로라 다시 등록하거나 승인을 받을 필요가 없어요."]
}, {
  q: "PIN을 잊었어요.",
  a: ["로그인 화면의 **PIN을 잊으셨나요? 관리자에게 재설정 요청**을 눌러주세요. 관리자에게 따로 연락하지 않아도 앱으로 알림이 가요.", "관리자가 확인한 뒤 앱을 다시 열고 같은 버튼(또는 **관리자가 확인했는지 보기**)을 누르면 **새 PIN**을 정할 수 있어요.", "• **쓰던 폰**에서 요청했으면 새 PIN을 정하면 **바로 사용**할 수 있어요.", "• **새 폰**에서 요청했으면 새 PIN을 정한 뒤 **관리자 승인을 한 번 더** 받아요.", "휴가 기록은 지워지지 않고 그대로 남아 있어요."]
}, {
  q: "보장인원이 다 찬 날짜에 자리가 나면 알 수 있나요?",
  a: ["네. 다 찬 날짜를 누르면 **🔔 자리 나면 알려주기** 버튼이 있어요.", "누가 그날 휴가를 취소해서 자리가 생기면 **폰 알림**이 오고, 휴가앱을 열 때도 **팝업**으로 알려줘요.", "관심 등록한 사람 **모두에게 동시에** 알려요. **먼저 신청한 분**이 자리를 가져가요.", "처음 누를 때 알림 허용 창이 뜨면 **허용**을 눌러주세요. (폰 설정 → 애플리케이션 → 휴가앱 → 알림)", "**짝수달 1일**은 폰 알림 없이 팝업으로만 알려줘요.", "관심 등록한 날짜는 **🗓️ 내 휴가현황 → 🔔 관심 날짜**에서 보고, 신청하거나 **해제**할 수 있어요. 그 날짜에 신청하면 자동으로 지워져요."]
}, {
  q: "내 휴가를 다른 사람에게 양보할 수 있나요?",
  a: ["네. 보장인원이 다 찬 날 내 휴가를 다른 분께 넘기고 싶으면 **운용에 말씀해 주세요.** 운용이 앱에서 양보 처리해요.", "받는 분은 **내 순번을 그대로** 이어받아요. 내 기록은 \"○○님에게 양보\"로 취소 처리돼요.", "야간·비번처럼 이틀이 이어진 휴가는 **두 날짜 모두** 양보해 달라고 말씀해 주세요."]
}];
// 🔔 실사용 전환 때 true로 - 모두에게 "휴가앱 알림 허용" 안내와 사용법 항목이 보여요 (지금은 권재림만 안내가 떠요)
if (FILL_PUSH_PUBLIC) GUIDE_ITEMS.push({
  q: "교번앱 충당 알림이 안 와요.",
  a: ["휴가앱과 교번앱은 같은 주소를 쓰는 앱이라, **두 앱 모두 알림이 허용돼 있어야** 충당 알림이 와요.", "휴가앱 알림이 꺼져 있으면 휴가앱을 열 때 교번앱 알림 등록이 끊겨요.", "• 폰 **설정 → 애플리케이션 → 휴가앱 → 알림 → 허용**", "• 교번앱도 같은 곳에서 알림을 허용하고, 교번앱 **설정 → 🔔 폰 알림 받기**를 한 번 눌러주세요."]
});

// "**굵게**" 표시를 실제 굵은 글씨로 바꿔요
function renderGuideText_(text) {
  return String(text).split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((part, i) => part.startsWith("**") && part.endsWith("**") ? /*#__PURE__*/React.createElement("strong", {
    key: i,
    style: {
      color: "#1b3a5c"
    }
  }, part.slice(2, -2)) : part);
}
function GuidePanel({
  onClose
}) {
  const [openIdx, setOpenIdx] = useState(null);
  return /*#__PURE__*/React.createElement("div", {
    style: modal.overlay,
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.sheet,
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.dateTitle,
      marginBottom: "6px"
    }
  }, "📖 D휴가 사용법 및 규칙"), /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      marginBottom: "12px"
    }
  }, "궁금한 질문을 누르면 답이 펼쳐져요."), GUIDE_ITEMS.map((item, idx) => {
    const open = openIdx === idx;
    return /*#__PURE__*/React.createElement("div", {
      key: idx,
      style: {
        border: "1px solid " + (open ? "#1b3a5c" : "#e3e6ec"),
        borderRadius: "12px",
        marginBottom: "8px",
        background: open ? "#f4f7fb" : "#fff",
        overflow: "hidden"
      }
    }, /*#__PURE__*/React.createElement("button", {
      type: "button",
      onClick: () => setOpenIdx(open ? null : idx),
      style: {
        width: "100%",
        textAlign: "left",
        background: "none",
        border: "none",
        padding: "13px 14px",
        fontSize: "15px",
        fontWeight: 700,
        color: "#1a1a1a",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: "8px",
        cursor: "pointer"
      }
    }, /*#__PURE__*/React.createElement("span", null, "Q. ", item.q), /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#888",
        fontSize: "13px",
        flexShrink: 0
      }
    }, open ? "▲" : "▼")), open && /*#__PURE__*/React.createElement("div", {
      style: {
        padding: "0 14px 14px",
        fontSize: "14px",
        lineHeight: 1.65,
        color: "#333"
      }
    }, item.a.map((line, li) => {
      const bullet = line.startsWith("• ");
      return /*#__PURE__*/React.createElement("div", {
        key: li,
        style: {
          marginTop: li === 0 ? 0 : "6px",
          paddingLeft: bullet ? "10px" : 0
        }
      }, renderGuideText_(line));
    })));
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      textAlign: "center",
      margin: "10px 0"
    }
  }, "여기 없는 내용은 운용이나 관리자에게 문의해 주세요."), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: onClose
  }, "닫기")));
}

// 🆕 PIN 변경 - 지금 PIN, 새 PIN, 새 PIN 확인 (숫자 4자리)
function PinChangeBox({
  onChangePin
}) {
  const [open, setOpen] = useState(false);
  const [oldPin, setOldPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [newPin2, setNewPin2] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const only4 = v => String(v || "").replace(/\D/g, "").slice(0, 4);
  const submit = () => {
    if (oldPin.length !== 4 || newPin.length !== 4) return setMsg("PIN은 숫자 4자리로 입력해주세요.");
    if (newPin !== newPin2) return setMsg("새 PIN이 서로 달라요. 다시 확인해주세요.");
    if (newPin === oldPin) return setMsg("지금 PIN과 다른 번호로 정해주세요.");
    setBusy(true);
    setMsg("");
    onChangePin(oldPin, newPin).then(() => {
      alert("PIN을 바꿨어요. 다음 로그인부터 새 PIN을 써주세요.");
      setOpen(false);
      setOldPin("");
      setNewPin("");
      setNewPin2("");
    }).catch(err => setMsg(err && err.message ? err.message : "PIN을 바꾸지 못했어요.")).finally(() => setBusy(false));
  };
  const inputStyle = {
    width: "100%",
    height: "44px",
    border: "1px solid #ddd",
    borderRadius: "10px",
    padding: "0 12px",
    fontSize: "18px",
    letterSpacing: "6px",
    marginBottom: "8px",
    boxSizing: "border-box"
  };
  const field = (label, value, set) => /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      color: "#555",
      marginBottom: "4px"
    }
  }, label), /*#__PURE__*/React.createElement("input", {
    type: "password",
    inputMode: "numeric",
    autoComplete: "off",
    maxLength: 4,
    value: value,
    onChange: e => set(only4(e.target.value)),
    style: inputStyle
  }));
  if (!open) return /*#__PURE__*/React.createElement("button", {
    style: {
      ...modal.closeBtn,
      marginBottom: "8px",
      background: "#f1f5f9",
      color: "#1b3a5c"
    },
    onClick: () => setOpen(true)
  }, "🔒 PIN 변경");
  return /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#f8f9fb",
      border: "1px solid #e5e7eb",
      borderRadius: "12px",
      padding: "12px",
      marginBottom: "10px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      marginBottom: "8px"
    }
  }, "🔒 PIN 변경"), field("지금 PIN", oldPin, setOldPin), field("새 PIN (숫자 4자리)", newPin, setNewPin), field("새 PIN 한 번 더", newPin2, setNewPin2), msg && /*#__PURE__*/React.createElement("div", {
    style: {
      color: "#dc2626",
      fontSize: "13px",
      marginBottom: "8px"
    }
  }, msg), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: "8px"
    }
  }, /*#__PURE__*/React.createElement("button", {
    style: {
      ...modal.closeBtn,
      flex: 1,
      marginTop: 0
    },
    onClick: () => {
      setOpen(false);
      setMsg("");
    }
  }, "취소"), /*#__PURE__*/React.createElement("button", {
    style: {
      ...modal.closeBtn,
      flex: 1,
      marginTop: 0,
      background: "#1b3a5c",
      color: "#fff"
    },
    disabled: busy,
    onClick: submit
  }, busy ? "바꾸는 중..." : "PIN 바꾸기")));
}
function MyVacationsPanel({
  currentUser,
  getMonthCache,
  onChangePin,
  onClose,
  employees,
  holidaySet,
  onGoDate,
  onWatchChange
}) {
  const [list, setList] = useState([]);
  // 🔄 같은 소속 안에서 자리가 바뀌었으면, 그날 이후 휴가 중 예전 자리 교번으로 신청된 건 알려줘요
  const seatMv_ = mySeatMove_(currentUser.name, currentUser.branch);
  const seatWarn_ = v => {
    if (!seatMv_ || v.status === "취소됨" || v.date < seatMv_.date) return "";
    const oldC = codeOnBase_(currentUser.branch, seatMv_.fromBase, v.date);
    const newC = codeOnBase_(currentUser.branch, seatMv_.toBase, v.date);
    if (!oldC || !newC || oldC === newC || String(v.dia || "").trim() !== oldC) return "";
    return `⚠️ 자리가 바뀌어 이날 교번은 ${newC}예요 (신청 ${oldC})` + (v.confirmedBy || v.recordedBy ? " · 운용에 수정을 요청해 주세요" : " · 수정이나 취소해 주세요");
  };
  // 접었다 펴는 칸 - 휴충당 신청현황 / 관심 날짜 (처음엔 접혀 있어요)
  const [showHyu, setShowHyu] = useState(false);
  const [showWatch, setShowWatch] = useState(false);
  const [watchInfo, setWatchInfo] = useState([]); // [{date, remain}]
  useEffect(() => {
    const dates = getMyWatches_(currentUser).slice(0, 10);
    if (!dates.length) return;
    setWatchInfo(dates.map(d => ({
      date: d,
      remain: null
    })));
    waitForFirestore().then(() => Promise.all(dates.map(d => VacFacade.getByRange(addDaysStr_(d, -1), d, currentUser.branch).then(recs => {
      const act = x => (recs || []).filter(v => v.date === x && v.branch === currentUser.branch && v.status !== "취소됨");
      const dayAct = act(d);
      if (dayAct.some(v => v.employeeId === currentUser.id)) return {
        date: d,
        done: true
      };
      const capacity = gyeongsanCapacity(currentUser.branch, d, dayAct, holidaySet, act(addDaysStr_(d, -1)));
      return {
        date: d,
        remain: capacity - dayAct.filter(v => isCapacityType(v.vacationType)).length
      };
    }).catch(() => ({
      date: d,
      remain: null
    }))))).then(res => {
      const doneDates = res.filter(r => r.done).map(r => r.date);
      if (doneDates.length) {
        doneDates.forEach(d => window.WatchAPI && window.WatchAPI.remove(currentUser.branch, d, currentUser.id).catch(() => {}));
        setMyWatches_(currentUser, getMyWatches_(currentUser).filter(d => !doneDates.includes(d)));
        if (onWatchChange) onWatchChange();
      }
      setWatchInfo(res.filter(r => !r.done));
    });
  }, []);
  const removeWatch_ = dateStr => {
    if (!confirm(`${dateStr} 관심 등록을 해제할까요?`)) return;
    const done = () => {
      setMyWatches_(currentUser, getMyWatches_(currentUser).filter(d => d !== dateStr));
      setWatchInfo(prev => prev.filter(r => r.date !== dateStr));
      if (onWatchChange) onWatchChange();
    };
    (window.WatchAPI ? window.WatchAPI.remove(currentUser.branch, dateStr, currentUser.id) : Promise.resolve()).then(done).catch(err => alert("해제 실패: " + (err && err.message ? err.message : err)));
  };
  const [yearStats, setYearStats] = useState([]); // 올해 종류별 보장휴가 사용 개수
  const [hyuchungdangList, setHyuchungdangList] = useState([]); // 내가 신청한 휴충당 목록 (경산 전용, 신청중+취소됨 둘 다)
  const [hyuchungdangConfirmedCount, setHyuchungdangConfirmedCount] = useState(0); // 올해 확정 휴충당 개수
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState(null); // 휴가종류 수정 중인 기록 id
  const [editType, setEditType] = useState("");
  const [editDia, setEditDia] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  // 교번틀 드롭다운용 - 본인 소속의 교번 코드 목록 (오타 방지)
  const myTeamKey = REVERSE_TEAM_MAP[currentUser.branch];
  const myOrder = GYOBUN_ORDER[myTeamKey] || [];
  const branchEmployees = (employees || []).filter(e => e.branch === currentUser.branch);
  const templateCodes = myOrder.filter(c => branchEmployees.some(e => e.code === c));
  const otherCodes = [...new Set(branchEmployees.map(e => e.code))].filter(c => !templateCodes.includes(c));
  const branchCodes = [...templateCodes, ...otherCodes];
  const load = () => {
    setLoading(true);
    const today = todayStr();
    const currentYear = today.slice(0, 4);
    // 실제로 쓰는 범위는 "올해 1월 1일부터"뿐이라(작년 이전 데이터는 이 화면에서 안 씀),
    // 그만큼만 좁혀서 읽어와요. 미래 신청도 보여줘야 해서 위쪽은 넉넉하게 내년 말까지 열어둬요.
    const fromDate = `${currentYear}-01-01`;
    const toDate = `${parseInt(currentYear, 10) + 1}-12-31`;
    const dayBeforeThisYear = `${parseInt(currentYear, 10) - 1}-12-31`;
    // 지난 기록(1/1~어제)은 하루 한 번만 읽고 저장, 오늘 이후는 매번 새로 - 방금 신청한 건 항상 바로 보여요
    const yesterday = addDaysStr_(today, -1);
    const pastKey = `${MY_PAST_CACHE_PREFIX}${currentUser.branch}_${currentUser.id}${window.APP_STORAGE_SUFFIX || ""}`;
    const loadPast = () => {
      if (yesterday < fromDate) return Promise.resolve([]);
      let c = null;
      try {
        c = JSON.parse(localStorage.getItem(pastKey) || "null");
      } catch (_) {}
      const valid = c && c.from === fromDate && c.name === currentUser.name && Array.isArray(c.records);
      if (valid && c.day === today) return Promise.resolve(c.records);
      // 📉 이미 읽어 둔 날짜는 다시 안 읽고, 그 뒤 새로 생긴 날짜만 이어서 읽어요 (일주일에 한 번은 전체 새로)
      const needFull = !valid || !c.upTo || !c.fullAt || diffDays_(c.fullAt, today) >= 7;
      const from = needFull ? fromDate : addDaysStr_(c.upTo, 1);
      const save = records => {
        try {
          localStorage.setItem(pastKey, JSON.stringify({
            day: today,
            from: fromDate,
            name: currentUser.name,
            upTo: yesterday,
            fullAt: needFull ? today : c.fullAt,
            records
          }));
        } catch (_) {}
        return records;
      };
      if (!needFull && from > yesterday) return Promise.resolve(save(c.records));
      return VacFacade.getMineByRange(currentUser.id, currentUser.branch, from, yesterday, currentUser.name).then(recs => {
        // 지난 기록은 "올해 사용 개수"에만 쓰여서 필요한 칸만 저장해요
        const slim = (recs || []).map(v => ({
          date: v.date,
          vacationType: v.vacationType,
          status: v.status
        }));
        return save(needFull ? slim : [...c.records.filter(x => x.date < from), ...slim]);
      });
    };
    // 📉 오늘~이번 달 말은 달력이 방금(5분 안) 읽어 둔 자료를 같이 쓰고, 다음 달부터만 읽어요
        const loadFuture = () => {
          const ym = today.slice(0, 7);
          const mc = getMonthCache && getMonthCache(ym);
          if (!mc || Date.now() - mc.at > 5 * 60 * 1000) return VacFacade.getMineByRange(currentUser.id, currentUser.branch, today, toDate, currentUser.name);
          const monthEnd = `${ym}-${pad2(new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate())}`;
          const prevIds = previousIdsOf_(currentUser.name, currentUser.branch, currentUser.id);
          const mine = [];
          Object.keys(mc.map || {}).forEach(dt => {
            if (dt >= today && dt <= monthEnd) (mc.map[dt] || []).forEach(r => {
              if (r.branch && r.branch !== currentUser.branch) return;
              if (r.employeeId === currentUser.id && (!r.name || r.name === currentUser.name) || prevIds.includes(r.employeeId) && r.name === currentUser.name) mine.push(r);
            });
          });
          return VacFacade.getMineByRange(currentUser.id, currentUser.branch, addDaysStr_(monthEnd, 1), toDate, currentUser.name).then(rest => [...mine, ...(rest || [])]);
        };
        waitForFirestore().then(() => Promise.all([Promise.all([loadPast(), loadFuture()]).then(([a, b]) => [...a, ...b]), currentUser.branch === "경산" ? window.HyuchungdangAPI.listMineFrom(currentUser.id, dayBeforeThisYear) : Promise.resolve([])])).then(([records, hyuchungdangRecords]) => {
      const upcoming = records.filter(v => v.date >= today && isCapacityType(v.vacationType)).sort((a, b) => a.date.localeCompare(b.date));
      setList(upcoming);

      // 오늘 이후 신청 내역만 (신청중/취소됨 둘 다 - 취소된 건 취소선으로 계속 보여줌)
      setHyuchungdangList((hyuchungdangRecords || []).filter(r => r.date >= today).sort((a, b) => a.date.localeCompare(b.date)));

      // 올해 확정(충당교번+확인까지 마친) 휴충당 개수
      const confirmedCount = (hyuchungdangRecords || []).filter(r => r.date.startsWith(currentYear) && r.status !== "취소됨" && r.confirmedBy).length;
      setHyuchungdangConfirmedCount(confirmedCount);

      // 올해(1월 1일부터) 보장휴가만, 취소되지 않은 것만 종류별로 집계
      // 단, 연차비/분지비/장재비는 야간근무 시 다음날에 같이 기록되는 것일 뿐 실제 사용 개수는 아니라서 집계에서 제외해요
      const NIGHT_SHIFT_COMPANION_TYPES = ["연차비", "분지비", "장재비"];
      const counts = {};
      records.filter(v => v.date.startsWith(currentYear) && v.status !== "취소됨" && isCapacityType(v.vacationType) && !NIGHT_SHIFT_COMPANION_TYPES.includes(v.vacationType)).forEach(v => {
        counts[v.vacationType] = (counts[v.vacationType] || 0) + 1;
      });
      const stats = CAPACITY_TYPES.filter(t => counts[t]).map(t => ({
        type: t,
        count: counts[t]
      }));
      setYearStats(stats);
    }).catch(err => alert("불러오기 실패: " + (err && err.message ? err.message : err))).finally(() => setLoading(false));
  };
  useEffect(() => {
    load();
  }, []);
  const handleCancelMyHyuchungdang = reqId => {
    if (!confirm("휴충당 신청을 취소할까요?")) return;
    window.HyuchungdangAPI.cancel(reqId).then(() => {
      setHyuchungdangList(prev => prev.map(r => r.id === reqId ? {
        ...r,
        status: "취소됨"
      } : r));
    }).catch(err => alert("취소 실패: " + (err && err.message ? err.message : err)));
  };
  const handleCancelMine = record => {
    const check = checkSelfCancelAllowed(currentUser.branch, record);
    if (!check.ok) {
      alert(cancelBlockedMessage_(check.reason));
      return;
    }
    if (!confirm(`${record.date} ${record.vacationType} 기록을 취소할까요?`)) return;
    if (record && record.hyuLinkId) window.HyuchungdangAPI.remove(record.hyuLinkId).catch(() => {}); // 🔗 연결된 휴충당도 같이 지워요
    VacFacade.cancel(record.branch, record.date, record.id).then(() => {
      setList(prev => prev.map(v => v.id === record.id ? {
        ...v,
        status: "취소됨"
      } : v));
      // 취소로 순번에 구멍이 생기니, 같은 날짜의 남은 보장휴가 기록들 순번을 다시 매겨요
      if (isCapacityType(record.vacationType)) {
        renumberDayPriorities_(record.date, record.branch);
      }
      // 야간/비번 짝이 있으면 반대쪽도 같이 취소 (이 목록에 있으면 화면도 같이 갱신)
      cancelNightPairIfAny(record, pairRecord => {
        setList(prev => prev.some(v => v.id === pairRecord.id) ? prev.map(v => v.id === pairRecord.id ? {
          ...v,
          status: "취소됨"
        } : v) : prev);
        // 짝(주로 야간 쪽) 날짜도 순번에 구멍이 생기니 같이 정리해요
        if (isCapacityType(pairRecord.vacationType)) {
          renumberDayPriorities_(pairRecord.date, pairRecord.branch);
        }
      });
    });
  };
  const handleStartEdit = record => {
    // 비번(연차비 등)은 야간 신청에 딸려 자동 생성된 기록이라, 직접 수정하게 두면 야간 쪽과 어긋날 수 있어요.
    // 야간 쪽을 수정하면 비번도 자동으로 같이 맞춰지니, 여기서는 야간 기록을 수정해달라고 안내해요.
    if (NIGHT_COMPANION_TYPES_REVERSE[record.vacationType]) {
      alert("이 기록은 야간 신청에 따라 자동 등록된 비번이에요. 전날 야간 기록을 수정하면 이 비번도 같이 바뀌어요.");
      return;
    }
    setEditingId(record.id);
    setEditType(record.vacationType);
    setEditDia(record.dia || "");
  };
  const handleSaveTypeEdit = record => {
    const trimmedDia = editDia.trim();
    if (editType === record.vacationType && trimmedDia === (record.dia || "")) {
      setEditingId(null);
      return;
    }
    setEditSaving(true);
    const branch = record.branch;
    const hs = holidaySet || new Set();
    const activeOthers = (list, excludeId) => (list || []).filter(v => v.branch === branch && v.status !== "취소됨" && v.id !== excludeId);
    // 보장인원 미포함 → 포함 종류로 바꾸면 그날 자리를 하나 더 차지하게 되니 정원을 확인해요
    // (신청할 때와 같은 기준 - 수정으로 정원을 넘기는 우회를 막아요)
    const checkCapacity = pairRecord => {
      const edited = {
        ...record,
        vacationType: editType,
        dia: trimmedDia
      };
      const checks = [];
      if (!isCapacityType(record.vacationType) && isCapacityType(editType)) {
        checks.push(Promise.all([VacFacade.getByDate(record.date, branch), VacFacade.getByDate(shiftDateStr_(record.date, -1), branch)]).then(([dayRecs, prevRecs]) => {
          const others = activeOthers(dayRecs, record.id);
          const cnt = others.filter(v => isCapacityType(v.vacationType)).length;
          const cap = gyeongsanCapacity(branch, record.date, [...others, edited], hs, activeOthers(prevRecs));
          if (cnt >= cap) throw new Error(`${record.date}은 보장인원(${cap}명)이 다 차서 ${editType}(으)로 바꿀 수 없어요.`);
        }));
      }
      // 야간 짝 비번도 미포함 → 포함 종류로 바뀌면(예: 청휴비 → 연차비) 다음날 정원도 확인해요
      const newCompanionType = NIGHT_COMPANION_TYPE_MAP[editType];
      const stillNight = newCompanionType && isNightShiftCode(trimmedDia, branch);
      if (pairRecord && stillNight && !isCapacityType(pairRecord.vacationType) && isCapacityType(newCompanionType)) {
        checks.push(Promise.all([VacFacade.getByDate(pairRecord.date, branch), VacFacade.getByDate(record.date, branch)]).then(([nextRecs, dayRecs]) => {
          const others = activeOthers(nextRecs, pairRecord.id);
          const cnt = others.filter(v => isCapacityType(v.vacationType)).length;
          const prevWithEdited = [...activeOthers(dayRecs, record.id), edited];
          const cap = gyeongsanCapacity(branch, pairRecord.date, [...others, {
            ...pairRecord,
            vacationType: newCompanionType,
            dia: nightDiaToOffDutyDia(trimmedDia)
          }], hs, prevWithEdited);
          if (cnt >= cap) throw new Error(`다음날(${pairRecord.date}) 비번 자리가 다 차서(보장인원 ${cap}명) ${editType}(으)로 바꿀 수 없어요.`);
        }));
      }
      return Promise.all(checks).then(() => pairRecord);
    };
    // 보장인원 포함 ↔ 미포함이 바뀌면 그날 순번을 다시 정리해요.
    // (미포함으로 바뀐 기록은 순번을 비워서, 순번이 1번부터 빠짐없이 이어지게)
    const capChanged = isCapacityType(record.vacationType) !== isCapacityType(editType);
    findNightPair(record).then(checkCapacity).then(pairRecord => VacFacade.update(record.branch, record.date, record.id, {
      vacationType: editType,
      dia: trimmedDia,
      ...(capChanged && !isCapacityType(editType) ? {
        priority: null
      } : {})
    }).then(() => {
      if (capChanged) renumberDayPriorities_(record.date, record.branch);
      if (pairRecord && isCapacityType(pairRecord.vacationType) !== isCapacityType(NIGHT_COMPANION_TYPE_MAP[editType] || "")) {
        // 짝 비번의 종류도 바뀌니 다음날도 정리 (짝 갱신이 끝난 뒤 실행되도록 살짝 늦춰요)
        setTimeout(() => renumberDayPriorities_(pairRecord.date, pairRecord.branch), 1500);
      }
      return pairRecord;
    })).then(pairRecord => {
      setList(prev => prev.map(v => v.id === record.id ? {
        ...v,
        vacationType: editType,
        dia: trimmedDia
      } : v));
      setEditingId(null);
      if (!pairRecord) return null;
      // 원래 야간이라 짝 비번이 있었는데, 수정 후에도 여전히 야간이면 짝도 새 값에 맞게 갱신하고,
      // 더 이상 야간이 아니게 바뀌었으면(비야간 DIA로 바꿈) 짝 비번은 더 이상 유효하지 않으니 취소해요.
      const newCompanionType = NIGHT_COMPANION_TYPE_MAP[editType];
      const stillNight = newCompanionType && isNightShiftCode(trimmedDia, record.branch);
      if (stillNight) {
        const newCompanionDia = nightDiaToOffDutyDia(trimmedDia);
        return VacFacade.update(pairRecord.branch, pairRecord.date, pairRecord.id, {
          vacationType: newCompanionType,
          dia: newCompanionDia
        }).then(() => {
          setList(prev => prev.map(v => v.id === pairRecord.id ? {
            ...v,
            vacationType: newCompanionType,
            dia: newCompanionDia
          } : v));
        });
      }
      return VacFacade.cancel(pairRecord.branch, pairRecord.date, pairRecord.id).then(() => {
        setList(prev => prev.some(v => v.id === pairRecord.id) ? prev.map(v => v.id === pairRecord.id ? {
          ...v,
          status: "취소됨"
        } : v) : prev);
        alert("수정하신 내용은 더 이상 야간 근무가 아니라서, 다음날 자동 등록됐던 비번은 취소했어요.");
      });
    }).catch(err => alert("수정 실패: " + (err && err.message ? err.message : err))).finally(() => setEditSaving(false));
  };
  const currentYear = todayStr().slice(0, 4);
  return /*#__PURE__*/React.createElement("div", {
    style: modal.overlay,
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.sheet,
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.dateTitle
  }, currentUser.name, "님의 예정된 휴가"), !loading && /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#f8f9fb",
      borderRadius: "10px",
      padding: "10px 14px",
      marginBottom: "16px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "12px",
      fontWeight: 600,
      color: "#888",
      marginBottom: "6px"
    }
  }, currentYear, "년 보장휴가 사용 현황"), yearStats.length === 0 ? /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      color: "#aaa"
    }
  }, "올해 사용한 보장휴가가 없어요") : /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "14px",
      fontWeight: 700,
      color: "#1b3a5c"
    }
  }, yearStats.map(s => `${s.type} ${s.count}`).join(" · "))), !loading && currentUser.branch === "경산" && hyuchungdangList.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#fff7e6",
      border: "1px solid #f5cf7a",
      borderRadius: "10px",
      padding: "10px 14px",
      marginBottom: "16px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      marginBottom: showHyu ? "6px" : 0,
      cursor: "pointer"
    },
    onClick: () => setShowHyu(v => !v)
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "14px",
      fontWeight: 800,
      color: "#854F0B"
    }
  }, showHyu ? "▼ " : "▶ ", "🔁 휴충당 신청현황 ", hyuchungdangList.length, "건"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "12px",
      color: "#888"
    }
  }, "올해 확정 휴충당 ", /*#__PURE__*/React.createElement("strong", {
    style: {
      color: "#e08a20"
    }
  }, hyuchungdangConfirmedCount, "건"), showHyu ? "" : " · 눌러서 보기")), showHyu && hyuchungdangList.map(r => {
    const cancelled = r.status === "취소됨";
    const confirmed = !cancelled && r.confirmedBy && r.substituteDia;
    return /*#__PURE__*/React.createElement("div", {
      key: r.id,
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        fontSize: "13px",
        padding: "3px 0",
        opacity: cancelled ? 0.5 : 1,
        textDecoration: cancelled ? "line-through" : "none"
      }
    }, /*#__PURE__*/React.createElement("span", null, r.date, " (", weekdayShort(r.date), ")", confirmed ? /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#1caa5c",
        fontWeight: 700
      }
    }, " ", "· ", r.originalDia, "→", r.substituteDia, "충당 확정") : r.originalDia && /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#1b3a5c",
        fontWeight: 700
      }
    }, " · ", r.originalDia)), !cancelled && !confirmed && /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#e02020",
        textDecoration: "underline",
        cursor: "pointer",
        fontSize: "12px"
      },
      onClick: () => handleCancelMyHyuchungdang(r.id)
    }, "취소"));
  })), !loading && watchInfo.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#F2FBF7",
      border: "1px solid #9FE1CB",
      borderRadius: "10px",
      padding: "10px 14px",
      marginBottom: "16px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      alignItems: "center",
      gap: "6px",
      cursor: "pointer"
    },
    onClick: () => setShowWatch(v => !v)
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "14px",
      fontWeight: 800,
      color: "#085041",
      flex: 1
    }
  }, showWatch ? "▼ " : "▶ ", "🔔 관심 날짜 ", watchInfo.length, "건"), watchInfo.some(r => r.remain > 0) && /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: "12px",
      fontWeight: 800,
      color: "#fff",
      background: "#1D9E75",
      borderRadius: "999px",
      padding: "2px 8px"
    }
  }, "자리 있음 ", watchInfo.filter(r => r.remain > 0).length), !showWatch && /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: "12px",
      color: "#0F6E56"
    }
  }, "눌러서 보기")), showWatch && watchInfo.map(r => {
    const open = r.remain > 0;
    return /*#__PURE__*/React.createElement("div", {
      key: r.date,
      style: {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        padding: "8px 0",
        borderTop: "1px solid #d7efe5",
        marginTop: "6px"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "14px",
        fontWeight: 800,
        color: "#1b3a5c",
        minWidth: "80px"
      }
    }, r.date.slice(5).replace("-", "/"), " (", weekdayShort(r.date), ")"), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "12px",
        fontWeight: 700,
        flex: 1,
        color: r.remain == null ? "#888" : open ? "#0F6E56" : "#c62828"
      }
    }, r.remain == null ? "확인 중..." : open ? `여유 ${r.remain}명 · 신청 가능!` : "여유 0명 · 대기 중"), open && onGoDate && /*#__PURE__*/React.createElement("button", {
      style: {
        fontSize: "13px",
        color: "#fff",
        background: "#1b3a5c",
        border: "none",
        borderRadius: "8px",
        padding: "4px 10px",
        cursor: "pointer"
      },
      onClick: () => onGoDate(r.date)
    }, "신청"), /*#__PURE__*/React.createElement("button", {
      style: {
        fontSize: "13px",
        color: "#c62828",
        background: "#fff",
        border: "1px solid #f0b4b4",
        borderRadius: "8px",
        padding: "4px 10px",
        cursor: "pointer"
      },
      onClick: () => removeWatch_(r.date)
    }, "해제"));
  }), showWatch && /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "11px",
      color: "#6b7280",
      marginTop: "4px"
    }
  }, "자리가 나면 관심 등록한 모두에게 동시에 알려요 · 먼저 신청한 분이 가져가요")), /*#__PURE__*/React.createElement("div", {
    style: modal.countText
  }, "오늘부터 이후 신청 내역이에요"), loading && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "불러오는 중..."), !loading && list.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "예정된 휴가가 없어요"), !loading && list.map(v => {
    const cancelled = v.status === "취소됨";
    return /*#__PURE__*/React.createElement("div", {
      key: v.id,
      style: {
        ...modal.card,
        flexDirection: "column",
        alignItems: "stretch",
        ...(cancelled ? modal.cancelledCard : {})
      }
    }, seatWarn_(v) && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        fontWeight: 700,
        color: "#b45309",
        background: "#FAEEDA",
        borderRadius: "8px",
        padding: "4px 8px",
        marginBottom: "6px"
      }
    }, seatWarn_(v)), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: modal.name
    }, v.date, " (", weekdayShort(v.date), ")"), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: modal.dia
    }, v.dia), !cancelled && !v.confirmedBy && !v.recordedBy && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("button", {
      style: {
        ...modal.smallCancelBtn,
        color: "#1b3a5c"
      },
      onClick: () => handleStartEdit(v)
    }, "수정"), (() => {
      const cancelOk = checkSelfCancelAllowed(currentUser.branch, v).ok;
      return /*#__PURE__*/React.createElement("button", {
        style: {
          ...modal.smallCancelBtn,
          ...(cancelOk ? {} : CANCEL_BLOCKED_STYLE_)
        },
        onClick: () => handleCancelMine(v)
      }, cancelOk ? "취소" : "취소불가");
    })()))), editingId === v.id ? /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        flexDirection: "column",
        gap: "6px",
        marginTop: "8px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: "6px",
        alignItems: "center"
      }
    }, /*#__PURE__*/React.createElement("select", {
      style: {
        ...styles.select,
        flex: 1.4,
        marginBottom: 0
      },
      value: editType,
      onChange: e => setEditType(e.target.value)
    }, /*#__PURE__*/React.createElement("optgroup", {
      label: "🟢 보장인원 포함"
    }, CAPACITY_TYPES.map(t => /*#__PURE__*/React.createElement("option", {
      key: t,
      value: t
    }, t))), /*#__PURE__*/React.createElement("optgroup", {
      label: "⚪ 보장인원 미포함"
    }, /*#__PURE__*/React.createElement("option", {
      value: "청휴"
    }, "청휴"))), /*#__PURE__*/React.createElement("select", {
      style: {
        ...styles.select,
        flex: 1,
        marginBottom: 0
      },
      value: editDia,
      onChange: e => setEditDia(e.target.value)
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "교번 선택"), editDia && !branchCodes.includes(editDia) && /*#__PURE__*/React.createElement("option", {
      value: editDia
    }, editDia, " (기존값)"), branchCodes.map(c => /*#__PURE__*/React.createElement("option", {
      key: c,
      value: c
    }, c)))), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: "6px",
        justifyContent: "flex-end"
      }
    }, /*#__PURE__*/React.createElement("button", {
      style: adminStyles.approveBtn,
      disabled: editSaving,
      onClick: () => handleSaveTypeEdit(v)
    }, "저장"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...modal.smallCancelBtn,
        margin: 0
      },
      onClick: () => setEditingId(null)
    }, "취소"))) : /*#__PURE__*/React.createElement("div", {
      style: modal.typeRow
    }, TYPE_ICON[v.vacationType] || "📌", " ", v.vacationType, v.confirmedBy ? ` · ✅${v.confirmedBy} 확인` : " · 확인 대기중"), !cancelled && v.confirmedBy && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        color: "#1a1a1a",
        marginTop: "4px"
      }
    }, "확인완료 · 취소는 관리자에게 문의해주세요"));
  }), onChangePin && /*#__PURE__*/React.createElement(PinChangeBox, {
    onChangePin: onChangePin
  }), onChangePin && currentUser && currentUser.pin && /*#__PURE__*/React.createElement(BioToggleBox, {
    auth: currentUser
  }), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: onClose
  }, "닫기")));
}

/* ------------------------------------------------------------------ */
/* 명절 연휴 추첨 - 응모 패널 (경산 기관사 전용)                          */
/* ------------------------------------------------------------------ */
function LotteryApplyPanel({
  currentUser,
  onClose,
  employees,
  holidaySet
}) {
  const [events, setEvents] = useState([]);
  const [myEntries, setMyEntries] = useState([]);
  const [entryCountByDate, setEntryCountByDate] = useState({}); // "eventId_date" -> 응모자 수
  const [loading, setLoading] = useState(true);
  const [formState, setFormState] = useState({}); // { [date]: { type, dia } }
  const [saving, setSaving] = useState(false);

  // 본인 교번틀 기준으로 그 날짜의 실제 교번을 계산 (자기 휴가 신청 폼과 동일한 방식)
  // 이름+소속 우선, ID는 보조로 찾아요 (본인 신청 폼과 동일한 방식 - 위 주석 참고)
  const myEmp = (employees || []).find(e => e.name === currentUser.name && e.branch === currentUser.branch) || (employees || []).find(e => e.id === currentUser.id);
  const myBaseCode = myEmp ? myEmp.baseCode : "";
  const myTeamKey = REVERSE_TEAM_MAP[currentUser.branch];
  const myOrder = GYOBUN_ORDER[myTeamKey] || [];

  // DIA 드롭다운용 - 소속 교번틀 코드 목록 (자유입력으로 인한 오타/이상값 방지)
  const branchEmployeesForDia = (employees || []).filter(e => e.branch === currentUser.branch);
  const templateCodesForDia = myOrder.filter(c => branchEmployeesForDia.some(e => e.code === c));
  const otherCodesForDia = [...new Set(branchEmployeesForDia.map(e => e.code))].filter(c => !templateCodesForDia.includes(c));
  const branchCodesForDia = [...templateCodesForDia, ...otherCodesForDia];
  const codeForDate = dateStr => {
    if (!BASE_DATE || !myOrder.length) return "";
    // 교번 변경 예약이 있으면 그 날짜에 앉아 있는 자리의 교번으로 계산
    const bc = baseCodeForPersonOnDate_(employees, currentUser.name, currentUser.branch, dateStr, myBaseCode);
    if (!bc) return "";
    const offset = diffDays_(BASE_DATE, dateStr);
    return shiftCodeByDays_(myOrder, bc, offset);
  };
  const load = () => {
    setLoading(true);
    waitForFirestore().then(() => Promise.all([loadCachedList(LOTTERY_EVENTS_CACHE_KEY, LOTTERY_EVENTS_CACHE_TTL_MS, () => window.LotteryAPI.listEvents()), window.LotteryAPI.listMyEntries(currentUser.id)])).then(([eventList, entryList]) => {
      const ksEvents = (eventList || []).filter(e => e.branch === currentUser.branch);
      setEvents(ksEvents);
      setMyEntries(entryList || []);
      return Promise.all(ksEvents.map(e => window.LotteryAPI.listEntriesForEvent(e.id)));
    }).then(entryLists => {
      const counts = {};
      (entryLists || []).forEach(list => {
        (list || []).forEach(en => {
          const key = `${en.eventId}_${en.date}`;
          counts[key] = (counts[key] || 0) + 1;
        });
      });
      setEntryCountByDate(counts);
    }).catch(err => alert("불러오기 실패: " + (err && err.message ? err.message : err))).finally(() => setLoading(false));
  };
  useEffect(() => {
    load();
  }, []);
  const today = todayStr();
  const openEvents = events.filter(e => e.applyStart <= today && today <= e.applyEnd && e.status === "응모중");
  const upcomingEvents = events.filter(e => e.applyStart > today && e.status === "응모중");
  const pastEvents = events.filter(e => !openEvents.includes(e) && !upcomingEvents.includes(e));
  const entryFor = (eventId, date) => myEntries.find(en => en.eventId === eventId && en.date === date);
  const handleApply = (event, date) => {
    const state = formState[date] || {};
    if (!state.type) {
      alert("휴가 종류를 선택해주세요");
      return;
    }
    const dia = normalizeSInput_(currentUser.branch, date, state.dia && state.dia.trim() || codeForDate(date), holidaySet);
    if (!dia) {
      alert("DIA를 입력해주세요");
      return;
    }
    // 🆕 야간은 따로 당첨되면 쓸 수 없어서, 다음날이 같은 명절 기간이면 연계 응모만 받아요
    const dates_ = (event.dates || []).map(d => d.date);
    const idx_ = dates_.indexOf(date);
    const nextInEvent = idx_ >= 0 && idx_ < dates_.length - 1 ? dates_[idx_ + 1] : null;
    const prevInEvent = idx_ > 0 ? dates_[idx_ - 1] : null;
    if (nextInEvent && isNightShiftCode(dia, currentUser.branch)) {
      // 🌙 야간은 다음날 비번까지 자동으로 묶어서 연계 응모해요 (이틀 모두 당첨돼야 확정)
      const nextType = NIGHT_COMPANION_TYPE_MAP[state.type] || state.type;
      const nextDia = nightDiaToOffDutyDia(dia);
      if (entryFor(event.id, nextInEvent)) {
        alert(`${dia}는 야간이라 다음날(${nextInEvent})과 연계해서 응모돼요.\n다음날에 이미 응모한 내역이 있어서, 그 응모를 먼저 취소한 뒤 다시 응모해주세요.`);
        return;
      }
      if (!confirm(`🌙 ${dia}는 야간이라 다음날 비번까지 연계해서 응모돼요.\n\n· ${date} ${dia} ${state.type}\n· ${nextInEvent} ${nextDia} ${nextType}\n\n이틀 모두 당첨돼야 확정되고, 하나만 당첨되지는 않아요.\n이대로 응모할까요?`)) return;
      handleApplyLinked(event, date, nextInEvent, {
        dia,
        nextType,
        nextDia
      });
      return;
    }
    // 🆕 명절 마지막 날 야간도 응모 불가 - 당첨되면 명절 다음날 비번을 선점하게 돼요
    if (idx_ >= 0 && !nextInEvent && isNightShiftCode(dia, currentUser.branch)) {
      alert(`명절 마지막 날(${date}) 야간(${dia})은 응모할 수 없어요.\n당첨되면 명절 다음날 비번까지 먼저 잡게 되어, 다른 사람과 공평하지 않아서예요.`);
      return;
    }
    // 🆕 명절 첫날 비번은 응모 불가 - 전날 야간을 일반 휴가로 먼저 잡아둬야만 생기는 경우라 공정하지 않아요
    if (idx_ === 0 && String(dia).trim().endsWith("~")) {
      alert(`명절 첫날(${date}) 비번(${dia})은 응모할 수 없어요.\n전날 야간 휴가를 먼저 잡아야만 생기는 경우라, 다른 사람과 공평하지 않아서예요.`);
      return;
    }
    if (prevInEvent && String(dia).trim().endsWith("~")) {
      alert(`${dia}는 비번이라 전날(${prevInEvent}) 야간과 연계해서만 응모할 수 있어요.\n전날 칸에서 야간 교번을 고르고 "🌙 다음날과 연계된 야간 신청"으로 응모해주세요.`);
      return;
    }
    const entryId = `${event.id}_${currentUser.id}_${date}`;
    setSaving(true);
    window.LotteryAPI.apply(entryId, {
      eventId: event.id,
      employeeId: currentUser.id,
      name: currentUser.name,
      branch: currentUser.branch,
      date,
      vacationType: state.type,
      dia
    }).then(() => load()).catch(err => alert("응모 실패: " + (err && err.message ? err.message : err))).finally(() => setSaving(false));
  };

  // 야간(2일 연계) 응모 - 첫날+다음날을 하나로 묶어서 응모. 추첨 때 둘 다 당첨돼야 확정되고,
  // 하나만 당첨되는 경우는 없도록(둘 다 낙첨 처리) 관리자 패널에서 처리해요.
  const handleApplyLinked = (event, date, nextDate, ov) => {
    const state = {
      ...(formState[date] || {}),
      ...(ov || {})
    };
    if (!state.type) {
      alert("1일차 휴가 종류를 선택해주세요");
      return;
    }
    const dia = normalizeSInput_(currentUser.branch, date, state.dia && state.dia.trim() || codeForDate(date), holidaySet);
    if (!dia) {
      alert("1일차 DIA를 입력해주세요");
      return;
    }
    if (!state.nextType) {
      alert("2일차 휴가 종류를 선택해주세요");
      return;
    }
    const nextDia = normalizeSInput_(currentUser.branch, nextDate, state.nextDia && state.nextDia.trim() || codeForDate(nextDate), holidaySet);
    if (!nextDia) {
      alert("2일차 DIA를 입력해주세요");
      return;
    }
    const firstDate_ = ((event.dates || [])[0] || {}).date;
    if (date === firstDate_ && String(dia).trim().endsWith("~")) {
      alert(`명절 첫날(${date}) 비번(${dia})은 응모할 수 없어요.\n전날 야간 휴가를 먼저 잡아야만 생기는 경우라, 다른 사람과 공평하지 않아서예요.`);
      return;
    }
    const linkId = `${event.id}_${currentUser.id}_night_${date}`;
    const entryId1 = `${event.id}_${currentUser.id}_${date}`;
    const entryId2 = `${event.id}_${currentUser.id}_${nextDate}`;
    setSaving(true);
    Promise.all([window.LotteryAPI.apply(entryId1, {
      eventId: event.id,
      employeeId: currentUser.id,
      name: currentUser.name,
      branch: currentUser.branch,
      date,
      vacationType: state.type,
      dia,
      linkId
    }), window.LotteryAPI.apply(entryId2, {
      eventId: event.id,
      employeeId: currentUser.id,
      name: currentUser.name,
      branch: currentUser.branch,
      date: nextDate,
      vacationType: state.nextType,
      dia: nextDia,
      linkId
    })]).then(() => load()).catch(err => alert("응모 실패: " + (err && err.message ? err.message : err))).finally(() => setSaving(false));
  };
  const handleCancelApply = entry => {
    const isLinked = !!entry.linkId;
    if (!confirm(isLinked ? `${entry.date} 야간 연계 응모(2일 모두)를 취소할까요?` : `${entry.date} 응모를 취소할까요?`)) return;
    setSaving(true);
    const paired = isLinked ? myEntries.find(en => en.linkId === entry.linkId && en.id !== entry.id) : null;
    const tasks = [window.LotteryAPI.cancelApply(entry.id)];
    if (paired) tasks.push(window.LotteryAPI.cancelApply(paired.id));
    Promise.all(tasks).then(() => load()).catch(err => alert("취소 실패: " + (err && err.message ? err.message : err))).finally(() => setSaving(false));
  };
  return /*#__PURE__*/React.createElement("div", {
    style: modal.overlay,
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.sheet,
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.dateTitle
  }, "🎋 명절 연휴 추첨 응모"), /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      marginBottom: "16px"
    }
  }, "날짜별로 원하는 휴가 종류·DIA를 선택해서 응모해주세요. 자리보다 응모자가 많으면 추첨해요."), loading && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "불러오는 중..."), !loading && openEvents.length === 0 && upcomingEvents.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "지금 응모 가능한 명절 이벤트가 없어요"), !loading && upcomingEvents.length > 0 && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      fontWeight: 700,
      color: "#888",
      margin: "4px 0 8px"
    }
  }, "예정된 이벤트 (아직 응모 시작 전)"), upcomingEvents.map(event => /*#__PURE__*/React.createElement("div", {
    key: event.id,
    style: {
      ...modal.card,
      background: "#f2f2f2"
    }
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: modal.name
  }, event.year, "년 ", event.holidayName), /*#__PURE__*/React.createElement("div", {
    style: modal.typeRow
  }, event.applyStart, "부터 응모 가능 (대상: ", (event.dates || []).map(d => `${d.date}(${d.capacity}명)`).join(", "), ")"))))), !loading && openEvents.map(event => /*#__PURE__*/React.createElement("div", {
    key: event.id,
    style: {
      marginBottom: "20px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "15px",
      fontWeight: 700,
      color: "#1b3a5c",
      marginBottom: "4px"
    }
  }, event.year, "년 ", event.holidayName), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "12px",
      color: "#888",
      marginBottom: "10px"
    }
  }, "응모 기간: ", event.applyStart, " ~ ", event.applyEnd), (event.dates || []).map(dateInfo => {
    const date = dateInfo.date;
    const entry = entryFor(event.id, date);
    const nextDateInfo = (event.dates || []).find(d => diffDays_(date, d.date) === 1);
    const canLinkNight = !entry && !!nextDateInfo && !entryFor(event.id, nextDateInfo.date);
    // 따로 응모했지만 추첨 때 연계로 묶이는 내 응모 (야간 + 다음날 그 비번)
    const myImplicitIds = new Set(implicitLotteryPairs_(event, myEntries.filter(en => en.eventId === event.id && en.result === "대기중")).flatMap(p => [p.a.id, p.b.id]));
    const st = formState[date] || {};
    return /*#__PURE__*/React.createElement("div", {
      key: date,
      style: {
        ...modal.card,
        flexDirection: "column",
        alignItems: "stretch"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontWeight: 700,
        marginBottom: "6px"
      }
    }, date, " (", weekdayShort(date), ") · 정원 ", dateInfo.capacity, "명 · 응모 ", entryCountByDate[`${event.id}_${date}`] || 0, "명"), entry ? /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "13px"
      }
    }, entry.vacationType, " · ", entry.dia, (entry.linkId || myImplicitIds.has(entry.id)) && /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#7a4fd1",
        fontWeight: 700
      }
    }, entry.linkId ? " · 🌙연계(2일)" : " · 🌙연계(자동)"), !entry.linkId && myImplicitIds.has(entry.id) && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "11px",
        color: "#7a4fd1",
        marginTop: "2px"
      }
    }, "야간과 다음날 비번이라 연계로 추첨돼요 · 이틀 모두 당첨돼야 확정"), entry.result === "대기중" && /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#e08a20"
      }
    }, " · 응모완료(추첨 대기)"), entry.result === "당첨" && /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#1caa5c"
      }
    }, " · ✅당첨"), entry.result === "낙첨" && /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#e02020"
      }
    }, " · 낙첨")), entry.result === "대기중" && /*#__PURE__*/React.createElement("button", {
      style: modal.smallCancelBtn,
      disabled: saving,
      onClick: () => handleCancelApply(entry)
    }, "응모취소")) : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: "6px",
        alignItems: "center"
      }
    }, /*#__PURE__*/React.createElement("select", {
      style: {
        ...styles.select,
        flex: 1,
        marginBottom: 0
      },
      value: formState[date] && formState[date].type || "",
      onChange: e => setFormState(prev => ({
        ...prev,
        [date]: {
          ...prev[date],
          type: e.target.value
        }
      }))
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "휴가종류"), CAPACITY_TYPES.map(t => /*#__PURE__*/React.createElement("option", {
      key: t,
      value: t
    }, t))), /*#__PURE__*/React.createElement("select", {
      style: {
        ...styles.select,
        flex: "0 0 90px",
        marginBottom: 0
      },
      value: formState[date] && formState[date].dia !== undefined ? formState[date].dia : codeForDate(date),
      onChange: e => setFormState(prev => ({
        ...prev,
        [date]: {
          ...prev[date],
          dia: e.target.value
        }
      }))
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "교번 선택"), branchCodesForDia.map(c => /*#__PURE__*/React.createElement("option", {
      key: c,
      value: c
    }, withSLabel(currentUser.branch, date, c, holidaySet)))), !st.linkNext && /*#__PURE__*/React.createElement("button", {
      style: {
        ...adminStyles.approveBtn,
        flexShrink: 0
      },
      disabled: saving,
      onClick: () => handleApply(event, date)
    }, "응모")), canLinkNight && isNightShiftCode(String(st.dia !== undefined ? st.dia : codeForDate(date)).trim(), currentUser.branch) && /*#__PURE__*/React.createElement("div", {
      style: {
        marginTop: "8px",
        fontSize: "12px",
        color: "#7a4fd1",
        fontWeight: 600,
        lineHeight: 1.5
      }
    }, "🌙 야간은 다음날(", nextDateInfo.date, ") 비번(", nightDiaToOffDutyDia(String(st.dia !== undefined ? st.dia : codeForDate(date)).trim()), ")까지 자동으로 연계 응모돼요 · 이틀 모두 당첨돼야 확정")));
  }))), !loading && myEntries.some(en => pastEvents.some(e => e.id === en.eventId)) && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      fontWeight: 700,
      color: "#888",
      margin: "16px 0 8px"
    }
  }, "지난 응모 결과"), pastEvents.map(event => myEntries.filter(en => en.eventId === event.id).map(en => /*#__PURE__*/React.createElement("div", {
    key: en.id,
    style: modal.card
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: modal.name
  }, event.year, "년 ", event.holidayName, " · ", en.date), /*#__PURE__*/React.createElement("div", {
    style: modal.typeRow
  }, en.vacationType, " · ", en.dia, en.linkId && /*#__PURE__*/React.createElement("span", {
    style: {
      color: "#7a4fd1",
      fontWeight: 700
    }
  }, " · 🌙연계"))), /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      color: en.result === "당첨" ? "#1caa5c" : en.result === "낙첨" ? "#e02020" : "#888"
    }
  }, en.result))))), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: onClose
  }, "닫기")));
}

/* ------------------------------------------------------------------ */
/* 명절 연휴 추첨 - 관리자 패널 (경산 전용)                              */
/* 🆕 연계 체크 없이 따로 응모한 "야간 + 다음날 그 야간의 비번"을 찾아서 연계로 묶어줘요.          */
/*    같은 사람(번호 또는 이름), 1일차 야간 → 2일차 비번(~)이면 연계로 봐요. 추첨과 화면 표시에 같이 써요. */
function implicitLotteryPairs_(event, entries) {
  const pairs = [];
  const used = new Set((entries || []).filter(en => en.linkId).map(en => en.id));
  const eventDates = ((event && event.dates) || []).map(d => d.date);
  (entries || []).forEach(en => {
    if (en.linkId || used.has(en.id) || !isNightShiftCode(en.dia, event.branch)) return;
    const i = eventDates.indexOf(en.date);
    if (i < 0 || i >= eventDates.length - 1) return;
    const nextDate = eventDates[i + 1];
    const off = nightDiaToOffDutyDia(en.dia);
    const partner = entries.find(e2 => !e2.linkId && !used.has(e2.id) && e2.id !== en.id && (e2.employeeId === en.employeeId || e2.name && e2.name === en.name) && e2.date === nextDate && String(e2.dia || "").trim() === off);
    if (!partner) return;
    pairs.push({
      a: en,
      b: partner
    });
    used.add(en.id);
    used.add(partner.id);
  });
  return pairs;
}
/* ------------------------------------------------------------------ */
// 명절 추첨 이벤트의 마지막 대상 날짜 (지난 추첨 판단·1년 뒤 자동 정리 기준)
// 상단 밴드 바로가기 아이콘 (이미지 파일을 따로 올리지 않아도 되게 코드 안에 넣어뒀어요)
// 🆕 빨간 숫자 알림 (관리자 버튼 등)
const ALERT_BADGE_ = {
  position: "absolute",
  top: "-6px",
  right: "-6px",
  minWidth: "18px",
  height: "18px",
  padding: "0 5px",
  borderRadius: "999px",
  background: "#e02020",
  color: "#fff",
  fontSize: "11px",
  fontWeight: 800,
  lineHeight: "18px",
  textAlign: "center",
  boxSizing: "border-box"
};
const HEADER_ICON_BTN_ = {
  width: "52px",
  height: "46px",
  borderRadius: "9px",
  border: "none",
  background: "rgba(255,255,255,0.16)",
  color: "#fff",
  padding: 0,
  display: "inline-flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: "2px",
  flexShrink: 0,
  textDecoration: "none"
};
// 상단 버튼 안쪽 - 위에 아이콘, 아래에 작은 글씨
function headerBtnInner_(icon, label) {
  return [/*#__PURE__*/React.createElement("span", {
    key: "i",
    style: {
      fontSize: "18px",
      lineHeight: 1
    }
  }, icon), /*#__PURE__*/React.createElement("span", {
    key: "l",
    style: {
      fontSize: "11px",
      fontWeight: 700,
      lineHeight: 1.1,
      whiteSpace: "nowrap",
      letterSpacing: "-0.3px"
    }
  }, label)];
}
const BAND_ICON_SRC = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAABCGlDQ1BJQ0MgUHJvZmlsZQAAeJxjYGA8wQAELAYMDLl5JUVB7k4KEZFRCuwPGBiBEAwSk4sLGHADoKpv1yBqL+viUYcLcKakFicD6Q9ArFIEtBxopAiQLZIOYWuA2EkQtg2IXV5SUAJkB4DYRSFBzkB2CpCtkY7ETkJiJxcUgdT3ANk2uTmlyQh3M/Ck5oUGA2kOIJZhKGYIYnBncAL5H6IkfxEDg8VXBgbmCQixpJkMDNtbGRgkbiHEVBYwMPC3MDBsO48QQ4RJQWJRIliIBYiZ0tIYGD4tZ2DgjWRgEL7AwMAVDQsIHG5TALvNnSEfCNMZchhSgSKeDHkMyQx6QJYRgwGDIYMZAKbWPz9HbOBQAAAkhklEQVR42u2debRlVX3nP7+9z3SH917NRVVRBRQIRRUICCK0CggxOCxdqKnENGrS2ouVFu0VMq2kNau62u7MCYkEs6IJiVM0llMcMVEMjlFQRLAopBiLmqc33eGcs/f+9R/nvvnVRL0qSuNZ6677qt559579++3f9P0NWzj+S9avX282bdoUAB37z/VvuWVBp+heaIOsEWVN8GF5GdxpIYREY1UaEdpvkfkJZlGM6UuQZoxpGKQWQ2bRWDCpBSuoBURQA0F00ldJ9aZgxv7lBVxAgkIR0BzISzR3hFFHGPHosMPvz2FfCSOKbXmMEzEihbXRLmtlhxq2aJAtcT16YNPf33rgSGt+RsQ7nj9ev3693bRpkx/792t/5W1rnPPXG+Q6DXpZCGGRisYaG6gb/GKLnJ5hl9Uw81PMQII2Db5m8AmEWCmN4kUJRgmiBAFVRQUCiurM9eqkhQhgxFTvKhVTFKwarFqsA+vBFGDbiox4dLDAHywIu7rIti52b4BWQFxAVEqxZh+xuZfgv2KCfOmTH/nrLYeiwUlhwIYNG8zGjRsV0Je97O1pMs+/Korsm5VwbWSSNHcF3TiHfoucXgucU1d7RgNZnIpvGvJUycVR4CkpKbzDqeLU4/A4DQT1BMATCIRxSle7fyYDAEQFBIyCiGAQBMGIwSJYsURiiTDExpJKQiSGVCxxsKRdS9wKhN1dDU910K2jwrbc2CElDQmxiXEhz9WYu1C9o7Ofz9555205IBs2bJCNGzeGE86AyRx/3Y1ve4MKv2mMvVjU0Ck65APq5cwMu7ZpzOqmhEUJ3WagZUraoSAPJV315FpQUhHcayCgBASoftYeaVUUVHoPqiiCohik2vkywYDqt8IEj2ScPQKYnpIyUDEEg8WQSEQqMZmJyUxEJgkNH5O2wewpkUc7qltawT/WIh0yNk2zSjqD/4FB/vwTH373h56pNMgz2fU3/PLNV4qR/xdF0UsISrfTCfk81FzQZ8zz5os/O6XbhBFyRukyGrp0Q0mBx6mvVIz01IlMVSFT6SYTe3yM2tNUrgqIHm5p0+2FzvhcgyAqWDHEGBKJqRFTNyl9JqUvJKQjYB/L4b4hdQ+OhPSgSFarGYzgSv9Vxb/j0x+5/dvHKg1yrLv+tf/1re9UMb8f2TjJ867PYye6tm7iqxZTnJsynDkGtc1I6NDWkpyCUsOsqmMmwQ9HxNlvPDQDjv1SQLSSIoMhEkNGQoOYpqnRLxn93Yj0kYLy7n3Yze2QlJEmWWZLXxZ4fdenP/rX//dYpEGOlvivufHtp0N4bxTHLw+lo+Ny789IrHnxQtwlDQYHHAdDi0HfoaMFBY4wpkiEn9hLFIwIiUbUJaHf1lgodQYGE+wPRghfP4Dd5n3NJtbaCFeWX6TLTZ/61G1PHw0T5GiI/+ob377WwieSJFlTdruubXOrl/UJP7+YweWwl1GGfJu2FhTipmqPn/hLx0VNBFJiGiQMmBoLQ4OBHYL82wHMPcOahdjHaRaVZbnFi77uMx++bfORmGCPRPzXvf6t64yRO21kzy47Xdeuu0iuXyj5yxewc1HO9nCQ/WGUNgXOhIrwPzXEH9tJMr4mR6CrJW0t6UhJOc+Sru7DxiLFtpYxHXVxkiyREF69dt1l//rxj71/9/r16+3mzZv1qBmwYcMG8573vCfc8Ev/43yJ7Z02ilYWeeE7Az7S1y5l5KoG29JhdvtBRshxhJ8yoh+ZJ55ATkkn5ORpIF7dJBnIcE+NGmkFH8XxPIVXnbf20js/+bH379mwYYO5++679YgqSFVFRHj9629eVhi5y8bJeWXR8Z35wfrXLmb/JTE7ZYQhbZGL4z8X5WdqJ0GIMcyTGsvDAPO/77Cf2kdtv/gkS60ry4e96rWf+ejtO1UVkakug8wGKwCEeOnnoyS5vuh0XbvfReUvLGLfpRHbzTAj2v3Pt+sPJw6qRECf1Fnh+1n0fU+0aR+NkchFWRaVZf6luLzqlbCJ6fCFmab3zaZNm7yPF/9eFCfXuzx3naSM8pfPY8/zIraZIYZCBydHR/xj9X5Ex1xKPbJOPrXEACcwpB222QPsvkQoXjafdlpGLu+6JE6vL+Ov/d6mTZv82AafYQPG9P7r3njzZSLRPwaC5KGw+VVN2XddjaeTQUa0i4oc9foFOTZajX+2HMEr0VNS9Sng8OTWkyytkXUN5slcDCYYzIvWXnzlnR//yB3bJ9uD6RJgg+dWG0VpWTra58YyeG2DHdkoLS2qHX2MUY8GJYRwyJeGMOleP/Me7b1C6AFxp7CbJRUQO6o5T9dGOHh1ne65ifjCYSKbhtLdun79ejtDAtavX2/f8573hHMvufbGOEl+3RWF7/QFO/rqAbadmTOkbbzosa9bIUpikiQhimOieOx94mWiCA0eMYYky4iieMY9URwTRXGlboOe8lYhCHg8viE0soxoa9dEHXycJmcGaTzyN7f9yf1jruk4invF+vXZ8njJvVGSnN/OWzp8Vc1suyFlRzJCiT9m4itKKgn2359CNh/ARDFMhpIr3A1fg/I1zyFqlUSf3IrE8QzIWUTw3hGuXEZx6SK8c8ip7gGokhKxrNvk9M8UDHytCLWkJq4sHrJlfNmmTbd2AY3Wr/+Y3bTpF/3SdMkrIpusdZ0i5MuMOXhlwr6k1SP+0evcMQ0VUKy16NeforXpEajXYZK6QQCnMF+o/fzZRLu6DP/tfVCrTWUUgBjI29QblxNdfhq+LHvA3LMPUxzS2RAhV8++rE3jBXXSH5cm3lmEKE3WOuNeAXxi/fqP2Wjt2h8pIBZuMoh2TaGtyxrsXe7pUPbg3qNfrE7Cz0RBkhTqTaRWm8kAr5D10EhjMLUmWquBhhkMUGswccKppIEO7eXpePTcCSV7V5Q0L0tJPt/RhEwJ3AR8cu3aH6nZuHFjuOGNNz9HlWuKPJdimbX7L44YtHkFGc+BKBLCoV86gf2jh7svwE+A/p9+eaMMRTn7nyvkp4kti0IQveaGN978nI0bNwYDIMG8Ik1riTPqRy+KObjYUfxnj3KPGz+a+LnQwMHFjuHnRuSUPkmyRIN5xZgbKtZynQalu0A5cL5hMM4B/Rkdj9M2TKgqZTguGFxjKBZU7raxXAeIueGNNy9Q5bKyzBk+R8zQMsXhjiui/dk1UyBKPEOnKSPPEVMWJSiX3fDGmxcYMBfgdVEROUbOMQzVy59R/AQYZxVhuFkycralSB1WdRGYC4yIrrEmiloLVVsrjczm88vPtNGcWIXCeEZPR9oLvFqJokh0jTGYNRZD63QThhaF8TTiqYey6Ozg3eRbjgmoOPlSrqoMLnKMrqwyV4pZY0RleR45OmcYWlk5razjVGQE0MOXPGG8bmiskMszCWMKeijePWty0K4F2istRRQQleWRcSwbWegZOV3GsrmnoAmQMWwVBUyWkElC5AWrghYB9QGMIJHBx5DHASeOUHrUK+K1Cp7lUOUqJykukEBrBdLuL+nfEy2LTCDO5wtDi10vfD11DbACsVi4+wnC9/YSRkpkOCd0HL4MmMhgYkNYVCM6ewHpGQOY5fMIi1PyPoPDEXJX1QKJ9DaanNR9FBSGFns6CyL6dhFHJaXmSyydhp8aRp9KKmeSP525iO7HHib/t93QSKtIe8qm0er/9AkkM0SLU1hZx1x0Gs0rVuHOG6CsG1yRE7xizMlfa6vhyRfFeIJG7cwzusTirangyZ+Eq5ZAo4Y0kh48obMAY1WqsNztYfsg/McBio//mOjiJdRfejbhitPI5yUU3bxKipwkyRcgREp3CXSykqhsCK2FSrB6Cir/QzxPmIwvVZQPM1zmXk1oZCCyiAg6HCi/souhb+wgXjefxq9cRPKi5bQ1R8uAnAxpECFYZXRhwDUE45qe9kAgqM54+FOHDToJtJv98WZzP0VBQgUIaghgQWoJQo3y+8MM/u5X0T/4D5q7PHGWoCEgajjRrlNQoTMfyj4w5XxL0ex9pTx7PvLhLYGAyIx0sR7RZkxeU88lDQoEpBYjIaP18a20f+fLZN/aR5Y18Oon0eDEMEEF8lqg6BdMPmAoUz1Fw109nFc66SWTXofkwEw1JiD1Bm5Lh5F3fpX0M49Tz+rTtMGJQevKDPw8wRRNxSU/IcZ3nCeCBEG8ok7R0qOlQ8uAuh6HxFRxgRwmPlYgBCSN0dGYwT/4BubDW2hEjV6HgpwAdVp9pkug26dE3T5FzcQv5rLce66MsDApSylAKNGogJpAbJAsAWOgdGirRLseuh7UQpxAbEH9WAnPJLnqETkAkYCvMXr7PTRrMekNq+mUbYyYuVeoCsEoeUOIin4IdsIAnLIwhFSbJBeHfcM60jdeDIvqkMaQmMqDKT2M5LBtFLN1kO6De3Gb9xD2dJAohThCNUziwERULEHBCLgarb/6DgMLa4RrTqPodBBj5lipVk2HeZ8SldlsavLEGaAjCace8qG1F8p70tVLsDu6uG2j0CmhDFVqKYuhPyM9azFceSaSKtETwxSffZjWnY8StneqHLWZ7YukSntGFh2NGP3L/6D/zOtxK2NC6ZC5jBMEvIWypkRFoj21U4mjPEvhgMihTfBk9CbVhPZtX6X8wk40GMg9EnqwQgzULO1+C6v6iJ5/Otm1ZxH9xhUMvHoN7X/6IfnnH4e2QdJolhyzgaBIFuEe79C6/bvUNl5Ny7qJPLtW2P5xu+sCLoXIJ4FgDPij8D5OMFSrR7QHig0GfyCg7QjpTyCe1DqmijjF71Nk1xD5PQcoPvUw6VUryd5wIfV3Xk18yWl0brsXv7NE0mRqpcY4YhaQWkZ+93biLz1OesNZ5N3unEnB2CYv44BxyUwf9dTCQKftCwlVdGsZr7hQHxCvEHpORCRIFmOSGrpH6f7zI4y89fP4zz1M/KrzaP7RdZizEujmh49+XUznIw+S7uhiYlMFdFJhUse7SVXAxYpxMUdREHsKcUSlB7bpFFlVmRTL6JhEBSQSyOr47YGRd32T/PZ7kAuX0HzXS5CzUkLhZl+6KpLG+K3D+C89Rhwl4xV7JszFQgI+UoyKnpLww0xroMeAFk26X0FCQOIIfEr7b++jePd3sOuW0vytFyL9oH56r/14tAakdL+4ldquHGJTMVfmRg+p8RUz9aegsUsOy4xKIkTARE3aH9xM8bEHMdesovmWiyDkTC4UlzEGBpA0wm0dwX99O1GaVm7sHGwoxaDGYn4yaC9TfSExVeBlTA9+MOOR74Q6ncV3D2OeTELnH+/HP7gH+wtriK9YihZ59XkzIHkFH5F/4wnqo1oNDZkjggWZ9SmfJRLL0TNDiwI6bbTbQl0HLduEbovQ7qKuF1BJmBlN9wZ/EEeE7QXFhx4k1C3ZDedBfQzalqkaQRXSCPfQQfTJUSSKZhYPH8fGik5l9T81DqiI48VjL11MfdUi0mV9+NQiqrj9HYonhyh/uAu/o4Ok2SECrh7+E2eU//4kje/upnzh6djzFuDvO4ik8dS/UTDW4A/kuB/vI1lzJjl5T3Uc/xWdOujzzEhYZu59uuIJN15AGceURsY9EwHEwcBTLcrPbmXkXx6GIYPEtvJodBo0HRnCwUD7iz8mfeFLqF25gtEf7ANSJvzZMX0tUII+vI/IryafE6CuWq05dXb/4QKxSflGAecd3W6HbrtN0elSdLrknQ5d12XwjAR/y/OYv+FqZIlBnZ9Fv/VghzilvH838Y428oLToBkfogK7sjvh6RGk7cDKnGkNA3Oo0o4rEj4CJqoT/rMIGGMwxiCTX1IBcu3WCJ2XLKfvbc+H1FUb2sxC00gIO7p0H9mLnj0fu6iGlq5n2Ke5vhb87g603RzljyvJMvzEXBPdkXqY3yEGK5a8PUp46SrSq1dVHs5sRDOCdpRy2xCmmRKtaFSwtczmJFj8cEkYKTAyB2ClKKjHHFv/y9GF2M/c1OqsVmAsJTm7vzDz77Xn8uRJoPbClZD6qapFJ81/UPC7RoltRLa4BsHPZPLYrKIiQNshcryauzefKBiMGQvt54j4zyyfMHmQkhwCFByrjjvKDSNUifiV/dBMqmhXJu2+8TJHsIMdLBbTH/d+Pf07eoOligB5WSVpdG4E2phyAkmcc6VhwETmiNGIeo9EtvLfD7WyoJjCHUIFHUayzHTtM70ksdqAAhDZ2ZkvkyK5OclU9iZ1OTDidM6K4abMalMQa7A1O7HAWaIvdQE6Ds1itGbHk+WzYFe4XW3Ec3Qtqr3BfbKzBS2H2Fl27VhGspFUfdCtclJUKDM/L7aQGDTo8dthBesEk5QnIg05UeSrtfjQt4hA18HBNtGCBnZ+VBXZTokIBNEANqH7wF6i/cVRuYEKJMHQvmc72p2MTIzt+t7YP+ORZX244Mj3daqOzFktjUJiIIvnJGEvClEJxuRmThOQk+2bw1MsrYM1s2s4AUqFbSNEC+rEpzfA+UlzDntLV5AkIjw+hPncY9TTBkH97GpTIXhH0qiRfO8AxVeeqPLBOjUVr1KNPpDMEq+ah+/mFDvaYOwUYow/SwiYZowMpITjBOTG5pHYQjBxdxJswtwlZAShxGOX92HsofCOXkXCQwcoUvAXLgH145mnqdNTAmIzRt7/A5IvPEGj3ldN1A0B1d4rVLnhrNFH3wMjjPzZN9CDwDT1I1TYnbqAXZaSnbeI8OQwfncLbNQD5KbhESEQLakjjXjKfItnHIAFJcnBpG0wfu500LiDIZVxZVkfZnHai0hn1K6BiSk2H6A80Ca7/HRkwIAPM+F5rUC20I44+EffQv7+R/QdMKRpnTjLSLKMLKvRHLHEH3+Mwd/9N9zWLiaJZjZ+05seWjjsxafhVjQx39uNDuZVAme6IyxV5GxWNSs75Y/TBqhCUJI2RGkLxINGkwLAuVJHpccubpCdO8Do9r0QTyOGKhJb/LYh7L07katXYS5ahP/Gfkwt6aX+ZOr9kUVbhtG/+T7my1tJLjiN2soBEKHYPkLrod34hw6CizFJPKtRF6okjJkvNF5xHkW7JP/m0+BsldgPMtOdswbWLKJMFGkfrwlQxBviEUNUG7JV98hcg0I9RLhbU+S5S+CuXczqvxiBtqH4zCNkP3cWtdeez+h9X0edjLtrY/6/9iq0xALUCFs6dDc/QjfqMaqsJEqSDGLGB8POMKfGoO0u2cvPpLx8CeYb23H370GSZJY5FaDeYRbExOcsJtfjD8QUsCVkI4pJRsB2wxxlembagQJHfMkKzIIYvJtpC9QjtYzud3eidz5GdO1q0utWot02GIMSqvSdTAbleoxIIqSWIVEdiWpIvV6Vm0xi3Ezla9AiIKsy7I3rMN1A9xNb0CF6if5ZEhWFIz5/AM7qI+T++F12FUyhZMMBkw5B3DlBkJARtPDoOQOYdfPRouwFW9PdUUVzy8gH7oe9LbKbLye+oB/t5JgomrQVDZNz72O6FA0TcyZUZ+JDk1soAxDl1N9yMeaCJejntlJ87WkkTTmkq2ZK0hefSaePqoLuuGxk9bxxR0iGDSZrQzZCVRd0ImBRH+j2C8k1Z0EUZnGzqsYpSWP8Q0N0/+E+WNak9r9ejF0VETqHShUeLXg3aSeroOUofW++EPO6c7E/2Evrfd8DTXvg2CxYce6In9NPdNUqyrxAjrdWVASCUBsRslGDiVvQODhG/BNQDSyCL0viq1Ziz+1DCzdTCsYNco38U4/i/ulBzCVLqf/va7Bnp2i7U1HDHr7ifKap7XkVxlYV1KZL49cuQm66BLaNMvJn38Lvqpr7Zo8pDEpO9vJzaS2NkfL41Y+GClapHxSSjmAaHUPfPgN+9sMR5oADaBnoLo2pv/I8kPLQjDaK+pjWe+7FfeCHmMtWUP/j60iuXor6Fpq7XjJepgE8FbooU9xb6fn/grbbmOWGxu9cTvRrl8G2ETr/527cDw4i2aQJXeNJgx74VpaYNfOQ68+gLItJlXHPvJJBe9V7jf1CrWOJaj6R5r6CKFdCzAlJ04sIZZ6Tvfo5ZF97iu539iK1dNYCBDGCdhJG/+peGvu6pDddivzpdaSf20r3ow9S/ngESCCKKp9dmIgvxkTDU0maL5H5hsarz8HeuA45bxHm29sZ/bNv4baMIklatSWNLVpC7wSC3mfZksYvX0C+LEPz7iT18ww3as95MLnS3GOou0QiEVvWB4XGAWG4HhC1Vb/AXApDLwPYbkLzpueR//hfodVzQXV6xFmBeISM1j88iH/8AMmvXoz9pXX0XX0m5Re20vnuNsLjw4QDOeTa89t7LmcE0h9hl9WJLlxC/aXnEK5YBnvbuPfdR+cDDxD2K5LWquTL2EEQU1Ayi7bapC9bBT93BkVREX9OeieC0jxoaA4LRrSMQqQ7+4djBnZbHVruEbUnJEcvRnDdLp1LFlL/1Ytp3fZ9xNQZL9YZx451vIhK4hrdL+8k/+FekuvOJHvludg3XcDAG58LT4+SP3WQcvsQfqhTzZ9rRMRL+0lXziM6Yx5uIEJ3tXEfepDuFx7BP3AQTIZkMh5tC1Oz0UaE0C2w5zaov/VShpMSyjkyj71mwYFdVvuHI0KsOyNv2NHsxvRtF2QdladiToxbKmLIyw7N151Lbes+Op95Aqk3J1UoT4LhehiQ1DMYDOT//CjFl5/AnreQ+mXLMZcsRs4doHbpEogijDGoc/hOSdjfxt/9KJ17d1Hcvwe2jaJFhKnVK30/LTqe6E2skvgyL9C85b/QWpURut3xBo3j3v0+IEWgf6eh2U0ojNsRCbpFnDJ/F6Y5JIxmeixDEo89OlahlToGfuNKGC3p3LUTqTdQ9dPaZGVcZLGCiTJ0yOO+uZfhb++CusHUYmwtgoV1yCLY10aHS3xRoqMFFAaxESQ1qDGtO2aWmMUFSHL6f/2FFFcupsjbmLnajFp9f+OgYWCXMYSAim6JAmxxOLdwXxz17/I6siiIWHuYkwWOnwm4wFCf0P+OqwnmbvK7dmGyWhX1KhOGcNrDYwWJkspAFkroBIKW8NSB8R2MMYhYxDaQegVlM0vXo45nm6WKjksH9ZK+t70A/8oz6eTPvD9sVlsRFPXQtxtduC8Vp94hbovpdIsHMbKvr5My8DREba304wksVREjaOkZHnBk73gx2ctPJ7RHek8uh/cixiJfo0gsSGKq5utagqQREkuv3CxUU3YP4Vob1YrAxqCdHFmgDLzjKvwvnEO77Mxtc56C+kDcUuZtF/o6CQj7Ot3woPn0B28/IMK9qU1Y8mQc6gcgeD9758gcPY32mIAPjPQFkt97Ec3/fiHYNlq6avFy5EWNv8IYJHEM84GMVLe32yQX9zHwJy8lf+kK2kX7uDthZpwQoIr6QO2gsvTJKCQSo6L3fvqDtx8wvdjgK2Isi/fGzH9aMLn2fHQ9YUwYD8u9MpIWyFufx8DGa4jOrRGKFrjKGVDhuOd1T05VSy+IC7lD45L6659D/Y9fSuuifvK82vlzOahAVcEFTDcwf5uwcE+CRIIX+QpVFgBAvuCK7h/XJU1WPFKye3WHPAmItScgMJNpVlmQEBgJLZKfW0H9goX4TzxM+3Nb0V1tsFmVi1WdHa85GsOPVMM6vBLyAjJPdOlCajdeRHjRMoakW/UV9zJnwizOwLHi/SrjzY9aetKhwIpHatRcbEspiljlCwB2w4YN5t23/tH+Cy+74kVplKw2oz4cXFyakfm99h4jcz7KZaqXVUHNpocZuT6Lff4K6lesIqlH+L0HCYMdKHpdnGM9AcZM9AJMHlVgJv2MVNhLEdAixzRKkiuW0XfTJZj/diHFmj66rosJgpiZuQqVZzoifKLoC6dIx7F0q+Xc++q+z9TEqbvrQ++79d0bNmww0ebN64Sqcfu9Af/zzbaVsx6M2b+iS554xEpVhXASLjEGdUpHO+RnZyS/fjHzXnsu5Xd20r3nKfzWQfzuLnS0GtQ/TvAxtLMnIb6nRBKtouLlDeKLT6N+1RnkFy2glYHPC7Trsb0Id84Uq0wIqoSAdj3pQeWMH6XUO1ZCqoLyXkA3b143DkvK+vW3ZNm8cG9q0vMP2pZ+/+q2eeKiEmkmaM3ObaPy0UaNvWoIm0SkbSHa1aZ8bBD35AHY3Ub3tmGkQFpFNe+nnqCNCJmXwZIGsrxBsnohZmU/xaKEXByhW1Ru6dEY+mfMAIHgkW4gjOasuj/meXc3wjzfkDKUD+WDTIyvh7GzY27tvOkt//MPNeaDzTwOZz6UsH+5YyRySGTQ5CRP7BepoKLS4YqS0ghyusWesZRYl2G8IF2PlIq4UO36yKAxaBoRUsGJMoqvCgK67V41hJyw6VjjEbwGpFR8p6R/L5y5JaGZJ0pqjHH84aZNt3bGzmkbf5INGzaYzZs3S21gxb8nSfqiluv4By8dtQ9d3sUPVIcta/QsH5swPu9HUVM1WI11rY9pILQ390EnWpMQOWlNKKpUMytaJXbQcf49Geu+3/T1qGbzIv9GMbT9mrVr1+rYYZ9TfJxNmzZ5NdzinMszjTl7c6bLt8bQKtB2iTh9dnsJhMoe2aoXQIJgPNXL9d6DIFIN7xAzyUacrMsF6HgYLVn+aMSZm1PNNMJ7l6eGW6YfazgOONx99926fv16+5EP3rH9uZdcQZzG18VtfDYsZnhBSStzlQdihSpIPLmyoDK1uFl6+ZOxdz3CAUx6EvigpSJtj7YKFm+PueA7dRYdzHxUSyNXuo3vf99ffnTsvJ7ZnPKeMf6YAajP+/bnkzS9Pu923JOrutH9LxxhcKlimjHUY7S3C08qA3RqpBkMU3q/ZLwSQo8On5lD1RhcwLQ8OprTv1e48JtNzngyc2lWj4qi+6V88MpXVlrmFwOzDMyZHLmJiPDmm397mSv8XXGcnJcXXf/YOaP2hy9oM7pIMY0U6hEamQrCP56Y5YToKT1pn60hVFnWtkNbOc39wtrvNlj9SMNncWadKx+Ok+61d9w++1GGZpb0oW7YsEHuuP1Pd2jwrwnObUuixJ71aMNf+J0mA3sMYThHRwsk9+B6B5DLkTCRk2mpT8JnazUuTboBRgrCSJe+PbDuOzVWP1r3WZxY78ttRXCvueP223ds2LBBphN/ig2YfI3bgw/dsee5l1z+r4q8Ko3Sef37cbVhMaP9nk5cVDMYxnhoJsL+Wccu/NRcWs2iLhXpeHS0QFsFC3dFrPtug7Mez1w9rkfq/bY8dF7+z3//15un6/0jMgBg8+bNY0zY/bzLrvxSCFyXptmSvn245gGRPFNppwXeB6qjJScQMxnD5n+aONCbwCJlQHKtZtONFtiWY8W2jAvuaejK7XVfy5qRd+UWEV79ofe9+5kf6DyZCR/+wN/tWXfJpf+iQc5P0/S8viErA7sjbz2mm5XVKdqux4gejK0YRPQ48JRTgei9gbFeER+QTtWkF0ZzpF3QHLSc81Cdtfc1/GkHmyZJM5O74oveF7/4gff95aPHfaT52DX5g95002+/U0R/P5EoGaHjdy7ryGPndcye5QV5HUhNVZWcGDQxaNQbqGd62SeRU5zmOpFB86HS80XoAXoOCk/SFhbvjFm9pRGW7cy0j5ot1ReqvOsD7/3T/zudZoe7jirxuHnzZu2dAMr93/vW15570fO/Eoysrpl09fzhVBZti0Jj2IQgXkoJUqpDS48UAXFalT36CiOZaLjo1SIcQkJOhtxUCPekibpeoVSk0CqYajtoObRdoh1HbQgW74j1vAea4fwH+lg23DSZSUwZ3FdDWb7pg3/3F/8EyNjJtMcKznPs0vBbb7BiftOKuTiIMhR3eHp5x+9amXNwcWFGml40EcQaxFo0lqrRzUrFemOq8S/Sc+hl2qDV3niwCV9fxsvoJ+eNp87OmtpfVjUIaq/MsEpnik5GTumNPav0Oy5UyXkX0OCxhdAcjnRgfxyWPZ2wYnvNDpQ1DILX8IMQyj//wHtv/dCx7PrjYsAYbrRx40YF9GUve3u65IzkVQbzZvHhWpskaScu2DPQYf+inP2LirB/camjzRKsSFVaSJX8sKaCu42pbHav7FDHM1dT08QTDds63gU53g/cywHI2CizcdyoNzSlV3pZNaj3hnmHHnSgPTDP+x6GL9ociVi4L5b5e2Oz+EDG4qEatTLCFS6XSO4KIdyx58nis3feeVve2/Uyhu+ccAbMJg0Av3LT29aIJtcLXKdeLwvCom7Dx6PzYHChY/+CgqH+glbTUSbVzDS1QjCVRGgPXBMjE9N8pVeyOQa6TRncJDBdInrTF2W8dH0sL99TMb2J6tI7o9SUivVCXAiNlqV/KGHRgZR5+2KaQ5akTWlV9mHkXjHhK6p86f3v/Ysth6LBSWXAZPhieoi9/pZbFmRdLrQFa2Jv1nRtWD5aK07LayFpN4K253lGGiWtptLJHGUccDH4KOAirVLSvXRFxYCpqohx+6GTDnoe8xdlovGwp2oMgnFgvZCUQlxYal1Lo23oG4loDEbUWlaSjhR9nXhX5qMdZaxbfOS3dDMe2HTrrQeOtOZncv1/XegooTf3Xb4AAAAASUVORK5CYII=";

function lotteryEventLastDate_(event) {
  const dates = (event && event.dates || []).map(d => d.date).filter(Boolean).sort();
  return dates.length ? dates[dates.length - 1] : "";
}
function LotteryAdminPanel({
  branch,
  isSuperAdmin,
  onClose,
  employees,
  managers,
  holidaySet
}) {
  const [viewBranch, setViewBranch] = useState(branch); // 전체관리자만 전환 가능, 그 외엔 항상 본인 소속
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [entriesByEvent, setEntriesByEvent] = useState({}); // { [eventId]: entries[] }
  const [drawing, setDrawing] = useState(null); // 추첨 진행 중인 eventId
  const [showPastEvents, setShowPastEvents] = useState(false); // 지난 추첨 펼치기

  // 새 이벤트 생성 폼 상태
  const [showNewForm, setShowNewForm] = useState(false);
  const [holidayName, setHolidayName] = useState("추석");
  const [year, setYear] = useState(new Date().getFullYear());
  const [newDates, setNewDates] = useState([]); // [{ date, capacity }]
  const [dateInput, setDateInput] = useState("");
  const [capacityInput, setCapacityInput] = useState("");
  const [applyStart, setApplyStart] = useState("");
  const [applyEnd, setApplyEnd] = useState("");
  const [saving, setSaving] = useState(false);
  const load = () => {
    setLoading(true);
    waitForFirestore().then(() => window.LotteryAPI.listEvents()).then(list => {
      const branchList = (list || []).filter(e => e.branch === viewBranch);
      // 명절 마지막 날짜로부터 1년이 지난 추첨은 자동 정리해요 (응모 기록 포함).
      // 당첨자의 실제 휴가 기록은 달력 데이터에 따로 있어서 그대로 남아요.
      const cutoff = shiftDateStr_(koreaTodayStr(), -365);
      const expired = branchList.filter(e => {
        const last = lotteryEventLastDate_(e);
        return last && last < cutoff;
      });
      const kept = branchList.filter(e => !expired.includes(e));
      setEvents(kept);
      const cleanup = Promise.all(expired.map(e => window.LotteryAPI.listEntriesForEvent(e.id).then(entries => Promise.all((entries || []).map(en => window.LotteryAPI.cancelApply(en.id)))).then(() => window.LotteryAPI.removeEvent(e.id)))).then(() => {
        if (expired.length) invalidateCachedList(LOTTERY_EVENTS_CACHE_KEY);
      }).catch(err => console.error("지난 추첨 자동 정리 실패:", err));
      return cleanup.then(() => Promise.all(kept.map(e => window.LotteryAPI.listEntriesForEvent(e.id).then(entries => [e.id, entries]))));
    }).then(pairs => {
      const map = {};
      (pairs || []).forEach(([id, entries]) => {
        map[id] = entries;
      });
      setEntriesByEvent(map);
    }).catch(err => alert("불러오기 실패: " + (err && err.message ? err.message : err))).finally(() => setLoading(false));
  };
  useEffect(() => {
    load();
  }, [viewBranch]);
  const handleAddDate = () => {
    if (!dateInput) return;
    const cap = parseInt(capacityInput, 10);
    if (Number.isNaN(cap) || cap < 1) {
      alert("그 날짜에 뽑을 인원 수를 1 이상으로 입력해주세요");
      return;
    }
    if (newDates.some(d => d.date === dateInput)) {
      alert("이미 추가된 날짜예요");
      return;
    }
    setNewDates(prev => [...prev, {
      date: dateInput,
      capacity: cap
    }].sort((a, b) => a.date.localeCompare(b.date)));
    setDateInput("");
    setCapacityInput("");
  };
  const handleRemoveDate = d => {
    setNewDates(prev => prev.filter(x => x.date !== d));
  };
  const handleCreateEvent = () => {
    if (newDates.length === 0) {
      alert("대상 날짜를 하나 이상 추가해주세요");
      return;
    }
    if (!applyStart || !applyEnd) {
      alert("응모 시작일/마감일을 입력해주세요");
      return;
    }
    setSaving(true);
    window.LotteryAPI.createEvent({
      branch: viewBranch,
      holidayName,
      year: parseInt(year, 10),
      dates: newDates,
      applyStart,
      applyEnd
    }).then(() => {
      invalidateCachedList(LOTTERY_EVENTS_CACHE_KEY);
      setShowNewForm(false);
      setNewDates([]);
      setApplyStart("");
      setApplyEnd("");
      load();
    }).catch(err => alert("생성 실패: " + (err && err.message ? err.message : err))).finally(() => setSaving(false));
  };
  const handleCloseApplication = event => {
    if (!confirm(`"${event.year}년 ${event.holidayName}" 응모를 지금 마감할까요?\n마감 후에는 추첨을 실행할 수 있어요.`)) return;
    window.LotteryAPI.updateEvent(event.id, {
      status: "마감"
    }).then(() => {
      invalidateCachedList(LOTTERY_EVENTS_CACHE_KEY);
      load();
    }).catch(err => alert("마감 실패: " + (err && err.message ? err.message : err)));
  };
  const handleRemoveEvent = event => {
    if (!confirm(`"${event.year}년 ${event.holidayName}" 이벤트를 완전히 삭제할까요?\n응모 기록도 함께 삭제되고, 되돌릴 수 없어요.`)) return;
    const entries = entriesByEvent[event.id] || [];
    Promise.all(entries.map(en => window.LotteryAPI.cancelApply(en.id))).then(() => window.LotteryAPI.removeEvent(event.id)).then(() => {
      invalidateCachedList(LOTTERY_EVENTS_CACHE_KEY);
      load();
    }).catch(err => alert("삭제 실패: " + (err && err.message ? err.message : err)));
  };

  // 추첨 실행 - 날짜별로 관리자가 지정한 인원(정원) 대비 응모자 수를 비교해서 정원보다 많으면 랜덤 추첨
  const handleRunDraw = async event => {
    if (!confirm(`"${event.year}년 ${event.holidayName}" 추첨을 실행할까요?\n실행하면 당첨자는 바로 실제 휴가로 등록되고, 되돌리기 어려워요.`)) return;
    setDrawing(event.id);
    try {
      const entries = (entriesByEvent[event.id] || []).filter(en => en.result === "대기중");

      // 1) 날짜별 현재 여유 인원(정원) 계산 + 그 날짜 응모자를 무작위 순서로 섞어서 대기열 구성
      const capacityLeft = {};
      const activeCapacityCountByDate = {};
      const candidatesByDate = {};
      const cursorByDate = {};
      const winnerSetByDate = {};
      for (const dateInfo of event.dates) {
        const date = dateInfo.date;
        const existing = await VacFacade.getByDate(date, event.branch);
        const activeExisting = existing.filter(v => v.status !== "취소됨");
        const activeCapacityCount = activeExisting.filter(v => isCapacityType(v.vacationType)).length;
        activeCapacityCountByDate[date] = activeCapacityCount;
        // 명절은 특수 상황이 많아서, 자동 계산 대신 관리자가 그 날짜에 직접 지정한 "추첨으로 뽑을 인원"을
        // 그대로 써요 - 그날 이미 채워진 일반 신청 인원과는 별개예요 (이중으로 빼면 안 돼요).
        capacityLeft[date] = dateInfo.capacity;
        candidatesByDate[date] = entries.filter(en => en.date === date).sort(() => Math.random() - 0.5);
        cursorByDate[date] = 0;
        winnerSetByDate[date] = new Set();
      }

      // 그 날짜 정원이 찰 때까지, 무작위로 섞인 대기열 순서대로 다음 사람을 당첨시켜요.
      const fillDate = date => {
        const candidates = candidatesByDate[date] || [];
        const winnerSet = winnerSetByDate[date];
        while (winnerSet.size < (capacityLeft[date] || 0) && cursorByDate[date] < candidates.length) {
          winnerSet.add(candidates[cursorByDate[date]].id);
          cursorByDate[date] += 1;
        }
      };

      // 2) 1차로 모든 날짜를 각자 독립적으로(그 날짜 응모자들끼리만 경쟁) 추첨
      for (const dateInfo of event.dates) fillDate(dateInfo.date);

      // 3) 야간(2일 연계) 응모 검증 - 두 날짜 다 당첨이면 그대로 확정, 한쪽만 당첨이면 둘 다 낙첨시키고
      //    그 자리는 해당 날짜의 다음 대기자에게 자동으로 넘어가요(fillDate 재호출). 승격된 사람이 또 다른
      //    연계의 절반이면 다시 검증하는 식으로, 더 이상 바뀌는 게 없을 때까지 반복해요.
      const pairs = [];
      const seenLinkIds = new Set();
      entries.forEach(en => {
        if (!en.linkId || seenLinkIds.has(en.linkId)) return;
        const partner = entries.find(e2 => e2.linkId === en.linkId && e2.id !== en.id);
        if (partner) {
          pairs.push({
            a: en,
            b: partner
          });
          seenLinkIds.add(en.linkId);
        }
      });
      // 🆕 예전에 연계 체크 없이 따로 응모한 야간+다음날 비번도 연계 응모로 보고 같이 묶어요
      implicitLotteryPairs_(event, entries).forEach(p => pairs.push(p));
      let changed = true;
      while (changed) {
        changed = false;
        for (const pair of pairs) {
          const aWin = winnerSetByDate[pair.a.date].has(pair.a.id);
          const bWin = winnerSetByDate[pair.b.date].has(pair.b.id);
          if (aWin !== bWin) {
            // 한쪽만 당첨된 상태 - 야간연계는 하나만 당첨될 수 없으므로 둘 다 낙첨 처리
            if (aWin) winnerSetByDate[pair.a.date].delete(pair.a.id);
            if (bWin) winnerSetByDate[pair.b.date].delete(pair.b.id);
            changed = true;
          }
        }
        if (changed) {
          for (const dateInfo of event.dates) fillDate(dateInfo.date);
        }
      }

      // 4) 당첨자 순번(priority)은 날짜별로, 그 날짜에 최종 당첨된 사람들을 신청순서대로 매김
      const priorityByEntryId = {};
      for (const dateInfo of event.dates) {
        const date = dateInfo.date;
        const winners = (candidatesByDate[date] || []).filter(en => winnerSetByDate[date].has(en.id));
        const sorted = [...winners].sort((a, b) => {
          var _a$appliedAt, _a$appliedAt$toMillis, _b$appliedAt, _b$appliedAt$toMillis;
          return (((_a$appliedAt = a.appliedAt) === null || _a$appliedAt === void 0 || (_a$appliedAt$toMillis = _a$appliedAt.toMillis) === null || _a$appliedAt$toMillis === void 0 ? void 0 : _a$appliedAt$toMillis.call(_a$appliedAt)) || 0) - (((_b$appliedAt = b.appliedAt) === null || _b$appliedAt === void 0 || (_b$appliedAt$toMillis = _b$appliedAt.toMillis) === null || _b$appliedAt$toMillis === void 0 ? void 0 : _b$appliedAt$toMillis.call(_b$appliedAt)) || 0);
        });
        const base = activeCapacityCountByDate[date] || 0;
        sorted.forEach((en, idx) => {
          priorityByEntryId[en.id] = base + idx + 1;
        });
      }

      // 5) 결과 반영
      let totalWinners = 0;
      let totalLosers = 0;
      for (const en of entries) {
        const isWinner = winnerSetByDate[en.date].has(en.id);
        await window.LotteryAPI.updateEntry(en.id, {
          result: isWinner ? "당첨" : "낙첨"
        });
        if (isWinner) {
          await VacFacade.addOnce(en.branch, en.date, en.employeeId, {
            name: en.name,
            branch: en.branch,
            employeeId: en.employeeId,
            vacationType: en.vacationType,
            dia: en.dia,
            date: en.date,
            priority: priorityByEntryId[en.id]
          });
          totalWinners += 1;
        } else {
          totalLosers += 1;
        }
      }
      await window.LotteryAPI.updateEvent(event.id, {
        status: "추첨완료"
      });
      invalidateCachedList(LOTTERY_EVENTS_CACHE_KEY);
      alert(`추첨 완료! 당첨 ${totalWinners}건 · 낙첨 ${totalLosers}건`);
      load();
    } catch (err) {
      console.error(err);
      alert("추첨 중 오류: " + (err && err.message ? err.message : err));
    } finally {
      setDrawing(null);
    }
  };

  // 추첨완료 상태를 "마감"으로 되돌려요 - 당첨자로 등록됐던 휴가 기록은 취소하고,
  // 모든 응모 건을 다시 "대기중"으로 돌려서 재추첨할 수 있게 해요.
  const handleUndoDraw = async event => {
    if (!confirm(`"${event.year}년 ${event.holidayName}" 추첨 결과를 되돌릴까요?\n\n` + "당첨자로 등록됐던 휴가 기록은 취소되고, 모든 응모가 다시 대기중으로 돌아가요. 그 뒤 다시 추첨을 실행할 수 있어요.")) return;
    setDrawing(event.id);
    try {
      const entries = entriesByEvent[event.id] || [];
      for (const en of entries) {
        if (en.result === "당첨") {
          const docId = `${en.employeeId}_${en.date}`;
          await VacFacade.cancel(en.branch, en.date, docId).catch(err => console.error("당첨 취소된 휴가 기록 취소 실패:", err));
        }
        await window.LotteryAPI.updateEntry(en.id, {
          result: "대기중"
        });
      }
      await window.LotteryAPI.updateEvent(event.id, {
        status: "마감"
      });
      invalidateCachedList(LOTTERY_EVENTS_CACHE_KEY);
      alert("추첨 결과를 되돌렸어요. 다시 추첨을 실행할 수 있어요.");
      load();
    } catch (err) {
      console.error(err);
      alert("되돌리는 중 오류: " + (err && err.message ? err.message : err));
    } finally {
      setDrawing(null);
    }
  };
  return /*#__PURE__*/React.createElement("div", {
    style: modal.overlay,
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.sheet,
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.dateTitle
  }, "🎋 명절 연휴 추첨 관리"), /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      marginBottom: "14px"
    }
  }, viewBranch, " 전용 화면이에요"), /*#__PURE__*/React.createElement("button", {
    style: {
      ...adminStyles.approveBtn,
      width: "100%",
      padding: "12px",
      marginBottom: "16px"
    },
    onClick: () => setShowNewForm(v => !v)
  }, showNewForm ? "새 이벤트 만들기 닫기" : "+ 새 명절 응모 이벤트 만들기"), showNewForm && /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#f8f9fb",
      borderRadius: "12px",
      padding: "14px",
      marginBottom: "18px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.formRow
  }, /*#__PURE__*/React.createElement("label", {
    style: modal.label
  }, "명절명"), /*#__PURE__*/React.createElement("select", {
    style: modal.input,
    value: holidayName,
    onChange: e => setHolidayName(e.target.value)
  }, /*#__PURE__*/React.createElement("option", {
    value: "추석"
  }, "추석"), /*#__PURE__*/React.createElement("option", {
    value: "설날"
  }, "설날"), /*#__PURE__*/React.createElement("option", {
    value: "기타"
  }, "기타"))), /*#__PURE__*/React.createElement("div", {
    style: modal.formRow
  }, /*#__PURE__*/React.createElement("label", {
    style: modal.label
  }, "연도"), /*#__PURE__*/React.createElement("input", {
    style: modal.input,
    type: "number",
    value: year,
    onChange: e => setYear(e.target.value)
  })), /*#__PURE__*/React.createElement("div", {
    style: modal.formRow
  }, /*#__PURE__*/React.createElement("label", {
    style: modal.label
  }, "대상 날짜 + 뽑을 인원 추가"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: "6px"
    }
  }, /*#__PURE__*/React.createElement("input", {
    style: {
      ...modal.input,
      flex: 1.4
    },
    type: "date",
    value: dateInput,
    onChange: e => setDateInput(e.target.value)
  }), /*#__PURE__*/React.createElement("input", {
    style: {
      ...modal.input,
      flex: "0 0 64px"
    },
    type: "number",
    placeholder: "인원",
    value: capacityInput,
    onChange: e => setCapacityInput(e.target.value)
  }), /*#__PURE__*/React.createElement("button", {
    style: adminStyles.approveBtn,
    onClick: handleAddDate
  }, "추가")), newDates.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: "8px",
      display: "flex",
      flexWrap: "wrap",
      gap: "6px"
    }
  }, newDates.map(d => /*#__PURE__*/React.createElement("span", {
    key: d.date,
    style: {
      background: "#eaf1ff",
      borderRadius: "999px",
      padding: "4px 10px",
      fontSize: "12px",
      display: "flex",
      alignItems: "center",
      gap: "4px"
    }
  }, d.date, " · ", d.capacity, "명", /*#__PURE__*/React.createElement("span", {
    style: {
      cursor: "pointer",
      color: "#e02020"
    },
    onClick: () => handleRemoveDate(d.date)
  }, "✕"))))), /*#__PURE__*/React.createElement("div", {
    style: modal.formRow
  }, /*#__PURE__*/React.createElement("label", {
    style: modal.label
  }, "응모 시작일"), /*#__PURE__*/React.createElement("input", {
    style: modal.input,
    type: "date",
    value: applyStart,
    onChange: e => setApplyStart(e.target.value)
  })), /*#__PURE__*/React.createElement("div", {
    style: modal.formRow
  }, /*#__PURE__*/React.createElement("label", {
    style: modal.label
  }, "응모 마감일"), /*#__PURE__*/React.createElement("input", {
    style: modal.input,
    type: "date",
    value: applyEnd,
    onChange: e => setApplyEnd(e.target.value)
  })), /*#__PURE__*/React.createElement("button", {
    style: modal.addBtn,
    disabled: saving,
    onClick: handleCreateEvent
  }, saving ? "만드는 중..." : "이벤트 만들기")), loading && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "불러오는 중..."), !loading && events.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "등록된 이벤트가 없어요"), !loading && (() => {
    // 명절 날짜가 다 지난 추첨은 "지난 추첨"으로 접어둬요 (삭제 버튼은 그대로 있어요)
    const today = koreaTodayStr();
    const isPast = e => {
      const last = lotteryEventLastDate_(e);
      return !!last && last < today;
    };
    const activeEvents = events.filter(e => !isPast(e));
    const pastEvents = events.filter(isPast);
    return [...activeEvents, ...(pastEvents.length ? [{
      __pastToggle: true,
      id: "__pastToggle",
      count: pastEvents.length
    }] : []), ...(showPastEvents ? pastEvents : [])];
  })().map(event => {
    if (event.__pastToggle) {
      return /*#__PURE__*/React.createElement("div", {
        key: event.id
      }, /*#__PURE__*/React.createElement("button", {
        style: {
          ...adminStyles.tabBtn,
          width: "100%",
          flex: "none",
          margin: "6px 0"
        },
        onClick: () => setShowPastEvents(v => !v)
      }, showPastEvents ? "▲ 지난 추첨 접기" : `▼ 지난 추첨 보기 (${event.count})`), showPastEvents && /*#__PURE__*/React.createElement("div", {
        style: {
          ...modal.countText,
          margin: "4px 0 8px"
        }
      }, "명절 날짜가 지난 추첨이에요. 마지막 날짜로부터 1년이 지나면 자동으로 정리돼요."));
    }
    const entries = entriesByEvent[event.id] || [];
    // 따로 응모했지만 추첨 때 연계로 묶이는 응모 (화면에 "🌙연계(자동)"으로 보여줘요)
    const implicitIds = new Set(implicitLotteryPairs_(event, entries.filter(en => en.result === "대기중")).flatMap(p => [p.a.id, p.b.id]));
    const byDate = {};
    entries.forEach(en => {
      if (!byDate[en.date]) byDate[en.date] = [];
      byDate[en.date].push(en);
    });
    return /*#__PURE__*/React.createElement("div", {
      key: event.id,
      style: {
        ...modal.card,
        flexDirection: "column",
        alignItems: "stretch"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-start",
        gap: "8px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        flex: 1,
        minWidth: 0
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: modal.name
    }, event.year, "년 ", event.holidayName), /*#__PURE__*/React.createElement("div", {
      style: modal.typeRow
    }, "응모 ", event.applyStart, "~", event.applyEnd, " · 상태: ", event.status)), /*#__PURE__*/React.createElement("button", {
      style: {
        padding: "5px 10px",
        borderRadius: "7px",
        border: "none",
        background: "#e02020",
        color: "#fff",
        fontWeight: 700,
        fontSize: "12px",
        whiteSpace: "nowrap",
        flexShrink: 0
      },
      onClick: () => handleRemoveEvent(event)
    }, "삭제")), /*#__PURE__*/React.createElement("div", {
      style: {
        marginTop: "8px"
      }
    }, (event.dates || []).map(dateInfo => {
      const d = dateInfo.date;
      const dateEntries = byDate[d] || [];
      return /*#__PURE__*/React.createElement("div", {
        key: d,
        style: {
          marginTop: "6px"
        }
      }, /*#__PURE__*/React.createElement("div", {
        style: {
          fontSize: "12px",
          color: "#666"
        }
      }, d, " (정원 ", dateInfo.capacity, "명): 응모 ", dateEntries.length, "명", dateEntries.some(en => en.result !== "대기중") && ` (당첨 ${dateEntries.filter(en => en.result === "당첨").length}명)`), dateEntries.length > 0 && /*#__PURE__*/React.createElement("div", {
        style: {
          paddingLeft: "10px",
          marginTop: "2px"
        }
      }, dateEntries.map(en => /*#__PURE__*/React.createElement("div", {
        key: en.id,
        style: {
          fontSize: "11px",
          color: "#888"
        }
      }, "· ", en.name, " (", en.vacationType, "·", en.dia, ")", (en.linkId || implicitIds.has(en.id)) && /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#7a4fd1",
          fontWeight: 700
        }
      }, en.linkId ? " 🌙연계" : " 🌙연계(자동)"), en.result === "당첨" && /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#1caa5c",
          fontWeight: 700
        }
      }, " 당첨"), en.result === "낙첨" && /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#e02020"
        }
      }, " 낙첨"), en.result && en.result.startsWith("제외") && /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#999"
        }
      }, " ", en.result), en.result === "대기중" && /*#__PURE__*/React.createElement("span", {
        style: {
          color: "#e08a20"
        }
      }, " 대기중")))));
    })), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: "6px",
        marginTop: "10px"
      }
    }, event.status === "응모중" && /*#__PURE__*/React.createElement("button", {
      style: adminStyles.resetBtn,
      onClick: () => handleCloseApplication(event)
    }, "응모 마감"), event.status === "마감" && /*#__PURE__*/React.createElement("button", {
      style: adminStyles.approveBtn,
      disabled: drawing === event.id,
      onClick: () => handleRunDraw(event)
    }, drawing === event.id ? "추첨 중..." : "🎲 추첨 실행"), event.status === "추첨완료" && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "12px",
        color: "#1caa5c",
        fontWeight: 700,
        alignSelf: "center"
      }
    }, "✅ 추첨 완료"), /*#__PURE__*/React.createElement("button", {
      style: {
        padding: "5px 10px",
        borderRadius: "7px",
        border: "1px dashed #e08a20",
        background: "#fff",
        color: "#e08a20",
        fontWeight: 700,
        fontSize: "12px"
      },
      disabled: drawing === event.id,
      onClick: () => handleUndoDraw(event)
    }, drawing === event.id ? "되돌리는 중..." : "↩️ 추첨 되돌리기"))));
  }), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: onClose
  }, "닫기")));
}

/* ------------------------------------------------------------------ */
/* 휴충당 신청 현황 (경산 전용, 운용 전용 - 관리자 메뉴와 무관, isMidManager면 누구나) */
/* 휴가현황 달력과 완전히 분리된 별도 화면이지만, 디자인은 거의 동일하게 맞췄어요.       */
/* 날짜 칸에 신청 인원수(0 포함)를 배지로 보여주고, 클릭하면 그날 상세(휴가 상세창과      */
/* 비슷한 디자인)로 신청자 표를 보여주고, "+ 휴충당 지정"으로 대신기록과 같은 형태의      */
/* 폼(이름+충당교번 선택)으로 신청자 없이도 직접 등록할 수 있어요.                        */
/* ------------------------------------------------------------------ */
// 🆕 충당 푸시 알림 - 충당표를 저장(또는 지우기)하면, 교번이 바뀐 사람 폰으로 알림을 보내요 (오늘 이후 날짜만)
// 실제 발송은 Apps Script("교번 푸시")가 해요. 교번앱에서 "🔔 폰 알림 받기"를 켠 사람만 받아요.
// 폰 푸시 알림 사용 여부 (끄려면 false - 그러면 교번앱을 열 때 팝업으로만 알려줘요)
const FILL_PUSH_ENABLED = true;
const FILL_PUSH_URL = "https://script.google.com/macros/s/AKfycbwG7-PnBCDV15x9JZTImLQrQ-WshSDmvXwVqY1jEXnpYbiKpWevYovmLmzJMySgPlMK/exec";
const FILL_PUSH_SECRET = "f46b328f1298f223538fa19a";
const FILL_PUSH_TEAM = {
  경산: "ks",
  문양: "my"
}; // 교번앱 소속 코드
function sendFillPush_(branch, dateStr, oldRows, newRows, allowNames) {
  try {
    const team = FILL_PUSH_TEAM[branch];
    if (!FILL_PUSH_ENABLED || !team || !FILL_PUSH_URL || dateStr < todayStr()) return;
    const real = f => !!f && !["대기", "대기확정", "대기휴무", "又", ""].includes(String(f).trim());
    const byName = rows => {
      const m = {};
      Object.values(rows || {}).forEach(r => {
        if (r && r.name) m[r.name] = r;
      });
      return m;
    };
    const o = byName(oldRows),
      n = byName(newRows);
    const d = new Date(dateStr + "T00:00:00");
    const when = `${d.getMonth() + 1}/${d.getDate()} (${WEEKDAYS[d.getDay()]})`;
    const items = [];
    new Set([...Object.keys(o), ...Object.keys(n)]).forEach(name => {
      const of = o[name] ? String(o[name].fill || "").trim() : "";
      const nf = n[name] ? String(n[name].fill || "").trim() : "";
      if (of === nf) return;
      if (nf === "대기확정") items.push({
        name,
        team,
        title: "📢 대기가 확정됐어요",
        body: `${when} ${(n[name].label || "").trim()} → 대기 확정 (실제로 대기 근무)`.replace(/\s+/g, " ")
      });else if (real(nf)) items.push({
        name,
        team,
        title: "📢 충당 교번이 지정됐어요",
        body: `${when} ${(n[name].label || "").trim()} → ${nf}`.replace(/\s+/g, " ")
      });else if (real(of)) items.push({
        name,
        team,
        title: "📢 충당이 취소됐어요",
        body: `${when} ${of} 충당 취소 → 원래 교번`
      });
    });
    // 전체 공개 전에는 시험 참여자에게만 충당 알림을 보내요 (일반 직원도 빈자리 알림 때문에 알림 등록을 하니까)
    const sendItems = allowNames ? items.filter(it => allowNames.includes(it.name)) : items;
    if (!sendItems.length) return;
    fetch(FILL_PUSH_URL, {
      method: "POST",
      mode: "no-cors",
      headers: {
        "Content-Type": "text/plain;charset=utf-8"
      },
      body: JSON.stringify({
        secret: FILL_PUSH_SECRET,
        items: sendItems
      })
    }).catch(err => console.warn("충당 푸시 보내기 실패:", err));
  } catch (err) {
    console.warn("충당 푸시 준비 실패:", err);
  }
}

// 🔄 교번변경 "바뀐 뒤" 줄 - [교번, 이름] 목록
function changeResultLines_(c) {
  if (!c || !c.a) return [];
  if (c.type === "swap" && c.b) return [[c.b.code, c.a.name], [c.a.code, c.b.name]];
  return [[c.to, c.a.name]];
}
function renderChangeResult_(c, big) {
  return /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    style: {
      borderTop: "1px dashed #85B7EB",
      margin: "8px 0 6px"
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "12px",
      color: "#378ADD",
      marginBottom: "2px"
    }
  }, "바뀐 뒤"), changeResultLines_(c).map(([code, name], k) => /*#__PURE__*/React.createElement("div", {
    key: k,
    style: {
      display: "flex",
      gap: "10px",
      fontSize: big ? "19px" : "17px",
      fontWeight: 800,
      padding: "2px 0",
      color: "#0C447C"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      minWidth: "52px",
      color: "#185FA5"
    }
  }, code), /*#__PURE__*/React.createElement("span", null, name))));
}
// 🔄 교번변경 알림 - 저장 전후로 바뀐 교번이 달라진 사람에게만
function changeMap_(list) {
  const m = {};
  (list || []).forEach(c => {
    if (!c || !c.a) return;
    if (c.type === "swap" && c.b) {
      m[c.a.name] = {
        to: c.b.code,
        from: c.a.code,
        withName: c.b.name
      };
      m[c.b.name] = {
        to: c.a.code,
        from: c.b.code,
        withName: c.a.name
      };
    } else if (c.type === "set") m[c.a.name] = {
      to: c.to,
      from: c.a.code,
      withName: ""
    };
  });
  return m;
}
function sendChangePush_(branch, dateStr, oldList, newList, allowNames) {
  try {
    const team = FILL_PUSH_TEAM[branch];
    if (!FILL_PUSH_ENABLED || !team || !FILL_PUSH_URL || dateStr < todayStr()) return;
    const o = changeMap_(oldList),
      n = changeMap_(newList);
    const d = new Date(dateStr + "T00:00:00");
    const when = `${d.getMonth() + 1}/${d.getDate()} (${WEEKDAYS[d.getDay()]})`;
    const items = [];
    Object.keys(n).forEach(name => {
      const a = n[name],
        b = o[name];
      if (b && b.to === a.to) return;
      items.push({
        name,
        team,
        title: "📢 교번이 변경됐어요",
        body: `${when} ${a.from} → ${a.to}${a.withName ? ` (${a.withName}님과 맞바꿈)` : ""}`
      });
    });
    Object.keys(o).forEach(name => {
      if (n[name]) return;
      items.push({
        name,
        team,
        title: "📢 교번변경이 취소됐어요",
        body: `${when} ${o[name].to} → 원래 교번 ${o[name].from}`
      });
    });
    const sendItems = allowNames ? items.filter(it => allowNames.includes(it.name)) : items;
    if (!sendItems.length) return;
    fetch(FILL_PUSH_URL, {
      method: "POST",
      mode: "no-cors",
      headers: {
        "Content-Type": "text/plain;charset=utf-8"
      },
      body: JSON.stringify({
        secret: FILL_PUSH_SECRET,
        items: sendItems
      })
    }).catch(() => {});
  } catch (_) {}
}
// 🔔 관심 날짜 빈자리 알림 ─────────────────────────────────────────
// 보장인원이 다 찬 날짜에 "자리 나면 알려주기"를 해두면, 누군가 취소해서 자리가 생길 때
// 관심 등록한 모두에게 동시에 폰 알림을 보내요 (먼저 신청한 사람이 가져가요). 휴가앱을 열 때도 팝업으로 알려줘요.
// 짝수달 1일(신청 오픈 날)은 취소가 몰려서 폰 알림은 보내지 않아요 (팝업은 그대로).
// 관심 목록: 서버 system/vacancy_watch_{소속}_{YYYY-MM} (알림 보낼 때만 읽음) + 이 폰 localStorage (화면 표시·팝업용)
const LS_VAC_WATCH = "vac_watch_dates_v1" + (window.APP_STORAGE_SUFFIX || ""); // 경산·문양이 같은 주소라 관심 날짜가 섞이지 않게 분리 (경산은 그대로)
function getMyWatches_(user) {
  try {
    const all = JSON.parse(localStorage.getItem(LS_VAC_WATCH) || "{}");
    return (all[(user && user.id) || ""] || []).filter(d => d >= todayStr());
  } catch (_) {
    return [];
  }
}
function setMyWatches_(user, dates) {
  try {
    const all = JSON.parse(localStorage.getItem(LS_VAC_WATCH) || "{}");
    all[(user && user.id) || ""] = [...new Set(dates)].filter(d => d >= todayStr()).sort();
    localStorage.setItem(LS_VAC_WATCH, JSON.stringify(all));
  } catch (_) {}
}
// 폰 알림 등록 (교번앱과 같은 알림 서비스워커·토큰을 같이 써요 - 같은 주소라 한 번 등록하면 두 앱 모두 받아요)
const VAC_PUSH_FIREBASE_CONFIG = {
  apiKey: "AIzaSyBrBlZXbA-Tt68cnXk2XKQYms7wI3owCVI",
  projectId: "vacation-31f9f",
  messagingSenderId: "1015564758748",
  appId: "1:1015564758748:web:11561d3fcf11f564308e19"
};
const VAC_PUSH_VAPID_KEY = "BNtUDASZjVyUTdUAcXoAtVByrQNRlKwxeVxbB0o52wS5jR04vydXo_piJBMSqKnCIwM-tzfxtQGILSS8JI_DC8s";
const VAC_PUSH_SW_URL = "/gyobeon1/firebase-messaging-sw.js?v=4";
const VAC_PUSH_SW_SCOPE = "/gyobeon1/firebase-cloud-messaging-push-scope";
const LS_VAC_PUSH_ON = "vac_push_registered";
function vacLoadScript_(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const el = document.createElement("script");
    el.src = src;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error("알림 기능을 불러오지 못했어요 (인터넷 확인)"));
    document.head.appendChild(el);
  });
}
function vacTokenDocId_(token) {
  let h = 0;
  for (let i = 0; i < token.length; i++) h = h * 31 + token.charCodeAt(i) | 0;
  return "t" + (h >>> 0).toString(36) + "_" + token.slice(-16).replace(/[^A-Za-z0-9_-]/g, "_");
}
async function registerVacPush_(branch, name) {
  if (!("Notification" in window) || !("serviceWorker" in navigator)) throw new Error("이 폰(브라우저)은 알림을 지원하지 않아요.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("알림이 허용되지 않았어요.\n폰 설정 → 애플리케이션 → 휴가앱 → 알림 → 허용으로 바꿔주세요.");
  await vacLoadScript_("https://www.gstatic.com/firebasejs/10.13.0/firebase-app-compat.js");
  await vacLoadScript_("https://www.gstatic.com/firebasejs/10.13.0/firebase-messaging-compat.js");
  const fb = window.firebase;
  if (!fb.apps.length) fb.initializeApp(VAC_PUSH_FIREBASE_CONFIG);
  const reg = await navigator.serviceWorker.register(VAC_PUSH_SW_URL, {
    scope: VAC_PUSH_SW_SCOPE
  });
  await new Promise(resolve => {
    if (reg.active) return resolve();
    const sw = reg.installing || reg.waiting;
    if (!sw) return resolve();
    sw.addEventListener("statechange", () => {
      if (sw.state === "activated") resolve();
    });
    setTimeout(resolve, 8000);
  });
  const token = await fb.messaging().getToken({
    vapidKey: VAC_PUSH_VAPID_KEY,
    serviceWorkerRegistration: reg
  });
  if (!token) throw new Error("알림 등록에 실패했어요. 잠시 후 다시 해주세요.");
  const url = `https://firestore.googleapis.com/v1/projects/${VAC_PUSH_FIREBASE_CONFIG.projectId}/databases/(default)/documents/push_tokens/${vacTokenDocId_(token)}?key=${VAC_PUSH_FIREBASE_CONFIG.apiKey}`;
  const res = await fetch(url, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      fields: {
        name: {
          stringValue: String(name || "").trim()
        },
        team: {
          stringValue: FILL_PUSH_TEAM[branch] || "ks"
        },
        token: {
          stringValue: token
        },
        updatedAt: {
          timestampValue: new Date().toISOString()
        }
      }
    })
  });
  if (!res.ok) throw new Error("알림 등록 저장 실패 (" + res.status + ")");
  try {
    localStorage.setItem(LS_VAC_PUSH_ON, "1");
  } catch (_) {}
  return true;
}
// 취소·삭제 뒤에 그날 자리가 생겼으면 관심 등록한 사람들에게 알림
function isEvenMonthDay1Today_() {
  const t = koreaTodayStr();
  return parseInt(t.slice(8, 10), 10) === 1 && parseInt(t.slice(5, 7), 10) % 2 === 0;
}
function notifyVacancy_(branch, dateStr) {
  try {
    const team = FILL_PUSH_TEAM[branch];
    if (!team || !FILL_PUSH_URL || !dateStr || dateStr < todayStr() || !window.WatchAPI) return;
    if (isEvenMonthDay1Today_() && !window.__vacSuperAdmin) return; // 짝수달 1일은 폰 알림 안 보내요 (슈퍼관리자가 시험할 때만 예외)
    const prev = addDaysStr_(dateStr, -1);
    Promise.all([window.WatchAPI.getMonth(branch, dateStr.slice(0, 7)), VacFacade.getByRange(prev, dateStr, branch)]).then(([watches, recs]) => {
      const watchers = Object.values(watches[dateStr] || {}).map(w => w && w.name).filter(Boolean);
      if (!watchers.length) return;
      const act = d => (recs || []).filter(v => v.date === d && v.branch === branch && v.status !== "취소됨");
      const dayAct = act(dateStr);
      const capacity = gyeongsanCapacity(branch, dateStr, dayAct, window.__vacHolidaySet || new Set(), act(prev));
      const remain = capacity - dayAct.filter(v => isCapacityType(v.vacationType)).length;
      if (remain <= 0) return;
      // 이미 그날 신청한 사람은 빼요
      const already = new Set(dayAct.map(v => v.name));
      const d = new Date(dateStr + "T00:00:00");
      const when = `${d.getMonth() + 1}/${d.getDate()} (${WEEKDAYS[d.getDay()]})`;
      const items = [...new Set(watchers)].filter(n => !already.has(n)).map(name => ({
        name,
        team,
        title: "📢 휴가 자리가 났어요",
        body: `${when} 관심 등록한 날짜에 자리가 생겼어요 (여유 ${remain}명) · 먼저 신청하는 분이 가져가요`,
        // 알림을 누르면 휴가앱이 열려요 (교번앱 말고)
        link: String(location.href || "").split(/[?#]/)[0]
      }));
      if (!items.length) return;
      fetch(FILL_PUSH_URL, {
        method: "POST",
        mode: "no-cors",
        headers: {
          "Content-Type": "text/plain;charset=utf-8"
        },
        body: JSON.stringify({
          secret: FILL_PUSH_SECRET,
          items
        })
      }).catch(() => {});
    }).catch(err => console.warn("빈자리 알림 확인 실패:", err));
  } catch (err) {
    console.warn("빈자리 알림 준비 실패:", err);
  }
}
function addDaysStr_(dateStr, n) {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// 🆕 PC용 떠있는 창 - 휴가확인 창과 같은 방식 (위쪽 ⋯⋯⋯를 잡고 끌어서 이동, 아래 모서리로 높이 조절)
// 리렌더 없이 DOM을 직접 움직여서 부드럽게, 놓는 순간에만 위치를 저장해요.
function useFloatingWindow_() {
  const [pos, setPos] = useState({
    x: 0,
    y: 0
  });
  const [heightOverride, setHeightOverride] = useState(null);
  const sheetRef = useRef(null);
  const posRef = useRef(pos);
  posRef.current = pos;
  const dragRef = useRef({
    dragging: false,
    startX: 0,
    startY: 0,
    baseX: 0,
    baseY: 0
  });
  const resizeRef = useRef({
    resizing: false,
    startY: 0,
    startH: 0
  });
  const onDragStart = e => {
    dragRef.current = {
      dragging: true,
      startX: e.clientX,
      startY: e.clientY,
      baseX: posRef.current.x,
      baseY: posRef.current.y
    };
  };
  const onResizeStart = e => {
    e.stopPropagation();
    const rect = sheetRef.current ? sheetRef.current.getBoundingClientRect() : null;
    resizeRef.current = {
      resizing: true,
      startY: e.clientY,
      startH: rect ? rect.height : 600
    };
  };
  useEffect(() => {
    let rafId = null;
    let pending = null;
    const apply = () => {
      rafId = null;
      const e = pending;
      if (!e || !sheetRef.current) return;
      const d = dragRef.current;
      if (d.dragging) sheetRef.current.style.transform = `translate(calc(-50% + ${d.baseX + (e.clientX - d.startX)}px), ${d.baseY + (e.clientY - d.startY)}px)`;
      const r = resizeRef.current;
      if (r.resizing) sheetRef.current.style.height = `${Math.max(300, r.startH + (e.clientY - r.startY))}px`;
    };
    const onMove = e => {
      if (!dragRef.current.dragging && !resizeRef.current.resizing) return;
      pending = e;
      if (rafId == null) rafId = requestAnimationFrame(apply);
    };
    const onUp = e => {
      const d = dragRef.current;
      if (d.dragging) {
        d.dragging = false;
        setPos({
          x: d.baseX + (e.clientX - d.startX),
          y: d.baseY + (e.clientY - d.startY)
        });
      }
      const r = resizeRef.current;
      if (r.resizing) {
        r.resizing = false;
        setHeightOverride(Math.max(300, r.startH + (e.clientY - r.startY)));
      }
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (rafId != null) cancelAnimationFrame(rafId);
    };
  }, []);
  const reset = () => {
    setPos({
      x: 0,
      y: 0
    });
    setHeightOverride(null);
  };
  return {
    sheetRef,
    pos,
    heightOverride,
    onDragStart,
    onResizeStart,
    reset
  };
}
// 떠있는 창 틀 (PC) - 내용(children)만 넣으면 휴가확인 창과 같은 모양으로 감싸줘요
function renderFloatingWindow_(win, width, onClose, children, headerExtra) {
  const node = /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.overlay,
      zIndex: 200
    }
  }, /*#__PURE__*/React.createElement("div", {
    ref: win.sheetRef,
    style: {
      ...modal.sheet,
      position: "fixed",
      left: "50%",
      top: "3vh",
      transform: `translate(calc(-50% + ${win.pos.x}px), ${win.pos.y}px)`,
      margin: 0,
      maxWidth: "none",
      maxHeight: "none",
      width: `min(${width}px, 98vw)`,
      height: win.heightOverride != null ? `${win.heightOverride}px` : "94vh",
      padding: 0,
      overflow: "hidden"
    },
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("button", {
    onClick: onClose,
    style: {
      position: "absolute",
      top: "8px",
      right: "10px",
      border: "none",
      background: "transparent",
      color: "#999",
      fontSize: "20px",
      lineHeight: 1,
      cursor: "pointer",
      padding: "4px 6px",
      zIndex: 2
    },
    title: "닫기"
  }, "✕"), /*#__PURE__*/React.createElement("div", {
    style: {
      width: "100%",
      height: "100%",
      display: "flex",
      flexDirection: "column",
      padding: "20px",
      boxSizing: "border-box",
      overflow: "hidden"
    }
  }, /*#__PURE__*/React.createElement("div", {
    onMouseDown: win.onDragStart,
    style: {
      cursor: "grab",
      padding: "6px 0",
      marginBottom: "8px",
      textAlign: "center",
      color: "#ccc",
      fontSize: "16px",
      userSelect: "none",
      flexShrink: 0
    },
    title: "드래그해서 창 옮기기"
  }, "⋯⋯⋯"), headerExtra || null, /*#__PURE__*/React.createElement("div", {
    style: {
      flex: "1 1 auto",
      minHeight: 0,
      display: "flex",
      flexDirection: "column"
    }
  }, children)), /*#__PURE__*/React.createElement("div", {
    onMouseDown: win.onResizeStart,
    style: {
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 0,
      height: "10px",
      cursor: "ns-resize"
    },
    title: "아래로 드래그해서 높이 조절"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      width: "36px",
      height: "4px",
      borderRadius: "2px",
      background: "#ccc",
      margin: "3px auto 0"
    }
  }))));
  return ReactDOM.createPortal(node, document.body);
}

// 🆕 충당 현황 (운용) - 그날 휴가자 교번을 대기·S교번·휴충당 중 누가 충당하는지 지정해요.
// 저장하면 fill_assignments/{소속}_{YYYY-MM} 문서의 days[날짜]에 들어가고, 교번앱이 읽어서 충당자 교번을 바꿔요.
// 화면 순서: 대1·대2·대3·대4 → 대4~(야간비번) → S교번(토·휴일, 있을 때만) → 휴충당(확정된 사람만)
// PC에서는 휴가확인 창처럼 전날·당일·다음날 3열, 휴대폰은 하루씩 (좌우로 밀어서 넘기기)
// 📊 읽기 계측 - 지금 보고 있는 화면 이름을 붙여서 읽기를 세요 (index.html이 세요)
function useReadTag_(tag) {
  useEffect(() => {
    const prev = window.__rdTag;
    window.__rdTag = tag;
    return () => {
      window.__rdTag = prev;
    };
  }, [tag]);
}
// 📊 슈퍼관리자만 보이는 읽기 계측 (왼쪽 아래) - 이 기기에서 오늘 읽은 문서 수
function ReadMeterBadge_() {
  const [, setTick] = useState(0);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 3000);
    return () => clearInterval(id);
  }, []);
  const m = window.__readMeter;
  if (!m) return null;
  const rows = Object.entries(m.by || {}).sort((a, b) => b[1].reads - a[1].reads);
  const fmt = n => Number(n || 0).toLocaleString("ko-KR");
  return /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    onClick: () => setOpen(true),
    style: {
      position: "fixed",
      left: "8px",
      bottom: "8px",
      zIndex: 9000,
      background: "rgba(30,30,30,0.75)",
      color: "#fff",
      fontSize: "11px",
      fontWeight: 700,
      padding: "4px 8px",
      borderRadius: "10px",
      cursor: "pointer"
    }
  }, "📊 ", fmt(m.total)), open && /*#__PURE__*/React.createElement("div", {
    onClick: () => setOpen(false),
    style: {
      position: "fixed",
      inset: 0,
      zIndex: 9001,
      background: "rgba(0,0,0,0.4)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "16px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    onClick: e => e.stopPropagation(),
    style: {
      background: "#fff",
      borderRadius: "14px",
      padding: "16px",
      width: "100%",
      maxWidth: "460px",
      maxHeight: "80vh",
      overflow: "auto"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "16px",
      fontWeight: 800,
      marginBottom: "4px"
    }
  }, "📊 읽기 계측 (이 기기 · ", m.day, ")"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "12px",
      color: "#666",
      marginBottom: "10px"
    }
  }, "합계 ", fmt(m.total), "건 · 화면 · 컬렉션별 (읽은 문서 수 / 조회 횟수)"), rows.length ? rows.map(([k, v]) => /*#__PURE__*/React.createElement("div", {
    key: k,
    style: {
      display: "flex",
      justifyContent: "space-between",
      gap: "8px",
      fontSize: "13px",
      padding: "5px 0",
      borderBottom: "1px solid #eee"
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      minWidth: 0,
      wordBreak: "keep-all"
    }
  }, k), /*#__PURE__*/React.createElement("b", {
    style: {
      whiteSpace: "nowrap"
    }
  }, fmt(v.reads), " / ", fmt(v.calls), "회"))) : /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      color: "#999"
    }
  }, "아직 읽은 기록이 없어요"), window.HyuchungdangAPI && window.HyuchungdangAPI.migrateToDays && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: "12px",
      padding: "10px",
      borderRadius: "10px",
      background: "#f5f7fa",
      fontSize: "13px",
      color: "#444"
    }
  }, "📉 휴충당 읽기: ", /*#__PURE__*/React.createElement("b", null, window.HyuchungdangAPI.readsFromDays && window.HyuchungdangAPI.readsFromDays() ? "날짜별 문서 (새 방식)" : "신청별 문서 (예전 방식)"), /*#__PURE__*/React.createElement("button", {
    onClick: () => {
      if (!confirm("휴충당 기록을 날짜별 문서(hyu_days)로 옮길까요?\n\n예전 기록은 그대로 두고 복사만 해요. 여러 번 눌러도 괜찮아요.")) return;
      window.HyuchungdangAPI.migrateToDays().then(r => alert(`옮기기 끝!\n신청 ${r.records}건 → 날짜 문서 ${r.days}개\n날짜 문서 안 기록 ${r.inDays}건${r.skipped ? `\n⚠️ 날짜를 몰라서 못 옮긴 기록 ${r.skipped}건` : ""}\n\n${r.records - r.skipped === r.inDays ? "✅ 건수가 맞아요. index.html의 USE_HYU_DAY_READS를 true로 바꿔서 올려주세요." : "⚠️ 건수가 안 맞아요. 캡처해서 알려주세요."}`)).catch(e => alert("옮기기 실패: " + (e && e.message ? e.message : e)));
    },
    style: {
      display: "block",
      width: "100%",
      marginTop: "8px",
      padding: "9px",
      borderRadius: "8px",
      border: "1px solid #c8ccd2",
      background: "#fff",
      fontWeight: 700,
      fontSize: "13px"
    }
  }, "🚚 휴충당 날짜별 문서로 옮기기 (복사)")), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: "8px",
      marginTop: "12px"
    }
  }, /*#__PURE__*/React.createElement("button", {
    onClick: () => {
      if (window.__readMeterReset && confirm("오늘 계측 기록을 0부터 다시 셀까요?")) window.__readMeterReset();
      setTick(t => t + 1);
    },
    style: {
      flex: 1,
      padding: "10px",
      borderRadius: "10px",
      border: "1px solid #ccc",
      background: "#f5f5f5",
      fontWeight: 700
    }
  }, "0부터 다시"), /*#__PURE__*/React.createElement("button", {
    onClick: () => setOpen(false),
    style: {
      flex: 1,
      padding: "10px",
      borderRadius: "10px",
      border: "none",
      background: "#185FA5",
      color: "#fff",
      fontWeight: 700
    }
  }, "닫기")))));
}
function FillStatusPanel({
  branch,
  getMonthCache,
  employees,
  managers,
  holidaySet,
  currentUser,
  onClose
}) {
  useReadTag_("충당 현황");
  const now = new Date();
  const todayKey = todayStr();
  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [viewMonth, setViewMonth] = useState(now.getMonth());
  const [vacs, setVacs] = useState([]);
  const [hyus, setHyus] = useState([]);
  const [fillDays, setFillDays] = useState({});
  const [loading, setLoading] = useState(true);
  const [selectedDate, setSelectedDate] = useState(null);
  const [drafts, setDrafts] = useState({}); // { 날짜: { 줄키: 고른 값 } }
  const [manualEdit, setManualEdit] = useState(null); // ✋ 충당 불필요 수동 처리 창 { dateStr, key, label, reason, has }
  // 🔄 교번변경 입력창 { date, type: "swap"|"set", a, b, to }
  const [changeForm, setChangeForm] = useState(null);
  const setChangesDraft_ = (dateStr, list) => setDrafts(prev => ({
    ...prev,
    [dateStr]: {
      ...(prev[dateStr] || {}),
      __changes: list
    }
  }));
  // 👷 내근유고 (운용원 휴가 등 기록용) 입력창 { date, name, custom, type, memo }
  const [opsForm, setOpsForm] = useState(null);
  const setOpsDraft_ = (dateStr, list) => setDrafts(prev => ({
    ...prev,
    [dateStr]: {
      ...(prev[dateStr] || {}),
      __ops: list
    }
  }));
  const [savingDate, setSavingDate] = useState(null);
  const [bigDate, setBigDate] = useState(null); // 📤 보내기용 이미지를 만드는 날짜 (화면 밖에 그려서 사진으로 만들어요)
  const [sharingDate, setSharingDate] = useState(null);
  // 🗂️ 모아보기 - 한 달 전 ~ 일주일 뒤 문서를 PDF처럼 크게 보는 읽기 전용 화면
  const [docView, setDocView] = useState(null); // { from, to, loading }
  const [dvZoom, setDvZoom] = useState(1); // 1 = 폭맞춤
  const [dvFit, setDvFit] = useState(1);
  const [dvIdx, setDvIdx] = useState(0);
  const [dvPrint, setDvPrint] = useState(null); // 🖨️ 출력할 구간 { from, to }
  const [rnOpen, setRnOpen] = useState({}); // 📝 비고 입력칸을 연 줄
  // 🔍 지난 충당 기록 검색 (이름·휴가명·근무명·비고) - 충당 기록은 한 달에 문서 하나라 1년치도 12번 정도만 읽어요
  const [srOpen, setSrOpen] = useState(false);
  const [srQ, setSrQ] = useState("");
  const [srMonths, setSrMonths] = useState(12);
  const [srRes, setSrRes] = useState(null);
  const [srLoading, setSrLoading] = useState(false);
  const srCacheRef = useRef({});
  const dvScrollRef = useRef(null);
  const dvInnerRef = useRef(null);
  const dvPinchRef = useRef(null); // 두 손가락 확대·축소 중인 상태
  const dvCacheRef = useRef({
    key: null,
    pages: [],
    css: ""
  });
  // 충당 알림 받을 사람 - 전체 공개 전이면 시험 참여자(설정 문서 previewNames + 슈퍼관리자)만
  const [fillPushAllow_, setFillPushAllow_] = useState(SUPER_ADMIN_NAMES.slice());
  useEffect(() => {
    waitForFirestore().then(() => window.FillAPI && window.FillAPI.getConfig()).then(cfg => {
      if (!cfg) return;
      setFillPushAllow_(cfg.published ? null : [...SUPER_ADMIN_NAMES, ...(cfg.previewNames || [])]);
    }).catch(() => {});
  }, []);
  const [shareImg, setShareImg] = useState(null); // 바로 공유가 안 될 때 보여주는 이미지 {url, file}
  const captureRef = useRef(null);
  // 충당 확인자 - 휴가 확인처럼 로그인한 본인이 먼저 나와요
  const [confirmerByDate, setConfirmerByDate] = useState({});
  // 운용 조(갑·을·병) - 충당 확인할 때 같이 저장돼요. 이 기기에서 마지막으로 고른 조가 기본으로 선택돼요
  const SHIFT_KEY_ = "fill_ops_shift" + (window.APP_STORAGE_SUFFIX || "");
  const [lastShift, setLastShift] = useState(() => {
    try {
      return localStorage.getItem(SHIFT_KEY_) || "";
    } catch (_) {
      return "";
    }
  });
  const [shiftByDate, setShiftByDate] = useState({});
  const shiftOf = d => shiftByDate[d] || (fillDays[d] && fillDays[d].shift) || lastShift || "";
  const pickShift_ = (d, v) => {
    setShiftByDate(prev => ({
      ...prev,
      [d]: v
    }));
    setLastShift(v);
    try {
      localStorage.setItem(SHIFT_KEY_, v);
    } catch (_) {}
  };
  const shiftChanged_ = d => !!(fillDays[d] && fillDays[d].savedBy && shiftOf(d) && fillDays[d].shift !== shiftOf(d));
  const confirmerNames = [currentUser.name, ...(managers || []).filter(m => m.branch === branch).map(m => m.name).sort((a, b) => a.localeCompare(b, "ko"))].filter((n, i, arr) => n && arr.indexOf(n) === i);
  const confirmerOf = d => confirmerByDate[d] || currentUser.name;
  const fmtStamp_ = iso => {
    if (!iso) return "";
    const t = new Date(iso);
    if (isNaN(t.getTime())) return "";
    return `${pad2(t.getMonth() + 1)}/${pad2(t.getDate())} ${pad2(t.getHours())}:${pad2(t.getMinutes())}`;
  };
  const hyuCacheRef = useRef(null);
  const [loadedOnce, setLoadedOnce] = useState(false); // 처음 한 번 불러온 뒤에는 달을 넘겨도 달력을 그대로 보여줘요 (스와이프가 부드럽게)
  // 월 달력·세부창 스와이프용 (휴충당과 같은 방식)
  const fsTouchX = useRef(null);
  const fsGridRef = useRef(null);
  const [fsSlideX, setFsSlideX] = useState(0);
  const [fsSlideTr, setFsSlideTr] = useState(false);
  const fsDayTouchX = useRef(null);
  const fsDayRef = useRef(null);
  const [fsDaySlideX, setFsDaySlideX] = useState(0);
  const [fsDaySlideTr, setFsDaySlideTr] = useState(false);
  const [showNightCarry, setShowNightCarry] = useState(false); // "전날 야간 충당" 줄 펼치기 // 🆕 "이 날 크게 보기" (캡처해서 문자로 보내기용)
  const [isWide, setIsWide] = useState(typeof window !== "undefined" && window.innerWidth >= 640);
  useEffect(() => {
    const onResize = () => setIsWide(window.innerWidth >= 640);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const win = useFloatingWindow_();
  const teamKey = REVERSE_TEAM_MAP[branch];
  const order = GYOBUN_ORDER[teamKey] || [];
  const branchEmployees = (employees || []).filter(e => e.branch === branch);
  const addDays = (dateStr, n) => {
    const d = new Date(dateStr + "T00:00:00");
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  };
  const numOf = c => parseInt(String(c).replace(/[^0-9]/g, ""), 10) || 0;
  const load = (y, m) => {
    setLoading(true);
    const ym = `${y}-${pad2(m + 1)}`;
    const first = `${ym}-01`;
    const last = `${ym}-${pad2(new Date(y, m + 1, 0).getDate())}`;
    const prevDay = addDays(first, -1);
    const nextDay = addDays(last, 1);
    // 휴충당은 보고 있는 달(앞뒤 하루 포함)만 읽어요 - 예전엔 전체 기록을 읽어서 읽기 사용량이 많았어요
    const loadHyu = () => window.HyuchungdangAPI.getByRange ? hyuRangeCached_(prevDay, nextDay).then(list => (list || []).filter(r => r.branch === branch)) : window.HyuchungdangAPI.listAllForBranch(branch);
    // 📉 그 달 휴가 기록은 달력이 방금(3분 안) 읽어 둔 걸 같이 쓰고, 앞뒤 하루만 따로 읽어요
    const loadVacs = () => {
      const mc = getMonthCache && getMonthCache(ym);
      if (!mc || Date.now() - mc.at > 3 * 60 * 1000) return VacFacade.getByRange(prevDay, nextDay, branch);
      const inMonth = [];
      Object.keys(mc.map || {}).forEach(dt => {
        if (dt.slice(0, 7) === ym) (mc.map[dt] || []).forEach(v => inMonth.push(v));
      });
      return Promise.all([VacFacade.getByRange(prevDay, prevDay, branch), VacFacade.getByRange(nextDay, nextDay, branch)]).then(([a, b]) => [...inMonth, ...(a || []), ...(b || [])]);
    };
    waitForFirestore().then(() => Promise.all([loadVacs(), loadHyu(), window.FillAPI.getMonth(branch, prevDay.slice(0, 7)), window.FillAPI.getMonth(branch, ym), window.FillAPI.getMonth(branch, nextDay.slice(0, 7))])).then(([v, h, prev, cur, next]) => {
      setVacs((v || []).filter(r => r.branch === branch && r.status !== "취소됨"));
      // 휴충당은 확인까지 끝난(확정) 사람만 - 그래야 실제 충당 내역이 돼요
      setHyus((h || []).filter(r => r.status === "신청중" && r.confirmedBy && r.substituteDia));
      setFillDays({
        ...(prev || {}),
        ...(next || {}),
        ...(cur || {})
      });
    }).catch(err => alert("불러오기 실패: " + (err && err.message ? err.message : err))).finally(() => {
      setLoading(false);
      setLoadedOnce(true);
    });
  };
  useEffect(() => {
    load(viewYear, viewMonth);
  }, [viewYear, viewMonth]);
  const changeMonth = delta => {
    let y = viewYear;
    let m = viewMonth + delta;
    if (m < 0) {
      m = 11;
      y -= 1;
    }
    if (m > 11) {
      m = 0;
      y += 1;
    }
    setViewYear(y);
    setViewMonth(m);
  };
  const codeOn = (emp, dateStr) => {
    if (!BASE_DATE || !order.length) return "";
    const bc = baseCodeForPersonOnDate_(employees, emp.name, emp.branch, dateStr, emp.baseCode);
    if (!bc) return "";
    return shiftCodeByDays_(order, bc, diffDays_(BASE_DATE, dateStr));
  };

  // 하루치 충당표 계산 (useDraft=true면 지금 고르는 중인 값까지 반영)
  const buildDay = (dateStr, useDraft, noPrev) => {
    const draft = useDraft && drafts[dateStr] || {};
    // 대상자 미정 충당근무(시운전 등)는 휴가자가 아니라 빼요 - 대신 대기·휴충당 선택칸에 "📌 등록된 근무"로 나와요
    const recs = sortRecordsForDisplay(vacs.filter(r => r.date === dateStr && !r.unassigned && !r.hyuLinkId));
    const sCodes = S_CODE_MAP[branch] && S_CODE_MAP[branch][getDayType(dateStr, holidaySet)] || [];
    // 🔄 그날 교번변경 (운용이 입력) - 충당보다 먼저 적용해요. 저장 전 고치는 중이면 그 값으로.
    const changes = draft.__changes !== undefined ? draft.__changes : fillDays[dateStr] && Array.isArray(fillDays[dateStr].changes) ? fillDays[dateStr].changes : [];
    // 👷 내근유고 - 기록용 (교번앱 반영·알림·확정 계산에는 안 들어가요)
    const opsLeaves = draft.__ops !== undefined ? draft.__ops : fillDays[dateStr] && Array.isArray(fillDays[dateStr].opsLeaves) ? fillDays[dateStr].opsLeaves : [];
    // 📝 비고 - 특별한 사유·전달사항 (기록용)
    const memo = draft.__memo !== undefined ? draft.__memo : fillDays[dateStr] && typeof fillDays[dateStr].memo === "string" ? fillDays[dateStr].memo : "";
    // ✋ 운용이 직접 "충당 불필요(又)"로 처리한 유고 줄 { "교번|이름": 사유 }
    const manualNoNeed = draft.__manual !== undefined ? draft.__manual : fillDays[dateStr] && fillDays[dateStr].manualNoNeed && typeof fillDays[dateStr].manualNoNeed === "object" ? fillDays[dateStr].manualNoNeed : {};
    const changedCode = {}; // 이름 → 바뀐 교번
    changes.forEach(c => {
      if (!c || !c.a) return;
      if (c.type === "swap" && c.b) {
        changedCode[c.a.name] = c.b.code;
        changedCode[c.b.name] = c.a.code;
      } else if (c.type === "set") changedCode[c.a.name] = c.to;
    });
    // 🚆 본인이 맡은 임시·특수 근무(임시열차 등) 기록 - 휴가(유고)가 아니라 그 사람이 그 근무를 하는 거예요
    // (예: 휴10 오정호가 휴충당으로 임시3) → 유고현황엔 "🚆 임시3 오정호 (휴10 휴충당) ✓", 휴충당 줄엔 "又" 대신 임시3
    const isSelfTemp_ = r => !r.unassigned && !r.hyuLinkId && isSpecialFillCode_(branch, String(changedCode[r.name] || r.dia || "").trim());
    const vacByName = {};
    recs.forEach(r => {
      if (r.hyuLinkId) return; // 🔗 쉬는 날 배정(휴충당으로 연결된 기록)은 휴가자 줄 "又"로 덮지 않고 휴충당 줄 그대로 보여요
      if (isSelfTemp_(r)) return; // 🚆 임시근무를 맡은 사람은 휴충당 줄도 "又"가 아니라 그 근무로
      vacByName[r.name] = r;
    });
    // 충당이 필요 없는 휴가 교번: 대기(대N·대N~), S교번(운휴), 미지정
    // 휴N(쉬는 날)에 든 병가·공란 등도 비는 근무가 없으니 충당이 필요 없어요 (✓로 표시)
    const isRestDia = d => /^휴/.test(d);
    const noNeed = d => !d || d === "미지정" || /^대\d+~?$/.test(d) || sCodes.includes(d) || isRestDia(d);
    // 충당하기 편하게 교번 숫자순: 1d 5d 9d … → 대1 대3 … → 1~ 22~ … → 대4~ → 휴 → 그 밖
    const diaRank = d => {
      const n = numOf(d);
      if (/^\d+d?$/.test(d)) return [0, n];
      if (/^대\d+$/.test(d)) return [1, n];
      if (/^\d+~$/.test(d)) return [2, n];
      if (/^대\d+~$/.test(d)) return [3, n];
      if (/^휴/.test(d)) return [4, n];
      return [5, n];
    };
    let needs = recs.map((r, ri) => {
      if (isSelfTemp_(r)) return null; // 🚆 아래에서 임시·특수 근무로 따로 넣어요
      const dia = String(changedCode[r.name] || r.dia || "").trim();
      return {
        dia,
        name: r.name,
        type: r.vacationType,
        cap: isCapacityType(r.vacationType),
        // 휴가현황과 같은 순서(보장인원 포함 → 미포함, 신청 순번) - 유고현황·문서 유고내역에 써요
        ord: ri,
        noNeed: noNeed(dia) || !!r.unassigned || String(r.vacationType || "").indexOf("견습:") === 0, // 대상자 미정(시운전 등 미리 등록)은 아직 메울 자리가 아니에요
        unassigned: !!r.unassigned,
        hyuDuty: r.hyuLinkId ? r.hyuDuty || "근무 미정" : "",
        rest: isRestDia(dia),
        confirmed: !!r.confirmedBy
      };
    }).filter(Boolean).sort((a, b) => {
      const ra = diaRank(a.dia),
        rb = diaRank(b.dia);
      return ra[0] - rb[0] || ra[1] - rb[1] || a.dia.localeCompare(b.dia);
    });
    needs = needs.filter(Boolean);
    // 🚚 자리 이동 첫날 - 그 자리 교번이 비번(28~ 등)이면 전날 그 자리에서 야간(28d)을 탄 이전 주인이 이어서 해요.
    //  그래서 새 주인의 휴가·교육은 메울 근무가 없어요(又) → "28~ 허덕영 (교육) - 전병석 (전일 28d 이어서)"
    try {
      const seatsToday_ = employeesOnDate_(branchEmployees, dateStr);
      const seatsPrev_ = employeesOnDate_(branchEmployees, addDays(dateStr, -1));
      needs.forEach(n => {
        if (!n || n.special || n.noNeed || !/^\d+~$/.test(n.dia)) return;
        const seat = seatsToday_.find(e => e.name === n.name);
        const prev = seat && seatsPrev_.find(e => e.id === seat.id);
        if (!prev || !prev.name || prev.name === n.name) return;
        n.noNeed = true;
        n.rest = false;
        n.seatCarry = prev.name;
      });
    } catch (_) {}
    // ✋ 운용이 직접 충당 불필요로 처리한 줄
    needs.forEach(n => {
      if (!n || n.special) return;
      const k = `${n.dia}|${n.name}`;
      if (!Object.prototype.hasOwnProperty.call(manualNoNeed, k)) return;
      n.noNeed = true;
      n.rest = false;
      n.manual = true;
      n.manualKey = k;
      n.manualNote = String(manualNoNeed[k] || "").trim();
    });
    // 🚆 본인이 맡은 임시근무 → "임시·특수 근무"로 (맡은 사람 이름과 원래 교번을 같이 적어요). 문서 유고내역에는 안 넣어요
    recs.filter(isSelfTemp_).forEach(r => {
      const duty = String(changedCode[r.name] || r.dia || "").trim();
      if (needs.some(n => n.special && n.dia === duty)) return;
      const h = hyus.find(x => x.date === dateStr && x.name === r.name);
      // 맡은 사람의 원래 교번 - 휴충당(휴N) / 대기(대N) / 그 밖
      const emp_ = branchEmployees.find(e => e.name === r.name);
      const ownCode_ = emp_ ? String(codeOn(emp_, dateStr) || "") : "";
      const own = h && h.originalDia ? `${h.originalDia} 휴충당` : /^대\d+$/.test(ownCode_) ? `${ownCode_} 대기` : ownCode_;
      // 원래 일반 근무(예: 15d)였던 사람이 임시근무를 맡으면, 그 원래 근무가 비니까 메워야 할 자리로 넣어요
      if (ownCode_ && !noNeed(ownCode_) && !/^휴/.test(ownCode_) && !needs.some(n => !n.special && n.dia === ownCode_)) needs.push({
        dia: ownCode_,
        name: r.name,
        type: `🚆${duty} 근무`,
        cap: false,
        ord: 1e5,
        noNeed: false,
        rest: false,
        confirmed: true
      });
      // 문서 유고내역용 - 임시열차 설명(장부 미지정 기록의 메모)과 맡은 사람
      const u_ = vacs.find(x => x.date === dateStr && x.status !== "취소됨" && x.unassigned && String(x.dia || "").trim() === duty) || r;
      const t_ = String(u_.vacationType || "");
      const why_ = String(u_.note || "").trim() || (t_.startsWith("기타: ") && t_.slice(4).trim() !== duty ? t_.slice(4).trim() : "");
      needs.push({
        dia: duty,
        name: own ? `${r.name} (${own})` : r.name,
        type: "",
        special: true,
        selfTemp: true,
        who: r.name,
        whoLabel: h && h.originalDia ? h.originalDia : ownCode_,
        whoHyu: !!(h && h.originalDia),
        why: why_ || "임시·특수 근무",
        noNeed: false,
        rest: false,
        confirmed: true
      });
    });
    // 🚆 임시·특수 근무(시운전·임시열차 등) - 유고현황엔 "충당해야 할 근무"로 (근무 · 메모 · ✓) / 누가 맡았는지는 아래 충당 줄(휴충당·대기)에
    vacs.filter(r => r.date === dateStr && r.status !== "취소됨" && (r.unassigned ? r.dia && r.dia !== "미지정" : r.hyuLinkId && r.hyuDuty)).forEach(r => {
      const duty = String(r.unassigned ? r.dia : r.hyuDuty).trim();
      if (!duty || needs.some(n => n.special && n.dia === duty)) return;
      const t = String(r.vacationType || "");
      const why = String(r.note || "").trim() || (t.startsWith("기타: ") && t.slice(4).trim() !== duty ? t.slice(4).trim() : "");
      needs.push({
        dia: duty,
        name: why || "임시·특수 근무",
        type: "",
        special: true,
        noNeed: false,
        rest: false,
        confirmed: true
      });
    });
    // 🚚 소속 이동 예약이 있으면 그날 기준 명단으로 (나간 사람은 빼고 들어온 사람은 넣어요)
    const people = employeesOnDate_(branchEmployees, dateStr).map(e => ({
      emp: e,
      code: changedCode[e.name] || codeOn(e, dateStr)
    }));
    const saved = fillDays[dateStr] && fillDays[dateStr].rows || {};
    // 전날 누가 무엇을 충당했는지 - 저장 안 한 전날 선택(3열 화면에서 고르는 중인 값)까지 바로 반영해요
    const prevFillByName = {};
    if (!noPrev) {
      buildDay(addDays(dateStr, -1), useDraft, true).rows.forEach(r => {
        if (r && r.emp && r.emp.name) prevFillByName[r.emp.name] = String(r.fill || "");
      });
    }
    const rows = [];
    people.filter(p => /^대\d+$/.test(p.code)).sort((a, b) => numOf(a.code) - numOf(b.code)).forEach(p => rows.push({
      ...p,
      key: p.code,
      group: "대기",
      label: p.code
    }));
    people.filter(p => /^대\d+~$/.test(p.code)).sort((a, b) => numOf(a.code) - numOf(b.code)).forEach(p => rows.push({
      ...p,
      key: p.code,
      group: "대기",
      label: p.code,
      off: true
    }));
    sCodes.forEach((c, i) => people.filter(p => p.code === c).forEach(p => rows.push({
      ...p,
      key: "S" + (i + 1),
      group: "S",
      label: "S" + (i + 1)
    })));
    hyus.filter(h => h.date === dateStr).forEach(h => rows.push({
      emp: {
        id: h.employeeId || "",
        name: h.name
      },
      code: h.originalDia || "",
      key: "휴_" + (h.employeeId || h.name),
      group: "휴충당",
      label: h.originalDia || "휴",
      hyuDia: String(h.substituteDia || "").trim()
    }));
    // 🆕 충당1 - 전날 야간을 충당한 사람은 (대기가 아니어도) 오늘 그 비번(예: 22~)을 이어서 해요.
    // 대기·S·휴충당 줄에 없는 사람(오늘 원래 교번이 14d 같은 일반 근무)도 "전날 야간 충당" 줄로 넣어요.
    // 🚆 전날 임시열차(임시2)를 맡았고 오늘 그 끝부분(임시2~)이 장부에 있으면, 야간처럼 오늘 이어서 해요
    const tempCarry_ = pf => !!pf && isSpecialFillCode_(branch, pf) && !/~$/.test(String(pf).trim()) && needs.some(n => n.special && n.dia === String(pf).trim() + "~");
    const carriesNight_ = pf => !!pf && (isNightShiftCode(pf, branch) && !/^대/.test(pf) || tempCarry_(pf));
    const inRows = new Set(rows.map(r => r.emp.name));
    people.forEach(p => {
      const pf = prevFillByName[p.emp.name];
      if (!pf || inRows.has(p.emp.name) || vacByName[p.emp.name]) return;
      if (carriesNight_(pf)) rows.push({
        ...p,
        key: "야_" + p.emp.name,
        group: "전일야간",
        label: p.code || "-"
      });
    });
    // 🚆 휴가장부에서 임시근무를 맡긴 사람 → 그 사람 줄(대기·S·휴충당)에 그 근무를 자동으로 채워요
    const selfTempByName_ = {};
    recs.filter(isSelfTemp_).forEach(r => {
      selfTempByName_[r.name] = String(changedCode[r.name] || r.dia || "").trim();
    });
    rows.forEach(r => {
      const v = vacByName[r.emp.name];
      const pf = prevFillByName[r.emp.name] || "";
      if (v) {
        r.locked = true;
        r.fill = "又";
        r.note = v.vacationType;
      } else if (selfTempByName_[r.emp.name]) {
        r.locked = true;
        r.fill = selfTempByName_[r.emp.name];
      } else if (r.hyuDia) {
        r.locked = true;
        r.fill = r.hyuDia;
      } else if (carriesNight_(pf)) {
        // 전날 야간(뒤에 ~ 짝이 있는 교번)을 충당했으면 오늘은 그 비번(예: 29~)을 이어서 해요
        r.locked = true;
        r.fill = tempCarry_(pf) ? String(pf).trim() + "~" : nightDiaToOffDutyDia(pf);
        if (tempCarry_(pf)) r.tempCarry = true;
        r.nightCarry = true;
        r.carryFrom = pf;
      } else if (r.off) {
        r.locked = true;
        if (pf && !["대기", "대기확정", "又", "대기휴무", ""].includes(pf) && !/^대/.test(pf)) {
          // 야간대기가 전날 주간을 충당했을 때만 "전일 16d 충당 · 대기휴무"
          r.fill = "대기휴무";
          r.note = `전일 ${pf} 충당`;
        } else {
          r.fill = "";
        }
      } else {
        const sv = saved[r.key] && saved[r.key].name === r.emp.name ? saved[r.key].fill : "대기";
        r.fill = draft[r.key] !== undefined ? draft[r.key] : sv || "대기";
      }
      // 📝 줄마다 적는 비고 (예: "김정현과 상호협의") - 문서 출력 비고 칸에 나와요
      const rnk = "__rn_" + r.key;
      r.userNote = String(draft[rnk] !== undefined ? draft[rnk] : saved[r.key] && saved[r.key].name === r.emp.name && saved[r.key].userNote || "");
    });
    // 🆕 충당2 - 충당1 사람의 오늘 원래 교번(예: 14d)이 비니까, 그 교번도 채워야 할 목록에 넣어요
    // (원래 교번이 대기·대기비번·~비번·휴·S면 비는 근무가 없어서 넣지 않아요)
    rows.forEach(r => {
      if (!r.nightCarry) return;
      const c = String(r.code || "").trim();
      if (!c || /^대/.test(c) || /~$/.test(c) || isRestDia(c) || sCodes.includes(c)) return;
      if (needs.some(n => n.dia === c)) return;
      needs.push({
        dia: c,
        name: r.emp.name,
        type: `전일 ${r.carryFrom} 야간`,
        noNeed: false,
        rest: false,
        vacancy: true
      });
    });
    needs = needs.sort((a, b) => {
      const ra = diaRank(a.dia),
        rb = diaRank(b.dia);
      return ra[0] - rb[0] || ra[1] - rb[1] || a.dia.localeCompare(b.dia);
    });
    const isFill = f => f && !["대기", "대기확정", "又", "대기휴무"].includes(f);
    const covered = new Set(rows.map(r => r.fill).filter(isFill));
    const needDias = needs.filter(n => !n.noNeed).map(n => n.dia);
    const missing = needDias.filter(d => !covered.has(d));
    // 모든 휴가는 운용이 휴가승인신청에서 "확인"을 눌러야 끝난 걸로 봐요 (보통 2일 전에 확인)
    const unconfirmed = needs.filter(n => !n.vacancy && !n.special && !n.confirmed).map(n => n.dia || "미지정");
    // 대기 줄은 교번을 고르거나 "대기 확정"을 골라야 충당이 끝난 걸로 봐요 (미정이 남아 있으면 확정 안 됨)
    const undecided = rows.filter(r => r.group === "대기" && !r.off && !r.locked && (!r.fill || r.fill === "대기")).map(r => `${r.label} ${r.emp.name}`);
    // 휴가자별로 끝났는지 (충당 + 운용 확인) - "7명 중 3명 확정" 표시용
    const rowOfFill = {};
    rows.forEach(r => {
      if (isFill(r.fill)) rowOfFill[r.fill] = r;
    });
    const doneCount = needs.filter(n => {
      if (n.vacancy || !n.confirmed) return false;
      if (n.noNeed) return true;
      const fr = rowOfFill[n.dia];
      if (!fr) return false;
      if (fr.nightCarry) {
        const vac = needs.find(x => x.vacancy && x.name === fr.emp.name);
        if (vac && !covered.has(vac.dia)) return false;
      }
      return true;
    }).length;
    return {
      recs,
      needs,
      rows,
      needDias,
      missing,
      covered,
      isFill,
      unconfirmed,
      doneCount,
      undecided,
      changes,
      opsLeaves,
      memo,
      manualNoNeed,
      // 그날 처리할 건수 = 휴가자 + 🚆 임시·특수 근무 (휴가자가 없어도 임시열차만 있으면 보여야 해요)
      count: needs.filter(n => !n.vacancy).length,
      done: needs.filter(n => !n.vacancy).length > 0 && missing.length === 0 && unconfirmed.length === 0 && undecided.length === 0
    };
  };
  const isDirty = dateStr => !!(drafts[dateStr] && Object.keys(drafts[dateStr]).length);
  const anyDirty = () => Object.keys(drafts).some(isDirty);
  // 🔗 어떤 날을 저장하면, 이미 저장돼 있는 다음 날의 "자동 줄"(전날 야간 이어서 하는 비번·대기휴무 등)도 같이 맞춰요
  //    예) 12/9 대6이 노조로 빠지면 12/10 대6~의 "22~ 연속"이 저절로 지워져요 (교번앱에도 바로 반영)
  const syncNextDayAuto_ = (dateStr, asDraft) => {
    try {
      const nd = addDays(dateStr, 1);
      const ns = fillDays[nd];
      if (!ns || !ns.savedBy || !ns.rows) return;
      const nday = buildDay(nd, true);
      const out = r => ({
        code: r.code || "",
        label: r.label || "",
        name: r.emp.name,
        empId: r.emp.id || "",
        fill: r.fill || "",
        auto: true,
        ...(r.note ? {
          note: r.note
        } : {}),
        ...(r.nightCarry && r.carryFrom ? {
          carry: r.carryFrom
        } : {})
      });
      const newRows = {
        ...ns.rows
      };
      let changed = false;
      Object.keys(newRows).forEach(k => {
        const old = newRows[k];
        if (!old || !old.auto) return;
        const live = nday.rows.find(x => x.key === k);
        if (!live || !live.locked || live.fill === "又") {
          delete newRows[k];
          changed = true;
        }
      });
      nday.rows.forEach(r => {
        if (!r.locked || r.fill === "又") return;
        const o = out(r);
        if (newRows[r.key] && newRows[r.key].userNote) o.userNote = newRows[r.key].userNote;
        if (JSON.stringify(newRows[r.key] || null) !== JSON.stringify(o)) {
          newRows[r.key] = o;
          changed = true;
        }
      });
      if (!changed) return;
      // 💾 오늘을 임시저장하면 내일도 임시본으로, 내일이 이미 임시본이면 임시본만 고쳐요 (교번앱·알림은 확정 때)
      const nDraft = !!(asDraft || ns.draft);
      const ndata = nDraft ? {
        ...ns,
        rows: newRows,
        missing: nday.missing,
        draft: true,
        pub: ns.draft ? ns.pub || null : fillStrip_(ns),
        draftAt: ns.draft && ns.draftAt ? ns.draftAt : new Date().toISOString()
      } : {
        ...ns,
        rows: newRows,
        missing: nday.missing
      };
      window.FillAPI.saveDay(branch, nd, ndata).then(() => {
        if (!nDraft) sendFillPush_(branch, nd, ns.rows, newRows, fillPushAllow_);
        setFillDays(prev => ({
          ...prev,
          [nd]: ndata
        }));
      }).catch(err => console.warn("다음 날 자동 줄 맞추기 실패:", err));
    } catch (err) {
      console.warn("다음 날 자동 줄 맞추기 실패:", err);
    }
  };
  const handleSave = (dateStr, asDraft) => {
    if (!asDraft && !confirm(`${dateStr} 충당을 확정할까요?\n\n기관사 교번앱에 바로 반영되고 충당 알림이 가요.`)) return;
    if (!shiftOf(dateStr)) {
      alert("운용 조(갑·을·병)를 먼저 골라주세요.");
      return;
    }
    const day = buildDay(dateStr, true);
    // 임시·특수(임시1~4, 시운전 등)는 여러 명이 같이 해도 돼요 - 휴가자 교번만 겹치는지 봐요
    const picked = day.rows.filter(r => !r.locked && day.isFill(r.fill) && day.needDias.includes(r.fill)).map(r => r.fill);
    const dup = picked.find((f, i) => picked.indexOf(f) !== i);
    if (dup) {
      alert(`${dup} 교번을 두 사람에게 지정했어요. 한 교번은 한 사람만 충당할 수 있어요.`);
      return;
    }
    const rowsOut = {};
    day.rows.forEach(r => {
      if (r.fill === "又") return;
      rowsOut[r.key] = {
        code: r.code || "",
        label: r.label || "",
        name: r.emp.name,
        empId: r.emp.id || "",
        fill: r.fill || "",
        ...(r.locked ? {
          auto: true
        } : {}),
        ...(r.note ? {
          note: r.note
        } : {}),
        // 🌙 전날 야간을 이어서 하는 줄이면 어제 교번을 적어둬요 (교번앱에 "🌙21d 연속"으로 보여요)
        ...(r.nightCarry && r.carryFrom ? {
          carry: r.carryFrom
        } : {}),
        ...(String(r.userNote || "").trim() ? {
          userNote: String(r.userNote).trim()
        } : {})
      };
    });
    // 그날 휴가자 명단 - 교번앱 전체 화면에서 휴가자 칸을 흐리게 보여주는 데 써요
    const vacsOut = {};
    day.recs.filter(v => v.status !== "취소됨" && v.name && !v.hyuLinkId).forEach(v => { // 🔗 휴충당으로 연결된 기록은 교번앱에 휴가자로 안 보내요 (충당 교번으로 나가요)
      vacsOut[v.name] = {
        type: v.vacationType || "",
        dia: v.dia || ""
      };
    });
    const data = {
      rows: rowsOut,
      changes: day.changes || [],
      opsLeaves: day.opsLeaves || [],
      memo: String(day.memo || "").trim(),
      manualNoNeed: day.manualNoNeed || {},
      vacs: vacsOut,
      missing: day.missing,
      savedAt: new Date().toISOString(),
      savedBy: confirmerOf(dateStr),
      // 실제로 저장 버튼을 누른 사람 (확인자를 다른 운용원으로 골랐을 때도 남겨둬요)
      shift: shiftOf(dateStr),
      savedByUser: currentUser.name
    };
    setSavingDate(dateStr);
    // 💾 알림은 "교번앱에 나가 있던 것(마지막 확정본)"과 비교해서 보내요
    const prevDay = fillDays[dateStr] || null;
    const prevPub = fillPubOf_(prevDay);
    const oldRows = prevPub && prevPub.rows || {};
    const saveData = asDraft ? {
      ...data,
      draft: true,
      pub: prevPub ? fillStrip_(prevPub) : null,
      draftAt: new Date().toISOString(),
      draftBy: currentUser.name
    } : data;
    window.FillAPI.saveDay(branch, dateStr, saveData).then(() => {
      if (!asDraft) {
        sendFillPush_(branch, dateStr, oldRows, rowsOut, fillPushAllow_);
        sendChangePush_(branch, dateStr, prevPub && prevPub.changes || [], data.changes, fillPushAllow_);
      }
      setFillDays(prev => ({
        ...prev,
        [dateStr]: saveData
      }));
      syncNextDayAuto_(dateStr, asDraft);
      setDrafts(prev => {
        const n = {
          ...prev
        };
        delete n[dateStr];
        return n;
      });
      if (asDraft) {
        alert(`${dateStr} 임시저장했어요.\n운용끼리만 보여요 · 교번앱에는 확정할 때 나가요.`);
        return;
      }
      alert(day.missing.length || day.undecided.length ? `${dateStr} 저장했어요.${day.missing.length ? `\n아직 충당 안 된 교번: ${day.missing.join(", ")}` : ""}${day.undecided.length ? `\n아직 안 정한 대기: ${day.undecided.join(", ")}` : ""}` : `${dateStr} 저장했어요. 모두 충당됐어요 ✅`);
    }).catch(err => alert("저장 실패: " + (err && err.message ? err.message : err))).finally(() => setSavingDate(null));
  };
  // 🆕 테스트 정리용 - 슈퍼관리자(권재림)만 보여요. 운용 협의 후 실사용 전에 없앨 예정
  const canClearFill = !!(window.FillAPI && window.FillAPI.deleteDay);
  const handleClearDay = dateStr => {
    if (!confirm(`${dateStr} 충당 기록을 지울까요?\n(휴가·휴충당 기록은 그대로예요. 충당 지정만 지워져요)`)) return;
    const oldRows = fillDays[dateStr] && fillDays[dateStr].rows || {};
    window.FillAPI.deleteDay(branch, dateStr).then(() => {
      sendFillPush_(branch, dateStr, oldRows, {});
      setFillDays(prev => {
        const n = {
          ...prev
        };
        delete n[dateStr];
        return n;
      });
      setDrafts(prev => {
        const n = {
          ...prev
        };
        delete n[dateStr];
        return n;
      });
      alert(`${dateStr} 충당 기록을 지웠어요.`);
    }).catch(err => alert("지우기 실패: " + (err && err.message ? err.message : err)));
  };
  const closeDetail = () => {
    if (anyDirty() && !confirm("저장하지 않은 변경이 있어요. 닫을까요?")) return;
    setDrafts({});
    setSelectedDate(null);
    win.reset();
  };
  const moveDate = (delta, skipConfirm) => {
    if (!selectedDate) return;
    const k = addDays(selectedDate, delta);
    const y = parseInt(k.slice(0, 4), 10);
    const m = parseInt(k.slice(5, 7), 10) - 1;
    if (y !== viewYear || m !== viewMonth) {
      if (!skipConfirm && anyDirty() && !confirm("저장하지 않은 변경이 있어요. 다른 달로 넘어갈까요?")) return;
      setDrafts({});
      setViewYear(y);
      setViewMonth(m);
    }
    setSelectedDate(k);
  };
  // 휴대폰 - 좌우로 밀어서 넘기기 (휴충당 화면과 같은 슬라이드 효과)
  const slideGo_ = (setX, setTr, width, dir, action) => {
    setTr(true);
    setX(-dir * width); // 지금 화면이 밖으로 빠져나가고
    setTimeout(() => {
      action();
      setTr(false);
      setX(dir * width); // 새 화면을 반대편 밖에 두었다가
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setTr(true);
          setX(0); // 안으로 밀려 들어와요
        });
      });
    }, 220);
  };
  const handleFsTouchStart = e => {
    fsTouchX.current = e.touches[0].clientX;
    setFsSlideTr(false);
  };
  const handleFsTouchMove = e => {
    if (fsTouchX.current == null) return;
    setFsSlideX(e.touches[0].clientX - fsTouchX.current);
  };
  const handleFsTouchEnd = () => {
    if (fsTouchX.current == null) return;
    fsTouchX.current = null;
    const dx = fsSlideX;
    if (Math.abs(dx) > 60) {
      const dir = dx < 0 ? 1 : -1;
      slideGo_(setFsSlideX, setFsSlideTr, fsGridRef.current ? fsGridRef.current.offsetWidth : 320, dir, () => changeMonth(dir));
    } else {
      setFsSlideTr(true);
      setFsSlideX(0);
    }
  };
  const handleFsDayTouchStart = e => {
    fsDayTouchX.current = e.touches[0].clientX;
    setFsDaySlideTr(false);
  };
  const handleFsDayTouchMove = e => {
    if (fsDayTouchX.current == null) return;
    setFsDaySlideX(e.touches[0].clientX - fsDayTouchX.current);
  };
  const handleFsDayTouchEnd = () => {
    if (fsDayTouchX.current == null) return;
    fsDayTouchX.current = null;
    const dx = fsDaySlideX;
    if (Math.abs(dx) > 60 && selectedDate) {
      const dir = dx < 0 ? 1 : -1;
      const k = addDays(selectedDate, dir);
      const crossMonth = parseInt(k.slice(0, 4), 10) !== viewYear || parseInt(k.slice(5, 7), 10) - 1 !== viewMonth;
      if (crossMonth && anyDirty() && !confirm("저장하지 않은 변경이 있어요. 다른 달로 넘어갈까요?")) {
        setFsDaySlideTr(true);
        setFsDaySlideX(0);
        return;
      }
      slideGo_(setFsDaySlideX, setFsDaySlideTr, fsDayRef.current ? fsDayRef.current.offsetWidth : 320, dir, () => moveDate(dir, true));
    } else {
      setFsDaySlideTr(true);
      setFsDaySlideX(0);
    }
  };
  const tagStyle = group => ({
    fontSize: "12px",
    fontWeight: 800,
    width: "44px",
    flex: "none",
    textAlign: "center",
    padding: "3px 0",
    borderRadius: "6px",
    background: group === "S" ? "#EEEDFE" : group === "휴충당" ? "#E1F5EE" : group === "전일야간" ? "#FAEEDA" : "#E6F1FB",
    color: group === "S" ? "#3C3489" : group === "휴충당" ? "#085041" : group === "전일야간" ? "#633806" : "#0C447C"
  });

  // 하루치 칸 (휴대폰은 이것 하나, PC는 전날·당일·다음날 3개)
  // 🔄 교번변경 칸 - 평소엔 "+ 교번변경 추가" 버튼만, 입력하면 목록으로
  // 👷 내근유고 입력 - 운용원 휴가 등을 그날 기록으로 남겨요 (문서 출력에 나와요)
  const renderOps_ = (dateStr, day) => {
    const list = day.opsLeaves || [];
    const form = opsForm && opsForm.date === dateStr ? opsForm : null;
    const mgrNames = (managers || []).filter(m => m.branch === branch).map(m => m.name).filter((n, i, a) => n && a.indexOf(n) === i).sort((a, b) => a.localeCompare(b, "ko"));
    const inp = {
      ...modal.input,
      padding: "6px 8px",
      fontSize: "14px",
      marginBottom: 0,
      minWidth: 0,
      boxSizing: "border-box"
    };
    const add = () => {
      const name = String(form.custom ? form.customName || "" : form.name || "").trim().slice(0, 10);
      const type = String(form.type || "").trim();
      if (!name) {
        alert("이름을 골라주세요.");
        return;
      }
      if (!type) {
        alert("휴가명을 골라주세요.");
        return;
      }
      if (list.some(o => o.name === name)) {
        alert(`${name}은(는) 이미 들어가 있어요.`);
        return;
      }
      setOpsDraft_(dateStr, [...list, {
        name,
        type,
        ...(String(form.memo || "").trim() ? {
          memo: String(form.memo).trim().slice(0, 12)
        } : {})
      }]);
      setOpsForm({
        date: dateStr,
        name: "",
        custom: false,
        typeCustom: false,
        type: "",
        memo: ""
      });
    };
    return /*#__PURE__*/React.createElement("div", {
      style: {
        border: "1px solid #F0C27B",
        background: "#FFF8EC",
        borderRadius: "10px",
        padding: "10px",
        marginTop: "10px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        marginBottom: list.length || form ? "6px" : 0
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "14px",
        fontWeight: 800,
        color: "#8a5300"
      }
    }, "👷 내근유고", list.length > 0 && /*#__PURE__*/React.createElement("span", {
      style: {
        fontWeight: 400,
        fontSize: "12px",
        color: "#a87a3a"
      }
    }, ` (${list.length}명)`)), !form && /*#__PURE__*/React.createElement("button", {
      type: "button",
      onClick: () => setOpsForm({
        date: dateStr,
        name: "",
        custom: false,
        type: "",
        memo: ""
      }),
      style: {
        fontSize: "13px",
        fontWeight: 800,
        color: "#8a5300",
        background: "#fff",
        border: "1px solid #F0C27B",
        borderRadius: "8px",
        padding: "4px 10px",
        cursor: "pointer"
      }
    }, "+ 추가")), list.map((o, i) => /*#__PURE__*/React.createElement("div", {
      key: o.name + i,
      style: {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        padding: "5px 0",
        borderBottom: "1px solid #f3e2c4"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        fontSize: "14px",
        fontWeight: 800,
        color: "#1b3a5c"
      }
    }, o.name), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "13px",
        color: "#555"
      }
    }, o.type, o.memo ? ` (${o.memo})` : ""), /*#__PURE__*/React.createElement("button", {
      type: "button",
      onClick: () => setOpsDraft_(dateStr, list.filter((_, k) => k !== i)),
      style: {
        background: "none",
        border: "none",
        color: "#c62828",
        fontSize: "14px",
        cursor: "pointer",
        padding: "0 4px"
      }
    }, "✕"))), form && /*#__PURE__*/React.createElement("div", {
      style: {
        marginTop: "8px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: "6px"
      }
    }, form.custom ? /*#__PURE__*/React.createElement("input", {
      value: form.customName || "",
      maxLength: 10,
      placeholder: "이름 직접 입력",
      onChange: e => setOpsForm({
        ...form,
        customName: e.target.value
      }),
      style: {
        ...inp,
        flex: 1.2
      }
    }) : /*#__PURE__*/React.createElement("select", {
      value: form.name || "",
      onChange: e => e.target.value === "__custom" ? setOpsForm({
        ...form,
        custom: true,
        customName: ""
      }) : setOpsForm({
        ...form,
        name: e.target.value
      }),
      style: {
        ...inp,
        flex: 1.2
      }
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "이름 선택"), mgrNames.filter(n => !list.some(o => o.name === n)).map(n => /*#__PURE__*/React.createElement("option", {
      key: n,
      value: n
    }, n)), /*#__PURE__*/React.createElement("option", {
      value: "__custom"
    }, "✏️ 직접 입력")), form.typeCustom ? /*#__PURE__*/React.createElement("input", {
      value: form.type || "",
      maxLength: 10,
      placeholder: "휴가명 직접 입력",
      onChange: e => setOpsForm({
        ...form,
        type: e.target.value
      }),
      style: {
        ...inp,
        flex: 1
      }
    }) : /*#__PURE__*/React.createElement("select", {
      value: form.type || "",
      onChange: e => e.target.value === "__custom" ? setOpsForm({
        ...form,
        typeCustom: true,
        type: ""
      }) : setOpsForm({
        ...form,
        type: e.target.value
      }),
      style: {
        ...inp,
        flex: 1
      }
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "휴가명"), [...VACATION_TYPES, "교육", "출장", "기타"].filter((t, i, a) => a.indexOf(t) === i).map(t => /*#__PURE__*/React.createElement("option", {
      key: t,
      value: t
    }, t)), /*#__PURE__*/React.createElement("option", {
      value: "__custom"
    }, "✏️ 직접 입력"))), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: "6px",
        marginTop: "6px"
      }
    }, /*#__PURE__*/React.createElement("input", {
      value: form.memo || "",
      maxLength: 12,
      placeholder: "메모 (예: 야7) - 없으면 비워두세요",
      onChange: e => setOpsForm({
        ...form,
        memo: e.target.value
      }),
      style: {
        ...inp,
        flex: 1
      }
    }), /*#__PURE__*/React.createElement("button", {
      type: "button",
      onClick: add,
      style: {
        fontSize: "13px",
        fontWeight: 800,
        color: "#fff",
        background: "#b26a00",
        border: "none",
        borderRadius: "8px",
        padding: "6px 12px",
        cursor: "pointer"
      }
    }, "+ 추가"), /*#__PURE__*/React.createElement("button", {
      type: "button",
      onClick: () => setOpsForm(null),
      style: {
        fontSize: "13px",
        color: "#666",
        background: "#fff",
        border: "1px solid #ccc",
        borderRadius: "8px",
        padding: "6px 8px",
        cursor: "pointer"
      }
    }, "닫기")), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "11px",
        color: "#a87a3a",
        marginTop: "6px"
      }
    }, "기록용이에요 · 아래 저장을 눌러야 저장돼요 · 문서 출력에 나와요")));
  };
  // 📝 비고 입력 - 특별한 사유·전달사항 (문서 출력 맨 아래에 나와요)
  const renderMemo_ = (dateStr, day) => /*#__PURE__*/React.createElement("div", {
    style: {
      border: "1px solid #c9c4b8",
      background: "#FAF9F5",
      borderRadius: "10px",
      padding: "10px",
      marginTop: "10px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "14px",
      fontWeight: 800,
      color: "#444",
      marginBottom: "6px"
    }
  }, "📝 비고"), /*#__PURE__*/React.createElement("textarea", {
    value: day.memo || "",
    maxLength: 200,
    rows: 2,
    placeholder: "특별한 사유·전달사항 (예: 병가 기간, 임시열차 운행 등)",
    onChange: e => setDrafts(prev => ({
      ...prev,
      [dateStr]: {
        ...(prev[dateStr] || {}),
        __memo: e.target.value
      }
    })),
    style: {
      width: "100%",
      boxSizing: "border-box",
      border: "1px solid #ccc",
      borderRadius: "8px",
      padding: "8px",
      fontSize: "14px",
      lineHeight: 1.5,
      resize: "vertical",
      fontFamily: "inherit"
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "11px",
      color: "#888",
      marginTop: "4px"
    }
  }, "기록용이에요 · 아래 저장을 눌러야 저장돼요 · 문서 출력에 나와요"));
  const renderChanges_ = (dateStr, day) => {
    const list = day.changes || [];
    const form = changeForm && changeForm.date === dateStr ? changeForm : null;
    const opts = branchEmployees.map(e => ({
      name: e.name,
      code: codeOn(e, dateStr)
    })).filter(x => x.code).sort((x, y) => x.name.localeCompare(y.name, "ko"));
    const used = new Set();
    list.forEach(c => {
      if (c.a) used.add(c.a.name);
      if (c.b) used.add(c.b.name);
    });
    const codeOfName = nm => (opts.find(o => o.name === nm) || {}).code || "";
    const sel = (value, onChange, exclude) => /*#__PURE__*/React.createElement("select", {
      value: value,
      onChange: e => onChange(e.target.value),
      style: {
        ...modal.input,
        width: "100%",
        padding: "6px 8px",
        fontSize: "14px",
        marginBottom: "6px"
      }
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "사람 선택"), opts.filter(o => !used.has(o.name) && o.name !== exclude).map(o => /*#__PURE__*/React.createElement("option", {
      key: o.name,
      value: o.name
    }, o.name, " (", o.code, ")")));
    const addChange = () => {
      const a = form.a,
        b = form.b,
        to = String(form.to || "").trim();
      if (!a) return alert("사람을 골라주세요.");
      let item;
      if (form.type === "swap") {
        if (!b) return alert("맞바꿀 두 번째 사람을 골라주세요.");
        item = {
          type: "swap",
          a: {
            name: a,
            code: codeOfName(a)
          },
          b: {
            name: b,
            code: codeOfName(b)
          }
        };
      } else {
        if (!to) return alert("바꿀 교번을 골라주세요.");
        item = {
          type: "set",
          a: {
            name: a,
            code: codeOfName(a)
          },
          to
        };
      }
      setChangesDraft_(dateStr, [...list, item]);
      setChangeForm(null);
    };
    const allCodes = [...new Set([...opts.map(o => o.code), "임시1", "임시2", "임시3", "임시4"])];
    return /*#__PURE__*/React.createElement("div", {
      style: {
        marginTop: "12px"
      }
    }, list.length > 0 && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "14px",
        fontWeight: 800,
        color: "#185FA5",
        marginBottom: "6px"
      }
    }, "🔄 교번변경 ", list.length, "건"), list.map((c, i) => /*#__PURE__*/React.createElement("div", {
      key: i,
      style: {
        padding: "8px 10px",
        background: "#E6F1FB",
        borderRadius: "8px",
        marginBottom: "6px",
        color: "#0C447C"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        fontSize: "14px"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1
      }
    }, /*#__PURE__*/React.createElement("b", null, c.a.name), " ", c.a.code, c.type === "swap" ? /*#__PURE__*/React.createElement(React.Fragment, null, " ⇄ ", /*#__PURE__*/React.createElement("b", null, c.b.name), " ", c.b.code) : ` → ${c.to}`), /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#c62828",
        cursor: "pointer",
        fontWeight: 800,
        padding: "0 4px"
      },
      onClick: () => {
        if (confirm("이 교번변경을 지울까요? (저장해야 반영돼요)")) setChangesDraft_(dateStr, list.filter((_, j) => j !== i));
      }
    }, "✕")), renderChangeResult_(c, false))), form ? /*#__PURE__*/React.createElement("div", {
      style: {
        border: "1px solid #85B7EB",
        borderRadius: "10px",
        padding: "10px",
        background: "#fff"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: "6px",
        marginBottom: "8px"
      }
    }, [["swap", "⇄ 두 사람 맞바꾸기"], ["set", "→ 한 사람만 변경"]].map(([t, l]) => /*#__PURE__*/React.createElement("div", {
      key: t,
      onClick: () => setChangeForm({
        ...form,
        type: t
      }),
      style: {
        flex: 1,
        textAlign: "center",
        padding: "7px",
        borderRadius: "8px",
        fontSize: "13px",
        fontWeight: form.type === t ? 800 : 400,
        cursor: "pointer",
        background: form.type === t ? "#E6F1FB" : "#f4f5f7",
        border: form.type === t ? "2px solid #378ADD" : "1px solid #ddd",
        color: form.type === t ? "#0C447C" : "#555"
      }
    }, l))), sel(form.a || "", v => setChangeForm({
      ...form,
      a: v
    }), form.b), form.type === "swap" ? sel(form.b || "", v => setChangeForm({
      ...form,
      b: v
    }), form.a) : /*#__PURE__*/React.createElement("div", {
      style: {
        marginBottom: "6px"
      }
    }, /*#__PURE__*/React.createElement(SpecialCodeSelect, {
      value: form.to || "",
      options: [{
        value: "",
        label: "바꿀 교번 선택"
      }, ...allCodes.filter(c => c !== codeOfName(form.a)).map(c => ({
        value: c,
        label: c
      }))],
      onChange: v => setChangeForm({
        ...form,
        to: v
      }),
      style: {
        ...modal.input,
        width: "100%",
        padding: "6px 8px",
        fontSize: "14px"
      }
    })), form.a && (form.type === "swap" ? form.b : form.to) && /*#__PURE__*/React.createElement("div", {
      style: {
        background: "#f4f6fa",
        borderRadius: "8px",
        padding: "6px 8px",
        fontSize: "13px",
        color: "#1b3a5c",
        marginBottom: "6px"
      }
    }, form.type === "swap" ? `${form.a} ${codeOfName(form.a)} → ${codeOfName(form.b)} · ${form.b} ${codeOfName(form.b)} → ${codeOfName(form.a)}` : `${form.a} ${codeOfName(form.a)} → ${form.to}`), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: "6px"
      }
    }, /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.primaryButton,
        margin: 0,
        flex: 1,
        background: "#185FA5"
      },
      onClick: addChange
    }, "추가"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        margin: 0,
        flex: 1
      },
      onClick: () => setChangeForm(null)
    }, "닫기"))) : /*#__PURE__*/React.createElement("div", {
      onClick: () => setChangeForm({
        date: dateStr,
        type: "swap",
        a: "",
        b: "",
        to: ""
      }),
      style: {
        border: "1px dashed #85B7EB",
        borderRadius: "10px",
        padding: "8px",
        textAlign: "center",
        fontSize: "13px",
        fontWeight: 800,
        color: "#185FA5",
        cursor: "pointer"
      }
    }, "🔄 + 교번변경 추가 (해당 있을 때만)"));
  };
  // ✋ 충당 불필요 수동 처리 창 - 저장 버튼을 눌러야 실제로 저장돼요 (다른 입력과 같아요)
  const renderManualEdit_ = day => {
    const m = manualEdit;
    if (!m) return null;
    const apply = remove => {
      const cur = {
        ...(day.manualNoNeed || {})
      };
      if (remove) delete cur[m.key];else cur[m.key] = String(m.reason || "").trim();
      setDrafts(prev => ({
        ...prev,
        [m.dateStr]: {
          ...(prev[m.dateStr] || {}),
          __manual: cur
        }
      }));
      setManualEdit(null);
    };
    const btn = (label, onClick, primary) => /*#__PURE__*/React.createElement("button", {
      onClick,
      style: {
        display: "block",
        width: "100%",
        padding: "11px",
        marginTop: "8px",
        borderRadius: "10px",
        border: primary ? "none" : "1px solid #ccc",
        background: primary ? "#1b3a5c" : "#fff",
        color: primary ? "#fff" : "#333",
        fontSize: "15px",
        fontWeight: 800,
        cursor: "pointer"
      }
    }, label);
    return /*#__PURE__*/React.createElement("div", {
      key: "manual-edit",
      onClick: () => setManualEdit(null),
      style: {
        position: "fixed",
        inset: 0,
        zIndex: 10050,
        background: "rgba(0,0,0,0.4)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      onClick: e => e.stopPropagation(),
      style: {
        background: "#fff",
        borderRadius: "14px",
        padding: "16px",
        width: "100%",
        maxWidth: "380px",
        color: "#222"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "16px",
        fontWeight: 800,
        marginBottom: "4px"
      }
    }, m.label), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "13px",
        color: "#777",
        marginBottom: "10px"
      }
    }, "메울 근무가 없는 경우에만 써요 · 처리 후 저장을 눌러 주세요"), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "13px",
        color: "#555",
        marginBottom: "4px"
      }
    }, "사유 (문서 유고내역에 나와요)"), /*#__PURE__*/React.createElement("input", {
      value: m.reason || "",
      maxLength: 30,
      placeholder: "예: 전병석 이어서 근무",
      onChange: e => setManualEdit({
        ...m,
        reason: e.target.value
      }),
      style: {
        width: "100%",
        boxSizing: "border-box",
        padding: "10px",
        fontSize: "15px",
        border: "1px solid #ccc",
        borderRadius: "8px"
      }
    }), btn(m.has ? "又 사유 고치기" : "又 충당 불필요로 처리", () => apply(false), true), m.has && btn("↩️ 처리 취소 (다시 미충당으로)", () => apply(true)), btn("닫기", () => setManualEdit(null))));
  };
  // 💾 그날 충당표가 임시저장인지 확정인지 (날짜 화면 맨 위)
  const renderPubStatus_ = dateStr => {
    const d = fillDays[dateStr];
    if (!d || !d.savedAt && !d.draft) return null;
    const hm = iso => {
      try {
        const t = new Date(iso);
        return `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
      } catch (e) {
        return "";
      }
    };
    const box = (bg, bd, color, title, sub) => /*#__PURE__*/React.createElement("div", {
      style: {
        background: bg,
        border: `1px solid ${bd}`,
        borderRadius: "10px",
        padding: "8px 12px",
        marginBottom: "8px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "14px",
        fontWeight: 800,
        color
      }
    }, title), sub && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        color,
        opacity: 0.85,
        marginTop: "2px"
      }
    }, sub));
    if (d.draft && d.pub) return box("#FAEEDA", "#EF9F27", "#633806", "✏️ 확정 후 고친 내용이 임시저장돼 있어요", `교번앱에는 전에 확정한 내용이 보여요 · 다시 확정하면 바뀌어요${d.draftBy ? ` (${hm(d.draftAt)} ${d.draftBy})` : ""}`);
    if (d.draft) return box("#FAEEDA", "#EF9F27", "#633806", "💾 임시저장 · 아직 교번앱에 안 나갔어요", d.draftBy ? `${hm(d.draftAt)} ${d.draftBy} 임시저장` : "");
    return box("#E6F4EA", "#9FD3AE", "#1b6e3a", `📢 확정 · 교번앱 반영됨${d.shift ? ` (${d.shift} ${hm(d.savedAt)})` : ""}`, "");
  };
  const renderDayColumn = (dateStr, isMain) => {
    const day = buildDay(dateStr, true);
    const headerColor = dateHeaderColor(dateStr, holidaySet);
    const nameOfDia = {};
    day.needs.forEach(n => {
      if (n.selfTemp) return; // 🚆 본인이 맡은 임시근무는 줄에 "임시3"만 보여요 (이름 중복 안 되게)
      if (!nameOfDia[n.dia]) nameOfDia[n.dia] = n.name;
    });
    const coveredBy = {};
    day.rows.forEach(r => {
      if (day.isFill(r.fill)) coveredBy[r.fill] = r.key;
    });
    // 대1·대2·대3·대4·대4~ → S1·S2… → 휴충당을 제목 없이 한 목록으로 (전날 야간 충당은 위쪽 비번 줄에 적어요)
    const groups = [["대기", ""], ["S", ""], ["휴충당", ""]];
    const saving = savingDate === dateStr;
    return /*#__PURE__*/React.createElement("div", {
      key: dateStr,
      style: {
        // PC 3칸 - 가운데(선택한 날)를 1.6배 넓게, 전날·다음날은 살짝 흐리게
        flex: isWide && isMain ? "1.6 1.6 0" : "1 1 0",
        minWidth: 0,
        boxSizing: "border-box",
        ...(isWide ? {
          height: "100%",
          overflowY: "auto",
          opacity: isMain ? 1 : 0.85,
          padding: "12px",
          borderRadius: "12px",
          background: isMain ? "#fff" : "#fafafa",
          border: isMain ? "2px solid #1b3a5c" : "1px solid #eee"
        } : {})
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        marginBottom: "8px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        flex: 1,
        fontSize: isMain ? "17px" : "15px",
        fontWeight: 800,
        color: headerColor
      }
    }, formatDateHeader(dateStr), !isMain && /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "11px",
        color: "#aaa",
        marginLeft: "6px"
      }
    }, dateStr < selectedDate ? "전날" : "다음날")), day.count > 0 && /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "12px",
        fontWeight: 800,
        color: "#fff",
        borderRadius: "999px",
        padding: "2px 10px",
        background: day.done ? "#1caa5c" : "#e08a20"
      }
    }, day.done ? `확정 ${day.count}` : day.doneCount > 0 ? `신청 ${day.count} · 확정 ${day.doneCount}` : `신청 ${day.count}`)), renderPubStatus_(dateStr), day.count === 0 ? /*#__PURE__*/React.createElement("div", {
      style: {
        textAlign: "center",
        color: "#aaa",
        padding: "20px 0"
      }
    }, "이 날은 휴가자가 없어요") : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
      style: {
        background: "#f4f5f7",
        borderRadius: "10px",
        padding: "6px 10px"
      }
    }, (() => {
      // 위쪽은 휴가 신청내역만 (교번 숫자순). 단, 비번(예: 26~)을 전날 야간 충당자가 이어서 하느라
      // 그 사람 원래 교번이 비면, 그 줄에 "오늘 채워야 할 교번"까지 붙여요: 26~ 이희수 (청휴) - 15d 조수진 (전일 26d 충당)
      const rowByFill = {};
      day.rows.forEach(r => {
        if (day.isFill(r.fill)) rowByFill[r.fill] = r;
      });
      const vacancyOf = {};
      day.needs.forEach(n => {
        if (n.vacancy) vacancyOf[n.name] = n;
      });
      const usedVacancy = new Set();
      const line = (key, dia, text, extra, state, hl, onTap) => {
        const color = state === "wait" ? "#b26a00" : state === "gray" ? "#888" : state === "ok" ? "#1b3a5c" : "#c62828";
        return /*#__PURE__*/React.createElement("div", {
          key,
          onClick: onTap || undefined,
          style: {
            cursor: onTap ? "pointer" : undefined,
            display: "flex",
            alignItems: "center",
            gap: "8px",
            padding: "4px 0",
            fontSize: "14px",
            color
          }
        }, /*#__PURE__*/React.createElement("span", {
          style: {
            fontWeight: 800,
            minWidth: "40px",
            color: state === "wait" ? "#b26a00" : state === "gray" ? "#888" : state === "ok" ? "#185FA5" : "#c62828",
            whiteSpace: "nowrap"
          }
        }, hyuMark_(hl, dia || "-")), /*#__PURE__*/React.createElement("span", {
          style: {
            flex: 1,
            minWidth: 0
          }
        }, hyuMark_(hl, text), extra && /*#__PURE__*/React.createElement("span", {
          style: {
            fontWeight: 700,
            color: state === "ok" ? "#185FA5" : "#c62828"
          }
        }, " - ", hyuMark_(hl, extra))), /*#__PURE__*/React.createElement("span", {
          style: {
            fontSize: "12px",
            fontWeight: 800,
            color: state === "wait" ? "#b26a00" : state === "gray" ? "#888" : state === "ok" ? "#0F6E56" : "#c62828",
            whiteSpace: "nowrap"
          }
        }, state === "wait" ? "확인 전" : state === "gray" ? "又" : state === "ok" ? "✓" : "미충당"));
      };
      const out = [];
      let lastGrp = null;
      yugoOrder_(day.needs).forEach((n, i) => {
        if (n.vacancy) return;
        // 휴가현황처럼 보장인원 포함 / 미포함으로 나눠서 보여줘요
        const grp = n.special ? "sp" : n.cap ? "cap" : "nocap";
        if (grp !== lastGrp) {
          lastGrp = grp;
          out.push(/*#__PURE__*/React.createElement("div", {
            key: "g" + grp,
            style: {
              fontSize: "11px",
              fontWeight: 800,
              color: grp === "cap" ? "#1caa5c" : "#888",
              margin: out.length ? "6px 0 1px" : "0 0 1px"
            }
          }, grp === "cap" ? "🟢 보장인원 포함" : grp === "nocap" ? "⚪ 보장인원 미포함" : "🚆 임시·특수 근무"));
        }
        const fr = !n.noNeed ? rowByFill[n.dia] : null;
        const vac = fr && fr.nightCarry ? vacancyOf[fr.emp.name] : null;
        let state = n.noNeed && !n.confirmed ? "wait" : n.noNeed && !n.rest ? "gray" : fr || n.rest ? "ok" : "miss";
        const notConfirmed = !n.confirmed;
        let extra = null;
        // 비번을 전날 야간 충당자가 이어서 하면 누가 하는지 적어요 (대4~·휴·일반 교번 모두)
        if (fr && fr.nightCarry) extra = `${fr.label} ${fr.emp.name} (전일 ${fr.carryFrom} 충당)`;
        // 🚚 자리 이동 첫날 비번은 이전 주인이 이어서
        if (n.seatCarry) extra = `${n.seatCarry} (전일 ${n.dia.replace(/~$/, "d")} 이어서)`;
        if (n.manual) extra = `${n.manualNote || "충당 불필요"} ✋`;
        if (vac) {
          usedVacancy.add(vac);
          // 그 사람 원래 교번(예: 15d)이 비면, 그걸 채워야 ✓
          state = rowByFill[vac.dia] ? "ok" : "miss";
        }
        // 충당은 됐어도 운용 확인 전이면 "확인 전"
        if (state === "ok" && notConfirmed) state = "wait";
        // 휴충당으로 메워진 줄은 연한 붉은색으로 표시해요
        const byHyu = fr && (fr.group === "휴충당" || fr.nightCarry && /^휴/.test(String(fr.code || ""))) || vac && rowByFill[vac.dia] && rowByFill[vac.dia].group === "휴충당";
        // ✋ 미충당 줄(또는 직접 처리한 줄)을 누르면 "충당 불필요" 처리 창
        const canManual = !n.special && !n.vacancy && (n.manual || state === "miss");
        const tap = canManual ? () => setManualEdit({
          dateStr,
          key: `${n.dia}|${n.name}`,
          label: n.name === n.type ? `${n.dia} ${n.name}` : `${n.dia} ${n.name} (${n.type})`,
          reason: n.manual ? n.manualNote : "",
          has: !!n.manual
        }) : null;
        out.push(line("n" + i, n.special ? "🚆 " + n.dia : n.dia, n.special && /~$/.test(n.dia) ? fr && fr.nightCarry ? extra : "" : n.special || n.name === n.type ? n.name : `${n.name} (${n.type})`, n.special ? null : extra, state, byHyu, tap));
      });
      // 비번 휴가 기록 없이 비게 된 교번이 있으면 맨 아래에
      day.needs.forEach((n, i) => {
        if (n.vacancy && !usedVacancy.has(n)) out.push(line("o" + i, n.dia, `${n.name} (${n.type} 충당)`, null, rowByFill[n.dia] ? "ok" : "miss"));
      });
      if (manualEdit && manualEdit.dateStr === dateStr) out.push(renderManualEdit_(day));
      return out;
    })()), day.rows.some(r => r.group === "대기" || r.group === "S" || r.group === "휴충당") && /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        marginTop: "12px",
        padding: "4px 0 6px",
        borderBottom: "2px solid #1b3a5c"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        fontSize: "12px",
        fontWeight: 800,
        color: "#1b3a5c"
      }
    }, "계획교번"), /*#__PURE__*/React.createElement("span", {
      style: {
        width: "150px",
        fontSize: "12px",
        fontWeight: 800,
        color: "#1b3a5c",
        textAlign: "right"
      }
    }, "충당교번")), groups.map(([g, title]) => {
      const list = day.rows.filter(r => r.group === g);
      if (!list.length) return null;
      // "전날 야간 충당" 줄은 자동이라 평소엔 접어두고, 눌러서 펼쳐 봐요
      const foldable = g === "전일야간";
      const folded = foldable && !showNightCarry;
      return /*#__PURE__*/React.createElement("div", {
        key: g,
        style: undefined
      }, title && /*#__PURE__*/React.createElement("div", {
        style: {
          fontSize: "12px",
          fontWeight: 800,
          color: "#888",
          margin: "12px 0 2px",
          ...(foldable ? {
            cursor: "pointer",
            userSelect: "none"
          } : {})
        },
        onClick: foldable ? () => setShowNightCarry(v => !v) : undefined
      }, foldable ? `${folded ? "▶" : "▼"} ${title} ${list.length}명${folded ? " · 눌러서 보기" : ""}` : title), !folded && list.map(r => {
        let right;
        if (r.locked) {
          const txt = r.tempCarry ? `${/^대\d+$/.test(String(r.code || "")) ? "又 · " : ""}🚆 ${r.fill} (전일 ${r.carryFrom} 충당)` : r.fill === "又" ? `又 · ${r.note || ""}` : r.fill === "대기휴무" ? `${r.note} · 대기휴무` : r.fill ? `${isSpecialFillCode_(branch, r.fill) ? "🚆 " : ""}${r.fill}${nameOfDia[r.fill] ? ` (${nameOfDia[r.fill]})` : ""}` : r.off && r.code ? r.code : "-"; // 야간대기 비번(대4~)이 전날 충당 없이 대기만 했으면 그대로 "대4~"
          right = /*#__PURE__*/React.createElement("div", {
            style: {
              fontSize: "13px",
              fontWeight: 700,
              color: r.fill === "又" || !r.fill || r.fill === "대기휴무" ? "#888" : isSpecialFillCode_(branch, r.fill) ? "#3C3489" : r.group === "휴충당" ? "#0F6E56" : "#185FA5",
              textAlign: "right"
            }
          }, hyuMark_(r.group === "휴충당" && txt !== "-", txt));
        } else {
          // "대기" = 아직 안 정함(미정), "대기확정" = 이날 실제로 대기 근무 (교번앱은 그대로, 알림은 가요)
          // 📌 이 날 등록된 근무(시운전·임시열차 등) - 누가 이미 맡았으면 이름을 같이 보여줘요
          const regDuties = registeredDuties_(vacs.filter(x => x.date === dateStr)).filter(c => !day.needDias.includes(c));
          const regLabel = c => {
            const t = day.rows.find(x => x !== r && x.fill === c);
            return `📌 🚆 ${c} ${t ? `(${t.label} ${t.emp.name})` : "(등록된 근무)"}`;
          };
          const options = ["대기", "대기확정", ...regDuties, ...day.needDias.filter((d, i) => day.needDias.indexOf(d) === i && (!coveredBy[d] || coveredBy[d] === r.key))];
          const undecided = !r.fill || r.fill === "대기";
          const sbConfirmed = r.fill === "대기확정";
          right = /*#__PURE__*/React.createElement(SpecialCodeSelect, {
            row: true,
            value: r.fill || "대기",
            options: options.map(o => ({
              value: o,
              label: o === "대기" ? "미정 (선택 전)" : o === "대기확정" ? "✅ 대기 확정" : regDuties.includes(o) ? regLabel(o) : `${o} (${nameOfDia[o] || ""})`
            })),
            onChange: val => {
              setDrafts(prev => ({
                ...prev,
                [dateStr]: {
                  ...(prev[dateStr] || {}),
                  [r.key]: val
                }
              }));
            },
            style: {
              ...modal.input,
              width: "150px",
              flex: "none",
              padding: "6px 8px",
              fontSize: "14px",
              color: undecided ? "#b26a00" : sbConfirmed ? "#085041" : "#1b3a5c",
              fontWeight: undecided ? 400 : 800,
              background: undecided ? "#FFF8EC" : sbConfirmed ? "#E1F5EE" : undefined,
              border: undecided ? "1px dashed #EF9F27" : sbConfirmed ? "1px solid #5DCAA5" : undefined
            }
          });
        }
        return /*#__PURE__*/React.createElement("div", {
          key: r.key,
          style: {
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "8px",
            padding: "8px 0",
            borderTop: "1px solid #eee"
          }
        }, /*#__PURE__*/React.createElement("span", {
          style: tagStyle(r.group)
        }, r.label), /*#__PURE__*/React.createElement("div", {
          style: {
            flex: 1,
            minWidth: 0,
            fontSize: "14px",
            fontWeight: 700,
            color: "#1b3a5c"
          }
        }, hyuMark_(r.group === "휴충당", r.emp.name)), right, r.fill !== "又" && /*#__PURE__*/React.createElement("div", {
          style: {
            flexBasis: "100%",
            paddingLeft: "50px",
            boxSizing: "border-box"
          }
        }, r.userNote || rnOpen[dateStr + "|" + r.key] ? /*#__PURE__*/React.createElement("input", {
          value: r.userNote || "",
          maxLength: 40,
          autoFocus: !r.userNote,
          placeholder: "비고 (예: 김정현과 상호협의)",
          onChange: e => {
            const v = e.target.value;
            setDrafts(prev => ({
              ...prev,
              [dateStr]: {
                ...(prev[dateStr] || {}),
                ["__rn_" + r.key]: v
              }
            }));
          },
          style: {
            width: "100%",
            boxSizing: "border-box",
            height: "32px",
            padding: "0 10px",
            fontSize: "13px",
            border: "1px solid #AFA9EC",
            borderRadius: "8px",
            background: "#fbfaff",
            color: "#26215C"
          }
        }) : /*#__PURE__*/React.createElement("button", {
          type: "button",
          onClick: () => setRnOpen(o => ({
            ...o,
            [dateStr + "|" + r.key]: true
          })),
          style: {
            border: "1px dashed #ccc",
            background: "transparent",
            color: "#888",
            borderRadius: "12px",
            padding: "2px 10px",
            fontSize: "12px",
            cursor: "pointer"
          }
        }, "📝 비고 추가")));
      }));
    }), renderChanges_(dateStr, day), renderOps_(dateStr, day), renderMemo_(dateStr, day), day.count > 0 && day.undecided.length > 0 && /*#__PURE__*/React.createElement("div", {
      style: {
        marginTop: "12px",
        fontSize: "13px",
        fontWeight: 700,
        color: "#b26a00"
      }
    }, "⚠️ 아직 안 정한 대기: ", day.undecided.join(", "), " (교번이나 \"대기 확정\"을 골라주세요)"), fillDays[dateStr] && fillDays[dateStr].savedBy && /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        marginTop: "14px",
        padding: "10px 12px",
        background: "#E1F5EE",
        borderRadius: "10px"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        fontSize: "15px",
        fontWeight: 800,
        color: "#085041"
      }
    }, "✅ 충당 확인", fillDays[dateStr].shift ? ` (${fillDays[dateStr].shift})` : ""), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "12px",
        color: "#0F6E56"
      }
    }, fmtStamp_(fillDays[dateStr].savedAt))), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        marginTop: "8px",
        padding: "8px 12px",
        background: "#f4f5f7",
        borderRadius: "10px",
        maxWidth: "360px",
        marginLeft: "auto",
        marginRight: "auto",
        boxSizing: "border-box"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        fontSize: "14px",
        fontWeight: 800,
        color: "#1b3a5c"
      }
    }, "운용 조"), ["갑", "을", "병"].map(v => {
      const on = shiftOf(dateStr) === v;
      return /*#__PURE__*/React.createElement("button", {
        key: v,
        type: "button",
        onClick: () => pickShift_(dateStr, v),
        style: {
          width: "48px",
          padding: "6px 0",
          borderRadius: "8px",
          border: on ? "2px solid #185FA5" : "1px solid #c8ccd2",
          background: on ? "#185FA5" : "#fff",
          color: on ? "#fff" : "#1b3a5c",
          fontSize: "15px",
          fontWeight: 800,
          cursor: "pointer"
        }
      }, v);
    })), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.primaryButton,
        marginTop: "10px",
        display: "block",
        marginLeft: "auto",
        marginRight: "auto",
        opacity: saving ? 0.6 : 1
      },
      disabled: saving,
      onClick: () => handleSave(dateStr, false)
    }, saving ? "저장 중..." : isDirty(dateStr) || shiftChanged_(dateStr) || fillDays[dateStr] && fillDays[dateStr].draft ? "📢 확정 (교번앱 반영) •" : "📢 확정 (교번앱 반영)"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        marginTop: "8px",
        display: "block",
        marginLeft: "auto",
        marginRight: "auto",
        opacity: saving ? 0.6 : 1
      },
      disabled: saving,
      onClick: () => handleSave(dateStr, true)
    }, "💾 임시저장 (운용끼리만)"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        marginTop: "8px",
        display: "block",
        marginLeft: "auto",
        marginRight: "auto",
        opacity: sharingDate ? 0.6 : 1
      },
      disabled: !!sharingDate,
      onClick: () => handleShare(dateStr)
    }, sharingDate === dateStr ? "이미지 만드는 중..." : "📤 충당 내역 보내기 (카톡·문자)"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        marginTop: "8px",
        display: "block",
        marginLeft: "auto",
        marginRight: "auto"
      },
      onClick: () => printFillDoc_(dateStr)
    }, "🖨️ 문서 출력 (A4 · PDF 저장)")));
  };

  // 🖨️ 문서 출력 - 그날 충당표를 "교번운용 현황" 종이 양식처럼 A4 한 장으로 인쇄(또는 PDF 저장)해요
  // 📄 그날 「교번운용 현황」 문서(HTML·CSS)를 만들어요 - 🖨️ 문서 출력과 🗂️ 모아보기가 같이 써요
  const fillDocParts_ = (dateStr, scope) => {
    const day = buildDay(dateStr, false);
    const info = fillDays[dateStr] || null;
    const esc = v => String(v == null ? "" : v).replace(/[&<>"]/g, ch => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;"
    })[ch]);
    const fillText = f => isSpecialFillCode_(branch, f) ? "🚆 " + f : f;
    const noNeedCode = c => !c || /^대/.test(c) || /~$/.test(c) || /^휴/.test(c) || c === "미지정";
    const rowsAll = day.rows || [];
    const coverOf = dia => rowsAll.find(r => r.fill && r.fill === dia && day.isFill(r.fill)); // 휴충당도 충당 2 칸에 적고, 아래 휴충당 칸에도 한 번 더 적어요
    // 유고내역 - 휴가자별 충당1(전날 야간 이어서 하는 사람) / 충당2(최종으로 메운 사람)
    const yugo = yugoOrder_(day.needs).filter(n => !n.vacancy && !n.unassigned).map(n => {
      // 🚆 사람이 맡은 임시근무도 유고내역에 (충당2에 맡은 사람)
      if (n.selfTemp) return {
        name: "",
        type: n.why || "임시·특수 근무",
        dia: n.dia,
        c1n: "",
        c1d: "",
        c2n: n.who || "",
        c2d: n.whoLabel || "",
        hl: !!n.whoHyu
      }; // 미지정 충당근무(시운전 등)는 유고가 아니라 빼요 - 필요하면 비고에
      const out = {
        name: n.special ? "" : n.name,
        type: n.special ? n.name : n.type,
        dia: n.dia,
        c1n: "",
        c1d: "",
        c2n: "",
        c2d: "",
        hl: false
      };
      // 대기(대N)·S교번 휴가처럼 메울 근무가 없는 줄은 충당2에 "又" (쉬는 날 휴N은 빈칸)
      if (n.noNeed) {
        if (!n.rest) out.c2n = "又";
        // 🚚 자리 이동 첫날 비번 - 전날 야간을 탄 이전 주인이 이어서 했어요
        if (n.seatCarry) {
          out.c1n = n.seatCarry;
          out.c1d = n.dia;
        }
        if (n.manual && n.manualNote) out.c1n = n.manualNote;
        return out;
      }
      const r = coverOf(n.dia);
      // 🚆 임시N~ (전날 밤 임시근무 이어서) → 전날 그 임시를 맡은 사람을 충당1에
      if (!r && n.special && /~$/.test(n.dia)) {
        const base = n.dia.replace(/~$/, "");
        let pr = null;
        try {
          pr = (buildDay(addDays(dateStr, -1), false, true).rows || []).find(x => x && x.emp && String(x.fill || "") === base);
        } catch (e) {}
        if (pr) {
          const me = rowsAll.find(x => x.emp && x.emp.name === pr.emp.name);
          const emp_ = branchEmployees.find(e => e.name === pr.emp.name);
          const code_ = me ? String(me.code || "") : emp_ ? String(codeOn(emp_, dateStr) || "") : "";
          out.c1n = pr.emp.name;
          out.c1d = code_;
          if (pr.group === "휴충당" || /^휴/.test(code_)) out.hl = true;
          if (!code_ || noNeedCode(code_)) out.c2n = "又";else {
            const r2 = coverOf(code_);
            if (r2) {
              if (r2.group === "휴충당") out.hl = true;
              out.c2n = r2.emp.name;
              out.c2d = r2.label || "";
            }
          }
        }
        return out;
      }
      if (!r) return out;
      if (r.group === "휴충당") out.hl = true;
      // 쉬는 날(휴N)에 전날 야간·임시를 이어서 하면 휴충당의 연속이라 형광펜
      if (r.nightCarry && /^휴/.test(String(r.code || ""))) out.hl = true;
      if (r.nightCarry) {
        out.c1n = r.emp.name;
        out.c1d = r.code || "";
        if (noNeedCode(r.code)) out.c2n = "又";else {
          const r2 = coverOf(r.code);
          if (r2) {
            if (r2.group === "휴충당") out.hl = true;
            out.c2n = r2.emp.name;
            out.c2d = r2.label || "";
          }
        }
      } else {
        out.c2n = r.emp.name;
        out.c2d = r.label || "";
      }
      return out;
    });
    const standbyText = r => {
      const f = r.fill || "";
      if (f === "又") return ["又", r.note || ""];
      if (f === "대기휴무") return ["대기휴무", r.note || ""];
      if (r.tempCarry && /^대\d+$/.test(String(r.code || ""))) return ["又", `전일 ${r.carryFrom} 충당`];
      if (r.nightCarry) return [f, `전일 ${r.carryFrom} 충당`];
      if (f === "대기확정") return [isNightShiftCode(r.code, branch) ? "야간대기" : "대기", ""];
      if (day.isFill(f)) return [fillText(f), ""];
      if (r.off && r.code && !f) return [r.code, ""];
      return ["", ""];
    };
    const standby = rowsAll.filter(r => r.group === "대기");
    const sRows = rowsAll.filter(r => r.group === "S");
    const hyuRows = rowsAll.filter(r => r.group === "휴충당");
    const changes = (day.changes || []).filter(c => c && c.a);
    const ops = (day.opsLeaves || []).filter(o => o && o.name);
    const memoText = String(day.memo || "").trim();
    const memoLines = Math.max(3, Math.min(6, memoText.split("\n").reduce((a, l) => a + Math.max(1, Math.ceil(l.length / 60)), 0)));
    const opsLines = Math.max(2, Math.ceil(ops.length / 2)); // 내근유고 기본 2줄
    // A4 한 장에 들어가게 줄 수에 맞춰 줄 높이·글자 크기를 줄여요
    const sCount = Math.max(4, sRows.length);
    // A4 한 장을 아래 여백 없이 채우도록 - 실제 줄 수로 줄 높이를 계산해요 (표가 들어갈 높이 약 245mm)
    const AVAIL_MM = 245;
    let yugoLines = Math.max(yugo.length, 3);
    const otherRows = 2 + (opsLines + 1) + (Math.max(1, standby.length) + 1) + sCount + (hyuRows.length ? hyuRows.length + 1 : 0) + (changes.length ? changes.length + 1 : 0) + memoLines;
    yugoLines = Math.max(yugoLines, Math.min(10, Math.floor(AVAIL_MM / 7.5) - otherRows)); // 유고내역 빈 줄은 최대 10줄까지 깔아요
    const total = otherRows + yugoLines;
    // 줄이 아주 많은 날(문양처럼 인원이 많을 때)은 줄 높이를 3.4mm까지 줄이고, 그래도 넘치면 문서 전체를 살짝 축소해서 항상 한 장에 맞춰요
    let rowMm = Math.min(9, AVAIL_MM / total);
    if (rowMm < 3.4) rowMm = 3.4;
    const fontPx = rowMm >= 7 ? 13 : rowMm >= 6 ? 12 : rowMm >= 5 ? 10.5 : rowMm >= 4 ? 9 : 8;
    const d = new Date(dateStr + "T00:00:00");
    const dt = getDayType(dateStr, window.__vacHolidaySet || holidaySet);
    const wd = WEEKDAYS[d.getDay()] + "요일" + (dt === "휴일" && d.getDay() !== 0 ? " (공휴일)" : "");
    // 모든 칸이 같은 세로줄에 맞도록 8칸 틀을 같이 써요 (구분 / 성명 / 휴가명 / DIA / 충당1 성명 / DIA / 충당2 성명 / DIA)
    const COLG = '<colgroup><col style="width:9mm"><col style="width:25mm"><col style="width:37mm"><col style="width:18mm"><col style="width:30mm"><col style="width:18mm"><col style="width:35mm"><col style="width:18mm"></colgroup>';
    // 문서에서는 교번 뒤 "d"를 빼요 (21d → 21, 21~·대6·휴3 등은 그대로)
    const noD = v => String(v == null ? "" : v).replace(/(\d)d(?![A-Za-z])/g, "$1");
    // ✂️ 칸보다 글자가 길면 글자를 줄이고, 그래도 길면 두 줄로 나눠서 칸에 맞춰요 (mm = 칸 너비)
    const fitSt_ = (v, mm) => {
      const t = noD(v);
      if (!mm || !t) return "";
      let em = 0;
      for (const ch of t) em += /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af\u4e00-\u9fff]/.test(ch) ? 1 : ch === " " ? 0.32 : 0.6;
      const avail = (mm - 2.4) * 3.78,
        need = em * fontPx;
      if (need <= avail) return "";
      const s1 = avail / need;
      if (s1 >= 0.8) return ` style="font-size:${(fontPx * s1).toFixed(1)}px"`;
      const byH = rowMm * 3.78 / (2 * 1.1 * fontPx);
      const s2 = Math.max(0.5, Math.min(1, byH, 2 * avail * 0.9 / need));
      return ` style="font-size:${(fontPx * s2).toFixed(1)}px;white-space:normal;line-height:1.1;word-break:keep-all;overflow-wrap:anywhere"`;
    };
    const td = (v, cls, span, mm) => `<td${cls ? ` class="${cls}"` : ""}${span ? ` colspan="${span}"` : ""}${fitSt_(v, mm)}>${esc(noD(v))}</td>`;
    // 휴충당 표시 - 칸 전체가 아니라 글자에만 형광펜처럼 (요일 표시와 같은 방식)
    const tdm = (v, cls, span, mm) => `<td${cls ? ` class="${cls}"` : ""}${span ? ` colspan="${span}"` : ""}${fitSt_(v, mm)}>${v == null || v === "" ? "" : `<span class="mk">${esc(noD(v))}</span>`}</td>`;
    let yugoHtml = yugo.map(y => {
      const T = y.hl ? tdm : td;
      return `<tr>${T(y.name, "", 0, 25)}${T(y.type, "", 0, 37)}${T(y.dia, "", 0, 18)}${T(y.c1n, "", 0, 30)}${T(y.c1d, "", 0, 18)}${T(y.c2n, "", 0, 35)}${T(y.c2d, "", 0, 18)}</tr>`;
    }).join("");
    for (let i = yugo.length; i < yugoLines; i++) yugoHtml += "<tr>" + "<td></td>".repeat(7) + "</tr>";
    const joinNote_ = (a, b) => {
      const x = String(a || "").trim(),
        y = String(b || "").trim();
      if (x && y && (x.includes(y) || y.includes(x))) return x.length >= y.length ? x : y; // 같은 말이 두 번 안 나오게
      return [x, y].filter(Boolean).join(" · ");
    };
    const sbHtml = standby.map(r => {
      const [f, note] = standbyText(r);
      return `<tr>${td(String(r.label || "").replace(/^대/, ""))}${td(r.emp.name, "", 2)}${td(f, "b", 2)}${td(joinNote_(note, r.userNote), "g", 2, 53)}</tr>`;
    }).join("") || `<tr><td colspan="7" class="g">-</td></tr>`;
    let sHtml = "";
    for (let i = 0; i < sCount; i++) {
      const r = sRows[i];
      const [f, note] = r ? standbyText(r) : ["", ""];
      sHtml += `<tr>${i === 0 ? `<th class="side" rowspan="${sCount}">S</th>` : ""}${td(r ? String(r.label || "").replace(/^S/, "") : i + 1)}${td(r ? r.emp.name : "", "", 2)}${td(f, "b", 2)}${td(joinNote_(note, r && r.userNote), "g", 2, 53)}</tr>`;
    }
    const hyuHtml = hyuRows.length ? `<table class="t">${COLG}<tr><th class="side" rowspan="${hyuRows.length + 1}">휴<br>충<br>당</th><th>교 번</th><th colspan="2">성 명</th><th colspan="2">충당 DIA</th><th colspan="2">비 고</th></tr>` + hyuRows.map(r => {
      // 🚆 임시·특수 근무(임시열차 등)는 누구 자리가 아니라서 비고를 비워요 (충당 DIA에 🚆임시3으로 보여요)
      const n = (day.needs || []).find(x => x.dia && x.dia === r.fill && !x.special);
      return `<tr>${tdm(r.label)}${tdm(r.emp.name, "", 2)}${tdm(fillText(r.fill || ""), "b", 2)}${tdm(joinNote_(n ? `${n.name} ${n.vacancy ? "" : n.type + " "}자리`.replace(/\s+자리$/, " 자리") : "", r.userNote), "g", 2, 53)}</tr>`;
    }).join("") + "</table>" : "";
    const chHtml = changes.length ? `<table class="t">${COLG}<tr><th class="side" rowspan="${changes.length + 1}">교<br>번<br>변<br>경</th><th colspan="4">변경 내용</th><th colspan="3">바뀐 뒤</th></tr>` + changes.map(c => {
      const what = c.type === "swap" && c.b ? `${c.a.code} ${c.a.name} ⇄ ${c.b.code} ${c.b.name}` : `${c.a.name} ${c.a.code} → ${c.to}`;
      const after = changeResultLines_(c).map(([code, name]) => `${name} ${code}`).join(" · ");
      return `<tr><td class="l" colspan="4">${esc(noD(what))}</td>${td(after, "", 3)}</tr>`;
    }).join("") + "</table>" : "";
    let opsHtml = "";
    for (let i = 0; i < opsLines; i++) {
      const pair = [ops[i * 2], ops[i * 2 + 1]];
      opsHtml += "<tr>" + pair.map((o, k) => o ? `${td(o.name, "", k ? 2 : 0, k ? 30 : 25)}${td(o.type + (o.memo ? ` (${o.memo})` : ""), "", 2, k ? 53 : 55)}` : k ? `<td colspan="2"></td><td colspan="2"></td>` : `<td></td><td colspan="2"></td>`).join("") + "</tr>";
    }
    const sb = info && info.savedBy ? `<b>✔ 확인</b><div class="sm">${info.savedAt ? esc(fmtStamp_(info.savedAt)) : ""}</div>` : `<span class="g">미확인</span>`;
    const html = `<div class="doc">
<div class="ttl">교번운용 현황</div>
<div class="hd"><span>${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 <span class="wd">${esc(wd)}</span></span><span>${esc(branch)}승무팀 운용${info && info.shift ? `(${esc(info.shift)})` : ""}</span></div>
<table class="t">${COLG}<tr><th class="side" rowspan="${yugoLines + 2}">유<br>고<br>내<br>역</th><th rowspan="2">성 명</th><th rowspan="2">휴가명</th><th rowspan="2" class="w0">DIA</th><th colspan="2">충당 1</th><th colspan="2">충당 2</th></tr>
<tr><th>성 명</th><th class="w0">DIA</th><th>성 명</th><th class="w0">DIA</th></tr>${yugoHtml}</table>
<table class="t">${COLG}<tr><th class="side" rowspan="${opsLines + 1}" style="line-height:1.2">내근<br>유고</th><th>성 명</th><th colspan="2">휴가명</th><th colspan="2">성 명</th><th colspan="2">휴가명</th></tr>${opsHtml}</table>
<table class="t">${COLG}<tr><th class="side" rowspan="${Math.max(1, standby.length) + 1}">대<br><br>기</th><th>구 분</th><th colspan="2">성 명</th><th colspan="2">충당 DIA</th><th colspan="2">비 고</th></tr>${sbHtml}</table>
<table class="t">${COLG}${sHtml}</table>
${hyuHtml}${chHtml}
<table class="t">${COLG}<tr><th class="side" style="height:${(memoLines * rowMm).toFixed(1)}mm;line-height:1.6">비<br>고</th><td colspan="7" class="l memo">${esc(memoText).replace(/\n/g, "<br>")}</td></tr></table>
<div class="pt">출력 ${esc(fmtStamp_(new Date().toISOString()))}</div>
</div>`;
    const css = `${scope} .doc{font-family:sans-serif;color:#000;width:100%;max-width:210mm;box-sizing:border-box;padding:10mm 12mm 10mm 10mm;margin:0 auto;-webkit-print-color-adjust:exact;print-color-adjust:exact;page-break-inside:avoid}
${scope} .ttl{text-align:center;font-size:32px;font-weight:800;letter-spacing:9px;margin-bottom:4mm}
${scope} .hd{display:flex;justify-content:space-between;align-items:flex-end;font-size:18px;font-weight:800;margin-bottom:2mm}
${scope} .wd{background:#e8dcff;padding:0 4px}
${scope} .t{width:100%;border-collapse:collapse;table-layout:fixed;margin-top:-1px;font-size:${fontPx}px}
${scope} .t td,${scope} .t th{border:1px solid #333;padding:0 1mm;text-align:center;height:${rowMm.toFixed(1)}mm;font-weight:400;overflow:hidden;white-space:nowrap}
${scope} .t th{background:#f1f1f1;font-weight:700}
${scope} .side{width:9mm;font-weight:700;line-height:1.35;background:#fafafa!important;white-space:normal!important}
${scope} .w0{width:14mm}${scope} .w1{width:20mm}
${scope} .b{font-weight:800}${scope} .g{color:#666}${scope} .l{text-align:left}
${scope} .t td.memo{text-align:left;white-space:normal;vertical-align:top;line-height:1.5;padding:1.5mm 2mm;height:auto}
${scope} .sm{font-size:9px;color:#444}
${scope} .mk{background:#f9dcdc;padding:0 4px}
${scope} .cf{display:flex;justify-content:flex-end;margin-top:3mm}
${scope} .pt{text-align:right;font-size:9px;color:#777;margin-top:1.5mm}`;
    return {
      html,
      css
    };
  };
  const printFillDoc_ = dateStr => {
    if (isDirty(dateStr) && !confirm("저장하지 않은 내용은 문서에 들어가지 않아요.\n저장된 내용으로 출력할까요?")) return;
    const parts_ = fillDocParts_(dateStr, "#fillPrintRoot");
    const html = parts_.html;
    const css = `@page{size:A4 portrait;margin:0}
@media screen{#fillPrintRoot{display:none}}
@media print{body>*:not(#fillPrintRoot){display:none!important}html,body{background:#fff!important;height:auto!important;overflow:visible!important;margin:0!important;padding:0!important}#fillPrintRoot{display:block!important}}
` + parts_.css;
    try {
      document.getElementById("fillPrintRoot")?.remove();
      document.getElementById("fillPrintStyle")?.remove();
    } catch (_) {}
    const st = document.createElement("style");
    st.id = "fillPrintStyle";
    st.textContent = css;
    document.head.appendChild(st);
    const root = document.createElement("div");
    root.id = "fillPrintRoot";
    root.innerHTML = html;
    document.body.appendChild(root);
    const cleanup = () => {
      try {
        root.remove();
        st.remove();
      } catch (_) {}
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    // 실제로 그려진 높이를 재서 A4 한 장보다 길면 문서 전체를 그 비율만큼 줄여요 (항상 1장)
    const fitOnePage = () => {
      try {
        const doc = root.querySelector(".doc");
        if (!doc) return;
        const prev = root.getAttribute("style") || "";
        root.setAttribute("style", "display:block!important;position:absolute;left:-10000px;top:0;width:210mm;visibility:hidden");
        doc.style.zoom = "";
        const pageH = 297 * 96 / 25.4 - 6;
        const h = doc.getBoundingClientRect().height;
        if (h > pageH) doc.style.zoom = String(Math.max(0.5, Math.floor(pageH / h * 1000) / 1000));
        root.setAttribute("style", prev);
      } catch (_) {}
    };
    fitOnePage();
    setTimeout(() => {
      try {
        window.print();
      } catch (err) {
        alert("이 기기에서는 인쇄 창을 열 수 없어요. 크롬이나 사파리 브라우저에서 다시 시도해 주세요.");
        cleanup();
      }
    }, 50);
  };

  // 🖨️ 여러 날 한 번에 출력 (모아보기에서) - 날짜마다 A4 한 장씩, 문서 출력과 같은 페이지 설정
  const printFillDocs_ = dates => {
    if (!dates || !dates.length) return;
    let html = "";
    let css = `@page{size:A4 portrait;margin:0}
@media screen{#fillPrintRoot{display:none}}
@media print{body>*:not(#fillPrintRoot){display:none!important}html,body{background:#fff!important;height:auto!important;overflow:visible!important;margin:0!important;padding:0!important}#fillPrintRoot{display:block!important}}
#fillPrintRoot .fpg{page-break-after:always;break-after:page}
#fillPrintRoot .fpg:last-child{page-break-after:auto;break-after:auto}
`;
    dates.forEach(d => {
      const sc = "fpg" + d.replace(/-/g, "");
      try {
        const p = fillDocParts_(d, "#" + sc);
        html += `<div class="fpg" id="${sc}">${p.html}</div>`;
        css += p.css + "\n";
      } catch (e) {
        console.warn("출력 문서 만들기 실패:", d, e);
      }
    });
    try {
      document.getElementById("fillPrintRoot")?.remove();
      document.getElementById("fillPrintStyle")?.remove();
    } catch (_) {}
    const st = document.createElement("style");
    st.id = "fillPrintStyle";
    st.textContent = css;
    document.head.appendChild(st);
    const root = document.createElement("div");
    root.id = "fillPrintRoot";
    root.innerHTML = html;
    document.body.appendChild(root);
    const cleanup = () => {
      try {
        root.remove();
        st.remove();
      } catch (_) {}
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    // 날짜마다 A4 한 장보다 길면 그 장만 살짝 줄여요
    try {
      const prev = root.getAttribute("style") || "";
      root.setAttribute("style", "display:block!important;position:absolute;left:-10000px;top:0;width:210mm;visibility:hidden");
      const pageH = 297 * 96 / 25.4 - 6;
      root.querySelectorAll(".fpg .doc").forEach(doc => {
        doc.style.zoom = "";
        const h = doc.getBoundingClientRect().height;
        if (h > pageH) doc.style.zoom = String(Math.max(0.5, Math.floor(pageH / h * 1000) / 1000));
      });
      root.setAttribute("style", prev);
    } catch (_) {}
    setTimeout(() => {
      try {
        window.print();
      } catch (err) {
        alert("이 기기에서는 인쇄 창을 열 수 없어요. 크롬이나 사파리 브라우저에서 다시 시도해 주세요.");
        cleanup();
      }
    }, 80);
  };

  // 📤 충당 내역 보내기 - 그날 충당표를 이미지로 만들어 폰 공유창(카톡·문자 등)을 바로 열어요
  const loadHtml2canvas_ = () => {
    if (window.html2canvas) return Promise.resolve(window.html2canvas);
    if (window.__h2cLoading) return window.__h2cLoading;
    window.__h2cLoading = new Promise((resolve, reject) => {
      const el = document.createElement("script");
      el.src = "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js";
      el.onload = () => resolve(window.html2canvas);
      el.onerror = () => {
        window.__h2cLoading = null;
        reject(new Error("이미지 도구를 불러오지 못했어요 (인터넷 확인)"));
      };
      document.head.appendChild(el);
    });
    return window.__h2cLoading;
  };
  // 세부창을 열면 미리 불러둬요 (보내기 버튼을 눌렀을 때 공유창이 바로 열리게)
  useEffect(() => {
    if (selectedDate) loadHtml2canvas_().catch(() => {});
  }, [selectedDate]);
  const handleShare = dateStr => {
    if (isDirty(dateStr) && !confirm("아직 저장하지 않은 내용이 있어요. 지금 화면대로 보낼까요?")) return;
    setSharingDate(dateStr);
    setBigDate(dateStr);
  };
  const shareFile_ = file => navigator.share({
    files: [file],
    title: "충당 내역"
  });
  useEffect(() => {
    if (!sharingDate || bigDate !== sharingDate) return;
    let alive = true;
    const finish = () => {
      if (!alive) return;
      setBigDate(null);
      setSharingDate(null);
    };
    loadHtml2canvas_().then(h2c => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))).then(() => {
      if (!captureRef.current) throw new Error("화면을 만들지 못했어요");
      return h2c(captureRef.current, {
        scale: 2,
        backgroundColor: "#ffffff",
        useCORS: true
      });
    })).then(canvas => new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error("이미지 만들기 실패")), "image/png"))).then(blob => {
      const file = new File([blob], `충당_${sharingDate}.png`, {
        type: "image/png"
      });
      const url = URL.createObjectURL(blob);
      const canShare = navigator.canShare && navigator.canShare({
        files: [file]
      });
      if (!canShare) {
        // PC 등 공유창이 없으면 미리보기 + 저장 버튼
        setShareImg({
          url,
          file,
          canShare: false
        });
        return;
      }
      return shareFile_(file).catch(err => {
        if (err && err.name === "AbortError") return; // 사용자가 공유창을 닫음
        // 시간이 걸려 바로 공유가 막히면, 이미지를 보여주고 한 번 더 누르게 해요
        setShareImg({
          url,
          file,
          canShare: true
        });
      });
    }).catch(err => alert("보내기 실패: " + (err && err.message ? err.message : err))).finally(finish);
    return () => {
      alive = false;
    };
  }, [sharingDate, bigDate]);
  const renderShareImg = () => {
    if (!shareImg) return null;
    const close = () => {
      try {
        URL.revokeObjectURL(shareImg.url);
      } catch (_) {}
      setShareImg(null);
    };
    return ReactDOM.createPortal(/*#__PURE__*/React.createElement("div", {
      style: {
        position: "fixed",
        inset: 0,
        zIndex: 450,
        background: "rgba(0,0,0,0.6)",
        overflowY: "auto",
        padding: "20px 12px"
      },
      onClick: close
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        maxWidth: "480px",
        margin: "0 auto",
        background: "#fff",
        borderRadius: "14px",
        padding: "14px"
      },
      onClick: e => e.stopPropagation()
    }, /*#__PURE__*/React.createElement("img", {
      src: shareImg.url,
      alt: "충당 내역",
      style: {
        width: "100%",
        borderRadius: "8px",
        border: "1px solid #eee"
      }
    }), shareImg.canShare ? /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.primaryButton,
        marginTop: "12px"
      },
      onClick: () => shareFile_(shareImg.file).then(close).catch(err => {
        if (!(err && err.name === "AbortError")) alert("공유 실패: " + (err && err.message ? err.message : err));
      })
    }, "📤 보내기 (카톡·문자)") : /*#__PURE__*/React.createElement("a", {
      href: shareImg.url,
      download: shareImg.file.name,
      style: {
        ...styles.primaryButton,
        marginTop: "12px",
        display: "block",
        textAlign: "center",
        textDecoration: "none",
        boxSizing: "border-box"
      }
    }, "💾 이미지 저장"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        marginTop: "8px"
      },
      onClick: close
    }, "닫기"))), document.body);
  };

  // 보내기용 충당표 - 화면 밖에 그려서 이미지로 만들어요 (예전 "크게 보기" 화면과 같은 모양)
  const renderBigView = () => {
    if (!bigDate) return null;
    const day = buildDay(bigDate, true);
    const nameOfDia = {};
    day.needs.forEach(n => {
      if (n.selfTemp) return;
      if (!nameOfDia[n.dia]) nameOfDia[n.dia] = n.name === n.type || !n.type ? n.name : `${n.name} ${n.type}`; // 공란은 "공란" 한 번만
    });
    // 대1·대2·대3·대4·대4~ → S1·S2… → 휴충당을 제목 없이 한 목록으로 이어서, 자동인 "전날 야간 충당"은 맨 아래
    const groups = [["대기", ""], ["S", ""], ["휴충당", ""], ["전일야간", "전날 야간 충당 (비번 이어서)"]];
    const big = {
      fontSize: "20px",
      fontWeight: 800,
      color: "#1b3a5c"
    };
    const savedInfo = fillDays[bigDate] || {};
    const node = /*#__PURE__*/React.createElement("div", {
      style: {
        position: "fixed",
        left: "-10000px",
        top: 0,
        width: "480px",
        zIndex: -1,
        background: "#fff",
        pointerEvents: "none"
      },
      "aria-hidden": true
    }, /*#__PURE__*/React.createElement("div", {
      ref: captureRef,
      style: {
        width: "480px",
        boxSizing: "border-box",
        background: "#fff",
        padding: "24px 20px 28px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: "10px",
        borderBottom: "3px solid #1b3a5c",
        paddingBottom: "10px",
        marginBottom: "6px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        flex: 1,
        fontSize: "26px",
        fontWeight: 900,
        color: dateHeaderColor(bigDate, holidaySet)
      }
    }, formatDateHeader(bigDate), " 충당"), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "14px",
        fontWeight: 700,
        color: "#888"
      }
    }, branch, "승무팀")), isDirty(bigDate) && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "13px",
        color: "#c62828",
        fontWeight: 700,
        margin: "6px 0"
      }
    }, "⚠️ 아직 저장 전인 내용이 있어요"), day.rows.some(r => r.group === "대기" || r.group === "S" || r.group === "휴충당") && /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        marginTop: "14px",
        padding: "4px 0 6px",
        borderBottom: "2px solid #1b3a5c"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        fontSize: "15px",
        fontWeight: 800,
        color: "#1b3a5c"
      }
    }, "계획교번"), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "15px",
        fontWeight: 800,
        color: "#1b3a5c",
        textAlign: "right"
      }
    }, "충당교번")), groups.map(([g, title]) => {
      const list = day.rows.filter(r => r.group === g);
      if (!list.length) return null;
      return /*#__PURE__*/React.createElement("div", {
        key: g,
        style: {
          marginTop: title ? "14px" : 0
        }
      }, title && /*#__PURE__*/React.createElement("div", {
        style: {
          fontSize: "14px",
          fontWeight: 800,
          color: "#888",
          marginBottom: "2px"
        }
      }, title), list.map(r => {
        const isAssigned = day.isFill(r.fill);
        const result = r.fill === "又" ? `휴가 (${r.note || ""})` : r.fill === "대기휴무" ? `대기휴무 (${r.note})` : isAssigned ? (isSpecialFillCode_(branch, r.fill) ? "🚆 " : "") + r.fill : r.fill === "대기확정" ? "대기 확정" : r.fill === "대기" ? "미정" : r.off && r.code ? r.code : "-";
        return /*#__PURE__*/React.createElement("div", {
          key: r.key,
          style: {
            display: "flex",
            alignItems: "center",
            gap: "12px",
            padding: "10px 0",
            borderTop: "1px solid #e5e5e5"
          }
        }, /*#__PURE__*/React.createElement("span", {
          style: {
            ...big,
            width: "64px",
            color: "#0C447C"
          }
        }, r.label), /*#__PURE__*/React.createElement("span", {
          style: {
            ...big,
            flex: 1
          }
        }, r.emp.name), /*#__PURE__*/React.createElement("span", {
          style: {
            textAlign: "right"
          }
        }, /*#__PURE__*/React.createElement("span", {
          style: {
            ...big,
            fontSize: isAssigned ? "24px" : "17px",
            color: isAssigned ? isSpecialFillCode_(branch, r.fill) ? "#3C3489" : "#c62828" : r.fill === "대기확정" ? "#0F6E56" : r.fill === "대기" ? "#b26a00" : "#888"
          }
        }, isAssigned ? "→ " + result : result), isAssigned && nameOfDia[r.fill] && /*#__PURE__*/React.createElement("div", {
          style: {
            fontSize: "13px",
            color: "#888"
          }
        }, nameOfDia[r.fill])));
      }));
    }), day.missing.length > 0 && /*#__PURE__*/React.createElement("div", {
      style: {
        marginTop: "16px",
        padding: "10px 12px",
        borderRadius: "10px",
        background: "#FCEBEB",
        color: "#A32D2D",
        fontSize: "16px",
        fontWeight: 800
      }
    }, "미충당: ", day.missing.join(", ")), (day.changes || []).length > 0 && /*#__PURE__*/React.createElement("div", {
      style: {
        marginTop: "14px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "16px",
        fontWeight: 800,
        color: "#185FA5",
        marginBottom: "4px"
      }
    }, "🔄 교번변경"), day.changes.map((c, i) => /*#__PURE__*/React.createElement("div", {
      key: i,
      style: {
        padding: "8px 12px",
        background: "#E6F1FB",
        borderRadius: "10px",
        marginBottom: "6px"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "17px",
        color: "#0C447C"
      }
    }, /*#__PURE__*/React.createElement("b", null, c.a.name), " ", c.a.code, c.type === "swap" ? /*#__PURE__*/React.createElement(React.Fragment, null, " ⇄ ", /*#__PURE__*/React.createElement("b", null, c.b.name), " ", c.b.code) : ` → ${c.to}`), renderChangeResult_(c, true)))), savedInfo.savedBy && !isDirty(bigDate) && /*#__PURE__*/React.createElement("div", {
      style: {
        marginTop: "16px",
        padding: "10px 12px",
        borderRadius: "10px",
        background: "#E1F5EE",
        color: "#085041",
        fontSize: "16px",
        fontWeight: 800,
        textAlign: "center"
      }
    }, "✅ 충당 확인", savedInfo.shift ? ` ${savedInfo.shift}` : "", savedInfo.savedAt ? ` (${fmtStamp_(savedInfo.savedAt)})` : "")));
    return ReactDOM.createPortal(node, document.body);
  };
  const dvPageEls_ = () => {
    const sc = dvScrollRef.current;
    return sc ? Array.from(sc.querySelectorAll("[data-dvpage]")) : [];
  };
  const dvGoTo_ = (i, smooth) => {
    const sc = dvScrollRef.current;
    const els = dvPageEls_();
    if (!sc || !els.length) return;
    const k = Math.max(0, Math.min(els.length - 1, i));
    const top = sc.scrollTop + els[k].getBoundingClientRect().top - sc.getBoundingClientRect().top - 10;
    try {
      sc.scrollTo({
        top,
        behavior: smooth ? "smooth" : "auto"
      });
    } catch (_) {
      sc.scrollTop = top;
    }
    setDvIdx(k);
  };
  const dvCalcFit_ = () => {
    const sc = dvScrollRef.current;
    if (!sc) return;
    const w = sc.clientWidth - 28;
    setDvFit(Math.max(0.3, Math.min(1.6, w / (210 * 96 / 25.4))));
  };
  // 문서가 A4보다 길면 그 장만 살짝 줄여서 한 장에 맞춰요 (문서 출력과 같은 방식)
  const dvFitPages_ = () => {
    dvPageEls_().forEach(pg => {
      try {
        const doc = pg.querySelector(".doc");
        if (!doc) return;
        doc.style.zoom = "";
        const H = pg.clientHeight - 2;
        const h = doc.scrollHeight;
        if (h > H) doc.style.zoom = String(Math.max(0.5, Math.floor(H / h * 1000) / 1000));
      } catch (_) {}
    });
  };
  const openDocView_ = () => {
    const today = koreaTodayStr();
    const from = addDays(today, -30);
    const to = addDays(today, 7);
    setDocView({
      from,
      to,
      loading: true
    });
    setDvZoom(1);
    const months = [];
    for (let ym = addDays(from, -1).slice(0, 7); ym <= to.slice(0, 7);) {
      months.push(ym);
      const [y, m] = ym.split("-").map(Number);
      ym = m === 12 ? `${y + 1}-01` : `${y}-${pad2(m + 1)}`;
    }
    // 한 번 열 때 그 기간만 읽어요 (휴가 약 39일치 + 휴충당 + 충당 문서 2~3개)
    window.__rdTag = "모아보기";
    const loadHyu = () => window.HyuchungdangAPI.getByRange ? hyuRangeCached_(addDays(from, -1), to).then(list => (list || []).filter(r => r.branch === branch)) : window.HyuchungdangAPI.listAllForBranch(branch);
    waitForFirestore().then(() => Promise.all([VacFacade.getByRange(addDays(from, -1), to, branch), loadHyu(), ...months.map(m => window.FillAPI.getMonth(branch, m))])).then(([v, h, ...fs]) => {
      window.__rdTag = "충당 현황";
      const vs = (v || []).filter(r => r.branch === branch && r.status !== "취소됨");
      const hs = (h || []).filter(r => r.status === "신청중" && r.confirmedBy && r.substituteDia);
      const merge = (prev, add) => {
        const m = new Map((prev || []).map(r => [r.id, r]));
        add.forEach(r => m.set(r.id, r));
        return Array.from(m.values());
      };
      setVacs(prev => merge(prev, vs));
      setHyus(prev => merge(prev, hs));
      setFillDays(prev => {
        const o = {
          ...prev
        };
        fs.forEach(f => Object.assign(o, f || {}));
        return o;
      });
      setDocView(dv => dv ? {
        ...dv,
        loading: false
      } : dv);
      setTimeout(() => {
        dvCalcFit_();
        setTimeout(() => {
          dvFitPages_();
          const els = dvPageEls_();
          const ti = els.findIndex(el => el.getAttribute("data-dvpage") === today);
          dvGoTo_(ti >= 0 ? ti : 0, false);
        }, 80);
      }, 30);
    }).catch(err => {
      console.error("모아보기 불러오기 실패:", err);
      alert("모아보기를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.");
      setDocView(null);
    });
  };
  const renderDocView_ = () => {
    if (!docView) return null;
    const today = koreaTodayStr();
    const dates = [];
    for (let d = docView.from; d <= docView.to; d = addDays(d, 1)) dates.push(d);
    let pages = [];
    let css = "";
    if (!docView.loading) {
      const c = dvCacheRef.current;
      if (c.key && c.key.vacs === vacs && c.key.hyus === hyus && c.key.fillDays === fillDays && c.key.from === docView.from) {
        pages = c.pages;
        css = c.css;
      } else {
        pages = dates.map(d => {
          const sc = "fdv" + d.replace(/-/g, "");
          try {
            const p = fillDocParts_(d, "#" + sc);
            css += p.css + "\n";
            return {
              d,
              sc,
              html: p.html
            };
          } catch (e) {
            console.warn("모아보기 문서 만들기 실패:", d, e);
            return {
              d,
              sc,
              html: `<div class="doc" style="padding:20mm;color:#999">${d} 문서를 만들지 못했어요</div>`
            };
          }
        });
        dvCacheRef.current = {
          key: {
            vacs,
            hyus,
            fillDays,
            from: docView.from
          },
          pages,
          css
        };
        setTimeout(dvFitPages_, 60);
      }
    }
    const scale = dvFit * dvZoom;
    const barBtn = {
      border: "none",
      background: "#444b55",
      color: "#fff",
      borderRadius: "7px",
      padding: "6px 12px",
      fontSize: "14px",
      fontWeight: 700,
      cursor: "pointer"
    };
    const curD = dates[dvIdx] || today;
    const cd = new Date(curD + "T00:00:00");
    const zoomTo = z => {
      const keep = dvIdx;
      setDvZoom(z);
      setTimeout(() => dvGoTo_(keep, false), 40);
    };
    // 두 손가락으로 벌리고 오므리면 PDF 보기처럼 커지고 작아져요 (손가락 사이 지점을 기준으로)
    const pinchDist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const onPinchStart = e => {
      if (!e.touches || e.touches.length !== 2 || docView.loading) return;
      const sc = dvScrollRef.current;
      const inner = dvInnerRef.current;
      if (!sc || !inner) return;
      const t = e.touches;
      const mx = (t[0].clientX + t[1].clientX) / 2;
      const my = (t[0].clientY + t[1].clientY) / 2;
      const r = inner.getBoundingClientRect();
      dvPinchRef.current = {
        d0: pinchDist(t),
        z0: dvZoom,
        s0: scale,
        ratio: 1,
        mx,
        my,
        ox: (mx - r.left) / scale,
        oy: (my - r.top) / scale
      };
      inner.style.transformOrigin = `${dvPinchRef.current.ox}px ${dvPinchRef.current.oy}px`;
    };
    const onPinchMove = e => {
      const pz = dvPinchRef.current;
      if (!pz || !e.touches || e.touches.length !== 2) return;
      const inner = dvInnerRef.current;
      if (!inner) return;
      const minR = 0.4 * dvFit / pz.s0;
      const maxR = 3 * dvFit / pz.s0;
      pz.ratio = Math.max(minR, Math.min(maxR, pinchDist(e.touches) / pz.d0));
      inner.style.transform = `scale(${pz.ratio})`;
    };
    const onPinchEnd = e => {
      const pz = dvPinchRef.current;
      if (!pz || e.touches && e.touches.length >= 2) return;
      dvPinchRef.current = null;
      const sc = dvScrollRef.current;
      const inner = dvInnerRef.current;
      if (inner) inner.style.transform = "";
      if (!sc || Math.abs(pz.ratio - 1) < 0.02) return;
      const nz = Math.max(0.4, Math.min(3, pz.z0 * pz.ratio));
      const scRect = sc.getBoundingClientRect();
      const fx = pz.mx - scRect.left;
      const fy = pz.my - scRect.top;
      const k = nz * dvFit / pz.s0;
      const left0 = sc.scrollLeft;
      const top0 = sc.scrollTop;
      setDvZoom(nz);
      // 손가락 사이에 있던 곳이 그대로 그 자리에 있도록 스크롤을 맞춰요
      setTimeout(() => {
        sc.scrollLeft = (left0 + fx) * k - fx;
        sc.scrollTop = (top0 + fy) * k - fy;
      }, 0);
    };
    const node = /*#__PURE__*/React.createElement("div", {
      style: {
        position: "fixed",
        inset: 0,
        zIndex: 400,
        background: "#525861",
        display: "flex",
        flexDirection: "column"
      },
      // 화면을 눌러도 뒤에 있는 충당 현황 창이 닫히지 않게 막아요
      onClick: e => e.stopPropagation(),
      onMouseDown: e => e.stopPropagation(),
      onTouchStart: e => e.stopPropagation(),
      onTouchEnd: e => e.stopPropagation()
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        background: "#2b2f36",
        color: "#fff",
        display: "flex",
        alignItems: "center",
        gap: "6px",
        padding: "8px 12px",
        flexWrap: "wrap"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "16px",
        fontWeight: 800
      }
    }, "🗂️ 모아보기"), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "12px",
        color: "#bbb"
      }
    }, `${Number(docView.from.slice(5, 7))}/${Number(docView.from.slice(8))} ~ ${Number(docView.to.slice(5, 7))}/${Number(docView.to.slice(8))} · 읽기 전용`), /*#__PURE__*/React.createElement("span", {
      style: {
        marginLeft: "auto",
        display: "flex",
        alignItems: "center",
        gap: "4px"
      }
    }, /*#__PURE__*/React.createElement("button", {
      style: barBtn,
      onClick: () => zoomTo(Math.max(0.4, Math.round((dvZoom - 0.1) * 10) / 10))
    }, "－"), /*#__PURE__*/React.createElement("span", {
      style: {
        minWidth: "48px",
        textAlign: "center",
        fontSize: "14px"
      }
    }, Math.round(scale * 100), "%"), /*#__PURE__*/React.createElement("button", {
      style: barBtn,
      onClick: () => zoomTo(Math.min(3, Math.round((dvZoom + 0.1) * 10) / 10))
    }, "＋"), /*#__PURE__*/React.createElement("button", {
      style: barBtn,
      onClick: () => zoomTo(1)
    }, "↔ 폭맞춤"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...barBtn,
        background: dvPrint ? "#7F77DD" : barBtn.background
      },
      disabled: docView.loading,
      onClick: () => setDvPrint(dvPrint ? null : {
        from: curD,
        to: curD
      })
    }, "🖨️ 출력"), /*#__PURE__*/React.createElement("button", {
      style: {
        ...barBtn,
        background: "transparent",
        fontSize: "20px",
        padding: "4px 8px"
      },
      onClick: () => {
        setDvPrint(null);
        setDocView(null);
      },
      "aria-label": "닫기"
    }, "✕"))), dvPrint && !docView.loading && /*#__PURE__*/React.createElement("div", {
      style: {
        background: "#EEEDFE",
        color: "#26215C",
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "6px",
        padding: "8px 12px",
        fontSize: "14px",
        fontWeight: 700
      }
    }, /*#__PURE__*/React.createElement("span", null, "🖨️ 출력할 날짜"), /*#__PURE__*/React.createElement("select", {
      value: dvPrint.from,
      onChange: e => {
        const v = e.target.value;
        setDvPrint(pp => ({
          from: v,
          to: pp.to < v ? v : pp.to
        }));
      },
      style: {
        padding: "5px 6px",
        borderRadius: "6px",
        border: "1px solid #AFA9EC",
        fontSize: "14px"
      }
    }, dates.map(d => /*#__PURE__*/React.createElement("option", {
      key: d,
      value: d
    }, `${Number(d.slice(5, 7))}/${Number(d.slice(8))} (${WEEKDAYS[new Date(d + "T00:00:00").getDay()]})`))), /*#__PURE__*/React.createElement("span", null, "~"), /*#__PURE__*/React.createElement("select", {
      value: dvPrint.to,
      onChange: e => {
        const v = e.target.value;
        setDvPrint(pp => ({
          from: pp.from > v ? v : pp.from,
          to: v
        }));
      },
      style: {
        padding: "5px 6px",
        borderRadius: "6px",
        border: "1px solid #AFA9EC",
        fontSize: "14px"
      }
    }, dates.map(d => /*#__PURE__*/React.createElement("option", {
      key: d,
      value: d
    }, `${Number(d.slice(5, 7))}/${Number(d.slice(8))} (${WEEKDAYS[new Date(d + "T00:00:00").getDay()]})`))), /*#__PURE__*/React.createElement("span", {
      style: {
        fontWeight: 400,
        color: "#534AB7"
      }
    }, dates.filter(d => d >= dvPrint.from && d <= dvPrint.to).length, "장"), /*#__PURE__*/React.createElement("button", {
      style: {
        marginLeft: "auto",
        border: "none",
        background: "#534AB7",
        color: "#fff",
        borderRadius: "8px",
        padding: "7px 14px",
        fontSize: "14px",
        fontWeight: 800,
        cursor: "pointer"
      },
      onClick: () => printFillDocs_(dates.filter(d => d >= dvPrint.from && d <= dvPrint.to))
    }, "인쇄")), /*#__PURE__*/React.createElement("div", {
      style: {
        background: "#3a3f47",
        color: "#fff",
        display: "flex",
        alignItems: "center",
        gap: "6px",
        padding: "6px 12px"
      }
    }, /*#__PURE__*/React.createElement("button", {
      style: barBtn,
      onClick: () => dvGoTo_(dvIdx - 1, true)
    }, "◀ 전날"), /*#__PURE__*/React.createElement("div", {
      style: {
        flex: 1,
        textAlign: "center",
        fontSize: "15px",
        fontWeight: 800
      }
    }, docView.loading ? "불러오는 중..." : `${cd.getMonth() + 1}월 ${cd.getDate()}일 (${WEEKDAYS[cd.getDay()]})${curD === today ? " · 오늘" : ""}`, !docView.loading && /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#bbb",
        fontWeight: 400,
        fontSize: "13px",
        marginLeft: "8px"
      }
    }, dvIdx + 1, " / ", dates.length)), /*#__PURE__*/React.createElement("button", {
      style: barBtn,
      onClick: () => dvGoTo_(dvIdx + 1, true)
    }, "다음날 ▶")), /*#__PURE__*/React.createElement("div", {
      ref: dvScrollRef,
      style: {
        flex: "1 1 auto",
        overflow: "auto",
        WebkitOverflowScrolling: "touch",
        touchAction: "pan-x pan-y",
        overscrollBehavior: "contain"
      },
      onTouchStart: onPinchStart,
      onTouchMove: onPinchMove,
      onTouchEnd: onPinchEnd,
      onTouchCancel: onPinchEnd,
      onScroll: () => {
        const sc = dvScrollRef.current;
        if (!sc) return;
        const top0 = sc.getBoundingClientRect().top;
        const line = sc.clientHeight * 0.35;
        let k = 0;
        dvPageEls_().forEach((el, i) => {
          if (el.getBoundingClientRect().top - top0 <= line) k = i;
        });
        if (k !== dvIdx) setDvIdx(k);
      }
    }, docView.loading ? /*#__PURE__*/React.createElement("div", {
      style: {
        color: "#fff",
        textAlign: "center",
        padding: "60px 0",
        fontSize: "16px"
      }
    }, "📄 문서를 불러오는 중이에요...") : /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        justifyContent: "center",
        minWidth: "100%",
        width: "max-content"
      }
    }, /*#__PURE__*/React.createElement("div", {
      ref: dvInnerRef,
      style: {
        zoom: scale,
        padding: "14px 10px 40px",
        flex: "0 0 auto",
        willChange: "transform"
      }
    }, /*#__PURE__*/React.createElement("style", null, css + "[data-dvpage] .pt{display:none}"), pages.map(p => {
      const pd = new Date(p.d + "T00:00:00");
      const saved = fillDays[p.d] && fillDays[p.d].savedBy;
      return /*#__PURE__*/React.createElement("div", {
        key: p.d,
        style: {
          width: "210mm",
          margin: "0 auto 18px"
        }
      }, /*#__PURE__*/React.createElement("div", {
        style: {
          color: "#fff",
          fontSize: "13px",
          fontWeight: 700,
          margin: "0 0 5px 2px"
        }
      }, `${pd.getMonth() + 1}월 ${pd.getDate()}일 (${WEEKDAYS[pd.getDay()]})`, p.d === today ? " · 오늘" : "", " ", saved ? "✅" : "⚪ 미확인"), /*#__PURE__*/React.createElement("div", {
        "data-dvpage": p.d,
        style: {
          width: "210mm",
          height: "297mm",
          background: "#fff",
          overflow: "hidden",
          boxShadow: "0 3px 12px rgba(0,0,0,0.35)",
          outline: p.d === today ? "3px solid #7F77DD" : "none"
        }
      }, /*#__PURE__*/React.createElement("div", {
        id: p.sc,
        dangerouslySetInnerHTML: {
          __html: p.html
        }
      })));
    })))));
    return ReactDOM.createPortal(node, document.body);
  };
  const srYmAdd_ = (ym, n) => {
    const [y, m] = ym.split("-").map(Number);
    const d = new Date(y, m - 1 + n, 1);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  };
  // 그날 충당 기록을 찾기 좋은 한 줄들로 풀어요
  const srSegs_ = data => {
    const out = [];
    Object.entries(data && data.vacs || {}).forEach(([nm, v]) => out.push(`휴가 ${nm} ${v && v.type || ""}${v && v.dia ? ` (${v.dia})` : ""}`));
    Object.values(data && data.rows || {}).forEach(r => {
      if (!r || !r.name) return;
      const f = String(r.fill || "");
      const meaningful = f && !["대기", "대기확정"].includes(f) || r.note || r.userNote;
      if (!meaningful) return;
      out.push(`${r.label || r.code || ""} ${r.name}${f && !["대기", "대기확정"].includes(f) ? ` → ${f}` : ""}${r.note ? ` · ${r.note}` : ""}${r.userNote ? ` · 비고: ${r.userNote}` : ""}`);
    });
    (data && data.opsLeaves || []).forEach(o => o && out.push(`내근유고 ${o.name || ""} ${o.type || ""}`));
    (data && data.changes || []).forEach(c => {
      if (!c || !c.a) return;
      out.push(c.type === "swap" && c.b ? `교번변경 ${c.a.code} ${c.a.name} ⇄ ${c.b.code} ${c.b.name}` : `교번변경 ${c.a.name} ${c.a.code} → ${c.to || ""}`);
    });
    if (data && data.memo) out.push(`비고: ${String(data.memo).replace(/\s+/g, " ")}`);
    return out;
  };
  const runSearch_ = () => {
    const q = srQ.trim();
    if (!q) return;
    const ym0 = koreaTodayStr().slice(0, 7);
    const months = [];
    for (let i = -(srMonths - 1); i <= 1; i++) months.push(srYmAdd_(ym0, i));
    const need = months.filter(m => !srCacheRef.current[m]);
    setSrLoading(true);
    waitForFirestore().then(() => Promise.all(need.map(m => window.FillAPI.getMonth(branch, m).then(d => {
      srCacheRef.current[m] = d || {};
    })))).then(() => {
      const ql = q.toLowerCase();
      const res = [];
      months.forEach(m => {
        Object.entries(srCacheRef.current[m] || {}).forEach(([date, data]) => {
          if (!data || date.slice(0, 7) !== m) return;
          const hits = srSegs_(data).filter(t => t.toLowerCase().includes(ql));
          if (hits.length) res.push({
            date,
            hits
          });
        });
      });
      res.sort((a, b) => b.date.localeCompare(a.date));
      setSrRes(res.slice(0, 200));
    }).catch(err => alert("검색하지 못했어요: " + (err && err.message || err))).finally(() => setSrLoading(false));
  };
  const srGo_ = d => {
    if (anyDirty() && !confirm("저장하지 않은 변경이 있어요. 그날로 이동할까요?")) return;
    setDrafts({});
    setViewYear(parseInt(d.slice(0, 4), 10));
    setViewMonth(parseInt(d.slice(5, 7), 10) - 1);
    setSelectedDate(d);
    setSrOpen(false);
  };
  const srMark_ = t => {
    const q = srQ.trim().toLowerCase();
    const i = q ? t.toLowerCase().indexOf(q) : -1;
    if (i < 0) return t;
    return [t.slice(0, i), /*#__PURE__*/React.createElement("mark", {
      key: "m",
      style: {
        background: "#FAC775",
        padding: "0 1px"
      }
    }, t.slice(i, i + q.length)), t.slice(i + q.length)];
  };
  const renderSearch_ = () => {
    const chip = (n, label) => /*#__PURE__*/React.createElement("button", {
      key: n,
      type: "button",
      onClick: () => setSrMonths(n),
      style: {
        border: srMonths === n ? "none" : "1px solid #ccc",
        background: srMonths === n ? "#185FA5" : "#fff",
        color: srMonths === n ? "#fff" : "#444",
        borderRadius: "14px",
        padding: "4px 12px",
        fontSize: "13px",
        fontWeight: 700,
        cursor: "pointer"
      }
    }, label);
    const node = /*#__PURE__*/React.createElement("div", {
      style: {
        position: "fixed",
        inset: 0,
        zIndex: 400,
        background: "#fff",
        display: "flex",
        flexDirection: "column"
      },
      onClick: e => e.stopPropagation(),
      onMouseDown: e => e.stopPropagation(),
      onTouchStart: e => e.stopPropagation(),
      onTouchEnd: e => e.stopPropagation()
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        background: "#1b3a5c",
        color: "#fff",
        display: "flex",
        alignItems: "center",
        padding: "10px 14px"
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: "17px",
        fontWeight: 800,
        flex: 1
      }
    }, "🔍 지난 충당 기록 검색"), /*#__PURE__*/React.createElement("button", {
      onClick: () => setSrOpen(false),
      "aria-label": "닫기",
      style: {
        border: "none",
        background: "transparent",
        color: "#fff",
        fontSize: "22px",
        cursor: "pointer"
      }
    }, "✕")), /*#__PURE__*/React.createElement("div", {
      style: {
        padding: "12px 14px 6px",
        maxWidth: "720px",
        width: "100%",
        margin: "0 auto",
        boxSizing: "border-box"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: "6px"
      }
    }, /*#__PURE__*/React.createElement("input", {
      value: srQ,
      autoFocus: true,
      placeholder: "이름·휴가명·근무명·비고 (예: 임시열차, 노조, 시운전)",
      onChange: e => setSrQ(e.target.value),
      onKeyDown: e => {
        if (e.key === "Enter") runSearch_();
      },
      style: {
        flex: 1,
        minWidth: 0,
        height: "40px",
        fontSize: "15px",
        padding: "0 12px",
        border: "1.5px solid #378ADD",
        borderRadius: "8px",
        boxSizing: "border-box"
      }
    }), /*#__PURE__*/React.createElement("button", {
      onClick: runSearch_,
      disabled: srLoading,
      style: {
        border: "none",
        background: "#185FA5",
        color: "#fff",
        borderRadius: "8px",
        padding: "0 16px",
        fontSize: "15px",
        fontWeight: 800,
        cursor: "pointer"
      }
    }, srLoading ? "찾는 중..." : "검색")), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        marginTop: "8px",
        flexWrap: "wrap"
      }
    }, chip(3, "3개월"), chip(6, "6개월"), chip(12, "1년"), /*#__PURE__*/React.createElement("span", {
      style: {
        marginLeft: "auto",
        fontSize: "12px",
        color: "#888"
      }
    }, "저장된 충당 기록에서 찾아요"))), /*#__PURE__*/React.createElement("div", {
      style: {
        flex: "1 1 auto",
        overflow: "auto",
        padding: "0 14px 30px",
        maxWidth: "720px",
        width: "100%",
        margin: "0 auto",
        boxSizing: "border-box"
      }
    }, srRes === null ? /*#__PURE__*/React.createElement("div", {
      style: {
        color: "#888",
        fontSize: "14px",
        padding: "30px 0",
        textAlign: "center",
        lineHeight: 1.7
      }
    }, "찾고 싶은 이름·휴가명·근무명·비고를 넣고 검색을 눌러주세요.", /*#__PURE__*/React.createElement("br", null), "찾은 날을 누르면 그날 충당 현황으로 이동해요.") : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        color: "#888",
        margin: "6px 0 4px"
      }
    }, srRes.length ? `${srRes.length}일에서 찾았어요` : "찾은 기록이 없어요"), srRes.map(r => {
      const dd = new Date(r.date + "T00:00:00");
      return /*#__PURE__*/React.createElement("div", {
        key: r.date,
        onClick: () => srGo_(r.date),
        style: {
          borderTop: "1px solid #eee",
          padding: "9px 2px",
          cursor: "pointer"
        }
      }, /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center"
        }
      }, /*#__PURE__*/React.createElement("b", {
        style: {
          fontSize: "14px",
          color: "#1b3a5c"
        }
      }, `${r.date} (${WEEKDAYS[dd.getDay()]})`), /*#__PURE__*/React.createElement("span", {
        style: {
          fontSize: "12px",
          color: "#185FA5",
          fontWeight: 700
        }
      }, "그날로 이동 ›")), r.hits.slice(0, 4).map((t, i) => /*#__PURE__*/React.createElement("div", {
        key: i,
        style: {
          fontSize: "13px",
          color: "#444",
          marginTop: "2px",
          wordBreak: "keep-all"
        }
      }, srMark_(t))), r.hits.length > 4 && /*#__PURE__*/React.createElement("div", {
        style: {
          fontSize: "12px",
          color: "#888",
          marginTop: "2px"
        }
      }, "외 ", r.hits.length - 4, "건"));
    }))));
    return ReactDOM.createPortal(node, document.body);
  };
  const navBtn = (label, delta) => /*#__PURE__*/React.createElement("button", {
    style: {
      ...adminStyles.adminBtn,
      background: "#f1f3f6",
      color: "#1b3a5c",
      fontSize: "18px",
      padding: "4px 14px"
    },
    onClick: () => moveDate(delta)
  }, label);
  const renderDetail = () => {
    if (!selectedDate || loading && !loadedOnce) return null;
    if (docView) return renderDocView_();
    if (srOpen) return renderSearch_();
    if (isWide) {
      return renderFloatingWindow_(win, 1300, closeDetail, /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          gap: "10px",
          flex: "1 1 auto",
          minHeight: 0
        }
      }, renderDayColumn(addDays(selectedDate, -1), false), renderDayColumn(selectedDate, true), renderDayColumn(addDays(selectedDate, 1), false)), /*#__PURE__*/React.createElement("div", {
        style: {
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "12px",
          marginBottom: "10px",
          flexShrink: 0,
          position: "relative"
        }
      }, /*#__PURE__*/React.createElement("div", {
        style: {
          position: "absolute",
          left: 0,
          top: "50%",
          transform: "translateY(-50%)",
          display: "flex",
          gap: "6px"
        }
      }, /*#__PURE__*/React.createElement("button", {
        style: {
          ...adminStyles.adminBtn,
          background: "#EEEDFE",
          color: "#3C3489",
          border: "1px solid #AFA9EC",
          fontSize: "14px",
          fontWeight: 800,
          padding: "6px 12px",
          whiteSpace: "nowrap"
        },
        onClick: openDocView_
      }, "🗂️ 모아보기"), /*#__PURE__*/React.createElement("button", {
        style: {
          ...adminStyles.adminBtn,
          background: "#E6F1FB",
          color: "#0C447C",
          border: "1px solid #85B7EB",
          fontSize: "14px",
          fontWeight: 800,
          padding: "6px 12px",
          whiteSpace: "nowrap"
        },
        onClick: () => setSrOpen(true)
      }, "🔍 검색")), navBtn("‹", -1), /*#__PURE__*/React.createElement("div", {
        style: {
          fontSize: "16px",
          fontWeight: 800,
          color: "#1b3a5c"
        }
      }, "📋 충당 현황 🧪 테스트 중"), navBtn("›", 1)));
    }
    return /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.overlay,
        alignItems: "safe center",
        justifyContent: "center",
        zIndex: 200
      },
      onClick: e => {
        e.stopPropagation();
        closeDetail();
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.sheet,
        maxWidth: "480px"
      },
      onClick: e => e.stopPropagation()
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        marginBottom: "8px"
      }
    }, navBtn("‹", -1), /*#__PURE__*/React.createElement("button", {
      style: {
        ...adminStyles.adminBtn,
        background: "#EEEDFE",
        color: "#3C3489",
        border: "1px solid #AFA9EC",
        fontSize: "14px",
        fontWeight: 800,
        padding: "6px 12px",
        whiteSpace: "nowrap"
      },
      onClick: openDocView_
      }, "🗂️ 모아보기"), /*#__PURE__*/React.createElement("button", {
        style: {
          ...adminStyles.adminBtn,
          background: "#E6F1FB",
          color: "#0C447C",
          border: "1px solid #85B7EB",
          fontSize: "14px",
          fontWeight: 800,
          padding: "6px 12px",
          whiteSpace: "nowrap"
        },
        onClick: () => setSrOpen(true)
      }, "🔍 검색"), navBtn("›", 1)), /*#__PURE__*/React.createElement("div", {
      style: {
        overflowX: "hidden"
      },
      onTouchStart: handleFsDayTouchStart,
      onTouchMove: handleFsDayTouchMove,
      onTouchEnd: handleFsDayTouchEnd
    }, /*#__PURE__*/React.createElement("div", {
      ref: fsDayRef,
      style: {
        transform: `translateX(${fsDaySlideX}px)`,
        transition: fsDaySlideTr ? "transform 220ms ease" : "none"
      }
    }, renderDayColumn(selectedDate, true))), /*#__PURE__*/React.createElement("button", {
      style: {
        ...styles.button,
        marginTop: "8px"
      },
      onClick: closeDetail
    }, "닫기")));
  };
  const firstDow = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const cells = [...Array(firstDow).fill(null), ...Array.from({
    length: daysInMonth
  }, (_, i) => i + 1)];
  return /*#__PURE__*/React.createElement("div", {
    style: modal.overlay,
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#f7f4ee",
      width: "100%",
      maxWidth: "480px",
      margin: "0 auto",
      minHeight: "100vh"
    },
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: cal.header
  }, /*#__PURE__*/React.createElement("div", {
    style: cal.headerTop
  }, /*#__PURE__*/React.createElement("div", {
    style: cal.userName
  }, "📋 충당 현황 🧪 테스트 중"), /*#__PURE__*/React.createElement("div", {
    style: cal.headerBtnRow
  }, /*#__PURE__*/React.createElement("button", {
    style: adminStyles.adminBtn,
    onClick: onClose
  }, "닫기"))), /*#__PURE__*/React.createElement("div", {
    style: cal.navRow
  }, /*#__PURE__*/React.createElement("button", {
    style: cal.navBtn,
    onClick: () => changeMonth(-1)
  }, "‹"), /*#__PURE__*/React.createElement("div", {
    style: cal.monthTitle
  }, viewYear, "년 ", viewMonth + 1, "월"), /*#__PURE__*/React.createElement("button", {
    style: cal.navBtn,
    onClick: () => changeMonth(1)
  }, "›")), /*#__PURE__*/React.createElement("div", {
    style: cal.weekRow
  }, WEEKDAYS.map((w, i) => /*#__PURE__*/React.createElement("div", {
    key: w,
    style: {
      color: i === 0 ? "#ff8a80" : i === 6 ? "#8ecdff" : "#c9d4de"
    }
  }, w))), /*#__PURE__*/React.createElement("div", {
    style: cal.railDivider
  })), loading && !loadedOnce ? /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "24px"
    }
  }, "불러오는 중...") : /*#__PURE__*/React.createElement("div", {
    style: {
      overflow: "hidden",
      width: "100%",
      opacity: loading ? 0.6 : 1
    },
    onTouchStart: handleFsTouchStart,
    onTouchMove: handleFsTouchMove,
    onTouchEnd: handleFsTouchEnd
  }, /*#__PURE__*/React.createElement("div", {
    ref: fsGridRef,
    style: {
      ...cal.grid,
      transform: `translateX(${fsSlideX}px)`,
      transition: fsSlideTr ? "transform 220ms ease" : "none"
    }
  }, cells.map((d, i) => {
    if (d === null) return /*#__PURE__*/React.createElement("div", {
      key: i,
      style: cal.emptyCell
    });
    const key = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`;
    const day = buildDay(key, false);
    const n = day.count;
    const isDraft_ = !!(fillDays[key] && fillDays[key].draft);
    return /*#__PURE__*/React.createElement("div", {
      key: i,
      style: {
        ...cal.dayCell(key === todayKey),
        ...(isDraft_ ? {
          boxShadow: "inset 0 0 0 2px #EF9F27"
        } : {})
      },
      onClick: () => {
        setDrafts({});
        setSelectedDate(key);
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: cal.dayNum(getDayType(key, holidaySet))
    }, d), /*#__PURE__*/React.createElement("div", {
      style: cal.dayDivider
    }), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        fontWeight: 800,
        color: n === 0 ? "#9aa1a9" : day.done ? "#1caa5c" : day.doneCount > 0 ? "#0F6E56" : "#b26a00"
      }
    }, isDraft_ ? "💾임시" : n > 0 && day.done ? "확정" : n > 0 && day.doneCount > 0 ? `확정${day.doneCount}` : "신청"), /*#__PURE__*/React.createElement("div", {
      style: cal.dayBadge(n === 0 ? "#b8bec6" : day.done ? "#1caa5c" : "#e08a20")
    }, n));
  }))), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "12px",
      color: "#888",
      padding: "10px 16px",
      lineHeight: 1.6
    }
  }, "숫자 = 그날 휴가자 수 · 주황 \"신청\": 아직 충당 안 됐거나 운용 확인 전이에요 (확정3 = 3명 끝남) · 녹색 \"확정\": 휴가자 전원 충당·확인 + 대기도 모두 정해졌어요")), renderDetail(), renderBigView(), renderShareImg());
}
function HyuchungdangAdminPanel({
  branch,
  onClose,
  employees,
  managers,
  holidaySet,
  monthMap: parentMonthMap,
  monthMapYm
}) {
  useReadTag_("휴충당 관리");
  const now = new Date();
  const [viewYear, setViewYear] = useState(now.getFullYear());
  const [viewMonth, setViewMonth] = useState(now.getMonth()); // 0-indexed
  const [allRequests, setAllRequests] = useState([]); // 이 소속의 전체 휴충당 신청(모든 상태)
  const [loading, setLoading] = useState(true);
  const [selectedDate, setSelectedDate] = useState(null); // 상세 팝업용
  const [editingConfirmId, setEditingConfirmId] = useState(null); // 확인자 재수정 중인 신청 id
  const [showAssignForm, setShowAssignForm] = useState(false); // "+ 휴충당 지정" 폼 표시 여부
  const [assignTargetId, setAssignTargetId] = useState("");
  const [assignSubstituteDia, setAssignSubstituteDia] = useState("");
  // 📌 이 날 등록된 근무(대상자 미정으로 등록한 시운전·임시열차 등) - 보고 있는 달만, 달력에서 이미 읽은 달이면 다시 안 읽어요
  const [regByDate, setRegByDate] = useState({});
  const regLoaded_ = useRef({});
  useEffect(() => {
    const ym = `${viewYear}-${pad2(viewMonth + 1)}`;
    if (regLoaded_.current[ym]) return;
    regLoaded_.current[ym] = true;
    const build = list => {
      const byDate = {};
      (list || []).forEach(v => {
        if (v && v.date) (byDate[v.date] = byDate[v.date] || []).push(v);
      });
      const m = {};
      Object.keys(byDate).forEach(d => {
        const r = registeredDuties_(byDate[d]);
        if (r.length) m[d] = r;
      });
      setRegByDate(prev => ({
        ...prev,
        ...m
      }));
    };
    if (monthMapYm === ym && parentMonthMap) {
      build(Object.values(parentMonthMap).flat());
      return;
    }
    const end = `${ym}-${pad2(new Date(viewYear, viewMonth + 1, 0).getDate())}`;
    waitForFirestore().then(() => VacFacade.getByRange(`${ym}-01`, end, branch)).then(build).catch(() => {
      regLoaded_.current[ym] = false;
    });
  }, [viewYear, viewMonth]);
  const regOpts_ = d => (regByDate[d] || []).map(c => ({
    value: c,
    label: "📌 등록된 근무: 🚆 " + c
  }));
  const [assignSaving, setAssignSaving] = useState(false);

  // 월 달력 스와이프용 (휴가 달력과 동일한 방식)
  const touchStartX = useRef(null);
  const gridRef = useRef(null);
  const [slideX, setSlideX] = useState(0);
  const [slideTransition, setSlideTransition] = useState(false);

  // 날짜 상세 팝업 스와이프용 (휴가 상세창과 동일한 방식)
  const dayTouchStartX = useRef(null);
  const dayGridRef = useRef(null);
  // 신청자 표 - 날짜를 넘기면 항상 맨 앞(이름)부터 보이게, 표가 넓으면 손으로 밀어서 오른쪽(삭제)을 봐요
  const hyuTableScrollRef = useRef(null);
  useEffect(() => {
    if (hyuTableScrollRef.current) hyuTableScrollRef.current.scrollLeft = 0;
  }, [selectedDate]);
  // 표가 화면보다 넓을 때는 표 위에서 미는 동작이 날짜 넘기기가 아니라 표 옆으로 밀기가 되게 해요
  const stopIfTableScrolls_ = e => {
    const el = hyuTableScrollRef.current;
    if (el && el.scrollWidth > el.clientWidth + 2) e.stopPropagation();
  };
  const [daySlideX, setDaySlideX] = useState(0);
  const [daySlideTransition, setDaySlideTransition] = useState(false);

  // PC(넓은 화면)인지 감지 - 넓은 화면에서는 상세 팝업 바깥을 클릭해도 안 닫히게 하기 위함
  const [isWideScreen, setIsWideScreen] = useState(typeof window !== "undefined" && window.innerWidth >= 640);
  useEffect(() => {
    const onResize = () => setIsWideScreen(window.innerWidth >= 640);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 충당교번 드롭다운/지정 대상자 계산용 - 그 소속의 교번틀 코드 목록·직원 목록
  const teamKey = REVERSE_TEAM_MAP[branch];
  const order = GYOBUN_ORDER[teamKey] || [];
  const branchEmployees = (employees || []).filter(e => e.branch === branch);
  const templateCodes = order.filter(c => branchEmployees.some(e => e.code === c));
  const otherCodes = [...new Set(branchEmployees.map(e => e.code))].filter(c => !templateCodes.includes(c));
  const branchCodes = [...templateCodes, ...otherCodes];
  // 휴충당 충당교번 드롭다운용 - 일반 교번 뒤에 임시열차(임시1~4)도 고를 수 있어요
  const HYU_TEMP_CODES = ["임시1", "임시2", "임시3", "임시4"];
  const substituteCodes = [...branchCodes, ...HYU_TEMP_CODES.filter(c => !branchCodes.includes(c))];
  // 휴휴 교번(빨간 표시·⭐) - 교번틀에서 자동으로 찾아요
  const hyuHyuSet = getHyuHyuCodeSet(branch);

  // 확인자 드롭다운용 - 그 소속 운용 명단 (이름순)
  const branchManagerNames = (managers || []).filter(m => m.branch === branch).map(m => m.name).sort((a, b) => a.localeCompare(b, "ko"));
  // 📉 읽기 절약 - 화면에 필요한 기간(최근 2주 ~ 앞으로)만 매번 새로 읽어요. 보고 있는 달이 그보다 앞이면 그 달만 더 읽어요.
  //  "올해 확정 ○건"에 필요한 지난 기록(2주보다 오래된 것)은 이 기기에 저장해 두고, 새로 생긴 날짜만 이어서 읽어요 (한 달에 한 번은 전체 새로).
  const hyuLiveFrom_ = addDaysStr_(todayStr(), -14);
  const hyuFetchedRef_ = useRef({});
  const load = () => {
    setLoading(true);
    hyuFetchedRef_.current = {};
    const live = () => window.HyuchungdangAPI.getByRange ? hyuRangeCached_(hyuLiveFrom_, "9999-12-31").then(list => (list || []).filter(r => r.branch === branch)) : window.HyuchungdangAPI.listAllForBranch(branch);
    waitForFirestore().then(live).then(data => {
      setAllRequests(data || []);
      setTimeout(() => loadMonthExtra_(viewYearRef_.current, viewMonthRef_.current), 0);
    }).catch(err => alert("불러오기 실패: " + (err && err.message ? err.message : err))).finally(() => setLoading(false));
  };
  const viewYearRef_ = useRef(viewYear);
  const viewMonthRef_ = useRef(viewMonth);
  viewYearRef_.current = viewYear;
  viewMonthRef_.current = viewMonth;
  // 최근 2주보다 앞선 달을 보면 그 달만 한 번 더 읽어서 합쳐요
  const loadMonthExtra_ = (y, m) => {
    if (!window.HyuchungdangAPI.getByRange) return;
    const start = `${y}-${pad2(m + 1)}-01`;
    if (start >= hyuLiveFrom_) return;
    const key = start.slice(0, 7);
    if (hyuFetchedRef_.current[key]) return;
    hyuFetchedRef_.current[key] = true;
    const end = `${y}-${pad2(m + 1)}-${pad2(new Date(y, m + 1, 0).getDate())}`;
    const to = end < hyuLiveFrom_ ? end : addDaysStr_(hyuLiveFrom_, -1);
    waitForFirestore().then(() => hyuRangeCached_(addDaysStr_(start, -1), to)).then(list => {
      const add = (list || []).filter(r => r.branch === branch);
      setAllRequests(prev => {
        const mp = new Map(prev.map(r => [r.id, r]));
        add.forEach(r => {
          if (!mp.has(r.id)) mp.set(r.id, r);
        });
        return Array.from(mp.values());
      });
    }).catch(err => {
      hyuFetchedRef_.current[key] = false;
      console.warn("휴충당 지난 달 불러오기 실패:", err);
    });
  };
  // 그 해 확정 건수용 지난 기록 (최근 2주보다 오래된 것) - 이 기기에 저장해 두고 이어서 읽어요
  const [hyuPast_, setHyuPast_] = useState({});
  const hyuPastBusy_ = useRef({});
  const ensureHyuPast_ = year => {
    if (!window.HyuchungdangAPI.getByRange || hyuPastBusy_.current[year]) return;
    const today = todayStr();
    const yStart = `${year}-01-01`;
    const yEnd = `${year}-12-31`;
    const cut = addDaysStr_(hyuLiveFrom_, -1);
    const target = yEnd < cut ? yEnd : cut;
    if (target < yStart) {
      setHyuPast_(prev => prev[year] ? prev : {
        ...prev,
        [year]: []
      });
      return;
    }
    // 1) 이 기기에 저장해 둔 게 최신이면 그대로 (읽기 0)
    const key = `hyu_past_v1_${branch}${window.APP_STORAGE_SUFFIX || ""}_${year}`;
    let c = null;
    try {
      c = JSON.parse(localStorage.getItem(key) || "null");
    } catch (_) {}
    const okRecs = x => x && Array.isArray(x.recs) && x.upTo;
    const useRecs = (recs, upTo, fullAt) => {
      try {
        localStorage.setItem(key, JSON.stringify({
          upTo,
          fullAt: fullAt || "",
          recs
        }));
      } catch (_) {}
      setHyuPast_(prev => ({
        ...prev,
        [year]: recs
      }));
    };
    if (okRecs(c) && c.upTo >= target) {
      setHyuPast_(prev => ({
        ...prev,
        [year]: c.recs
      }));
      return;
    }
    const slimOf = list => (list || []).filter(r => r.branch === branch).map(r => ({
      id: r.id,
      employeeId: r.employeeId,
      date: r.date,
      status: r.status,
      confirmed: !!r.confirmedBy
    }));
    const API = window.SystemAPI;
    const hasShared = !!(API && API.getHyuStats && API.saveHyuStats);
    hyuPastBusy_.current[year] = true;
    // 2) 운용 기기가 같이 쓰는 요약 문서(1건)를 읽고, 그 뒤로 새로 생긴 며칠치만 더 읽어요
    //    한 달에 한 번 전체로 다시 맞추는 건 슈퍼관리자 기기에서만 해요 (기기마다 수천 건씩 읽지 않게)
    waitForFirestore().then(() => hasShared ? API.getHyuStats(branch, year).catch(() => null) : null).then(sh0 => {
      // (index.html이 예전 것이면 요약 문서 없이 이 기기 저장분으로 예전처럼 해요)
      //  요약 문서가 아직 없거나 못 읽으면(권한 등) 이 기기 저장분에서 이어가요 - 기기마다 매일 전체를 읽는 일이 없게
      const fromShared = hasShared && okRecs(sh0);
      const sh = fromShared ? sh0 : okRecs(c) ? c : null;
      const shOk = okRecs(sh);
      const rebuild = !shOk || (fromShared ? window.__vacSuperAdmin : true) && (!sh.fullAt || diffDays_(sh.fullAt, today) >= 30);
      if (!rebuild && sh.upTo >= target) {
        useRecs(sh.recs, sh.upTo, sh.fullAt);
        return;
      }
      const from = rebuild ? yStart : addDaysStr_(sh.upTo, 1);
      return window.HyuchungdangAPI.getByRange(from, target).then(list => {
        const slim = slimOf(list);
        let recs = slim;
        if (!rebuild) {
          const mp = new Map(sh.recs.map(r => [r.id, r]));
          slim.forEach(r => mp.set(r.id, r));
          recs = Array.from(mp.values());
        }
        const fullAt = rebuild ? today : sh.fullAt;
        useRecs(recs, target, fullAt);
        if (hasShared) API.saveHyuStats(branch, year, {
          upTo: target,
          fullAt,
          recs
        }).catch(e => console.warn("휴충당 요약 저장 실패:", e));
      });
    }).catch(err => console.warn("휴충당 지난 기록 불러오기 실패:", err)).finally(() => {
      hyuPastBusy_.current[year] = false;
    });
  };
  useEffect(() => {
    loadMonthExtra_(viewYear, viewMonth);
    ensureHyuPast_(String(viewYear));
  }, [viewYear, viewMonth]);
  useEffect(() => {
    load();
    ensureHyuPast_(todayStr().slice(0, 4));
  }, []);
  const changeMonth = delta => {
    let y = viewYear;
    let m = viewMonth + delta;
    if (m < 0) {
      m = 11;
      y -= 1;
    }
    if (m > 11) {
      m = 0;
      y += 1;
    }
    setViewYear(y);
    setViewMonth(m);
  };
  const handleTouchStart = e => {
    touchStartX.current = e.touches[0].clientX;
    setSlideTransition(false);
  };
  const handleTouchMove = e => {
    if (touchStartX.current == null) return;
    setSlideX(e.touches[0].clientX - touchStartX.current);
  };
  const handleTouchEnd = () => {
    if (touchStartX.current == null) return;
    const dx = slideX;
    touchStartX.current = null;
    const width = gridRef.current ? gridRef.current.offsetWidth : 320;
    if (Math.abs(dx) > 60) {
      const dir = dx < 0 ? 1 : -1;
      setSlideTransition(true);
      setSlideX(-dir * width);
      setTimeout(() => {
        changeMonth(dir);
        setSlideTransition(false);
        setSlideX(dir * width);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            setSlideTransition(true);
            setSlideX(0);
          });
        });
      }, 220);
    } else {
      setSlideTransition(true);
      setSlideX(0);
    }
  };

  // 상세 팝업 안에서 이전/다음 날짜로 이동 (화살표 버튼 + 스와이프 공용)
  const changeSelectedDate = delta => {
    if (!selectedDate) return;
    const d = new Date(selectedDate + "T00:00:00");
    d.setDate(d.getDate() + delta);
    const newYear = d.getFullYear();
    const newMonth = d.getMonth();
    const newDateStr = `${newYear}-${pad2(newMonth + 1)}-${pad2(d.getDate())}`;
    if (newYear !== viewYear || newMonth !== viewMonth) {
      setViewYear(newYear);
      setViewMonth(newMonth);
    }
    setSelectedDate(newDateStr);
    setShowAssignForm(false);
    setEditingConfirmId(null);
  };
  const handleDayTouchStart = e => {
    dayTouchStartX.current = e.touches[0].clientX;
    setDaySlideTransition(false);
  };
  const handleDayTouchMove = e => {
    if (dayTouchStartX.current == null) return;
    setDaySlideX(e.touches[0].clientX - dayTouchStartX.current);
  };
  const handleDayTouchEnd = () => {
    if (dayTouchStartX.current == null) return;
    dayTouchStartX.current = null;
    const dx = daySlideX;
    const width = dayGridRef.current ? dayGridRef.current.offsetWidth : 320;
    if (Math.abs(dx) > 60) {
      const dir = dx < 0 ? 1 : -1;
      setDaySlideTransition(true);
      setDaySlideX(-dir * width);
      setTimeout(() => {
        changeSelectedDate(dir);
        setDaySlideTransition(false);
        setDaySlideX(dir * width);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            setDaySlideTransition(true);
            setDaySlideX(0);
          });
        });
      }, 220);
    } else {
      setDaySlideTransition(true);
      setDaySlideX(0);
    }
  };

  // 신청중인 것만 실제 "달력에 보이는 신청"으로 취급 (취소된 건 집계·목록 어디에도 안 잡힘)
  const activeRequests = allRequests.filter(r => r.status === "신청중");
  const monthMap = {};
  activeRequests.forEach(r => {
    if (!monthMap[r.date]) monthMap[r.date] = [];
    monthMap[r.date].push(r);
  });

  // 특정 직원의 특정 날짜 실제 교번 계산 (운용이 직접 지정할 때, 원래 교번을 자동으로 채워주기 위함)
  const codeForEmployeeOnDate = (empId, dateStr) => {
    const emp = branchEmployees.find(e => e.id === empId);
    if (!emp || !BASE_DATE || !order.length) return "";
    const bc = baseCodeForPersonOnDate_(employees, emp.name, emp.branch, dateStr, emp.baseCode);
    if (!bc) return "";
    const offset = diffDays_(BASE_DATE, dateStr);
    return shiftCodeByDays_(order, bc, offset);
  };

  // 그 직원이 올해 확정(충당교번+확인까지 마침)한 휴충당 총 건수
  const confirmedCountForEmployee = (empId, dateStr) => {
    const year = dateStr.slice(0, 4);
    const liveIds = new Set(allRequests.map(r => r.id));
    const live = allRequests.filter(r => r.employeeId === empId && r.date.startsWith(year) && r.status !== "취소됨" && r.confirmedBy).length;
    // 최근 2주보다 오래된 기록은 저장해 둔 것에서 세요 (화면에 이미 읽힌 건 빼고)
    const past = (hyuPast_[year] || []).filter(r => !liveIds.has(r.id) && r.employeeId === empId && r.date.startsWith(year) && r.status !== "취소됨" && r.confirmed).length;
    return live + past;
  };

  // 목록 안의 특정 신청 건을 부분 수정 (충당교번/확인자) - 로컬 상태도 같이 갱신
  const patchRequest = (r, patch) => {
    window.HyuchungdangAPI.update(r.id, patch).then(() => {
      setAllRequests(prev => prev.map(x => x.id === r.id ? {
        ...x,
        ...patch
      } : x));
    }).catch(err => alert("수정 실패: " + (err && err.message ? err.message : err)));
  };

  // 예전부터 있던 신청 건 중 신청 시각(requestedAt)이 아예 없는 것만, 지금 시각으로 한 번 채워줘요.
  // 앞으로 새로 들어오는 신청은 이미 자동으로 시각이 기록되니, 이건 옛날 건 보완용 일회성 도구예요.
  const handleFillMissingTimestamps = () => {
    const targets = (allRequests || []).filter(r => !r.requestedAt);
    if (targets.length === 0) {
      alert("시각이 비어있는 신청 건이 없어요.");
      return;
    }
    if (!confirm(`시각이 없는 신청 ${targets.length}건에 지금 시각을 채워넣을까요?`)) return;
    Promise.all(targets.map(r => window.HyuchungdangAPI.update(r.id, {
      requestedAt: new Date()
    }))).then(() => {
      alert(`${targets.length}건에 시각을 채웠어요.`);
      load();
    }).catch(err => alert("처리 실패: " + (err && err.message ? err.message : err)));
  };
  const handleConfirmSelect = (r, name) => {
    if (!r.substituteDia) {
      alert("충당교번을 먼저 선택해주세요");
      return;
    }
    patchRequest(r, {
      confirmedBy: name,
      notified: false
    });
    setEditingConfirmId(null);
  };

  // 운용이 "확정 취소" - 신청 자체는 그대로 두고, 충당교번/확인만 다시 빈 상태로 되돌려요.
  // (막판 사정 변경 대응용. 신청을 취소하는 게 아니라서 기관사 본인 목록엔 아무 변화 없어요 -
  // 여전히 "신청중"으로 그대로 보여요.)
  const handleCancelByAdmin = r => {
    if (!confirm(`${r.name}님의 ${r.date} 휴충당 확정을 취소할까요? (신청 자체는 유지돼요)`)) return;
    patchRequest(r, {
      substituteDia: "",
      confirmedBy: ""
    });
  };

  // "+ 휴충당 지정"으로 운용이 직접 등록한 건 - 사람을 잘못 골랐거나 할 때 완전히 지울 수 있어요.
  // (신청자 본인이 낸 건 아니라서 흔적을 남길 필요 없이 그냥 삭제해요)
  const handleRemoveAssigned = r => {
    // 본인이 신청한 건도 (인사이동 등으로 필요 없어졌을 때) 운용·관리자가 지울 수 있어요 - 확정된 건은 먼저 "확정취소"
    const msg = r.assignedByAdmin ? `${r.name}님으로 지정한 ${r.date} 휴충당을 완전히 삭제할까요?` : `${r.name}님이 신청한 ${r.date} 휴충당 신청을 완전히 삭제할까요?\n(인사이동 등으로 필요 없어진 신청을 정리할 때 써주세요)`;
    if (!confirm(msg)) return;
    window.HyuchungdangAPI.remove(r.id).then(() => {
      setAllRequests(prev => prev.filter(x => x.id !== r.id));
    }).catch(err => alert("삭제 실패: " + (err && err.message ? err.message : err)));
  };
  const openAssignForm = () => {
    setAssignTargetId("");
    setAssignSubstituteDia("");
    setShowAssignForm(true);
  };
  const handleAssign = () => {
    const emp = branchEmployees.find(e => e.id === assignTargetId);
    if (!emp) {
      alert("대상자를 선택해주세요");
      return;
    }
    if (activeRequests.some(r => r.employeeId === emp.id && r.date === selectedDate)) {
      alert("이미 그 날짜에 신청(또는 지정)된 기록이 있어요");
      return;
    }
    setAssignSaving(true);
    const id = `${emp.id}_${selectedDate}`;
    const originalDia = codeForEmployeeOnDate(emp.id, selectedDate);
    window.HyuchungdangAPI.request(id, {
      employeeId: emp.id,
      name: emp.name,
      branch,
      date: selectedDate,
      originalDia,
      assignedByAdmin: true,
      ...(assignSubstituteDia ? {
        substituteDia: assignSubstituteDia
      } : {})
    }).then(() => {
      setAllRequests(prev => [...prev, {
        id,
        employeeId: emp.id,
        name: emp.name,
        branch,
        date: selectedDate,
        originalDia,
        substituteDia: assignSubstituteDia || undefined,
        assignedByAdmin: true,
        status: "신청중"
      }]);
      setShowAssignForm(false);
      setAssignTargetId("");
      setAssignSubstituteDia("");
    }).catch(err => alert("지정 실패: " + (err && err.message ? err.message : err))).finally(() => setAssignSaving(false));
  };
  const hyuWin = useFloatingWindow_();
  const closeDetail = () => {
    setSelectedDate(null);
    setShowAssignForm(false);
    setEditingConfirmId(null);
    hyuWin.reset();
  };
  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < firstWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  const todayKey = todayStr();
  const selectedRows = selectedDate ? sortHyuchungdangForDisplay(monthMap[selectedDate] || []) : [];
  return /*#__PURE__*/React.createElement("div", {
    style: modal.overlay,
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#f7f4ee",
      width: "100%",
      maxWidth: "480px",
      margin: "0 auto",
      minHeight: "100vh"
    },
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: cal.header
  }, /*#__PURE__*/React.createElement("div", {
    style: cal.headerTop
  }, /*#__PURE__*/React.createElement("div", {
    style: cal.userName
  }, "🔁 휴충당 신청 현황"), /*#__PURE__*/React.createElement("div", {
    style: cal.headerBtnRow
  }, /*#__PURE__*/React.createElement("button", {
    style: adminStyles.adminBtn,
    onClick: onClose
  }, "닫기"))), /*#__PURE__*/React.createElement("div", {
    style: cal.navRow
  }, /*#__PURE__*/React.createElement("button", {
    style: cal.navBtn,
    onClick: () => changeMonth(-1)
  }, "‹"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: "2px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: cal.monthTitle
  }, viewYear, "년 ", viewMonth + 1, "월"), (viewYear !== now.getFullYear() || viewMonth !== now.getMonth()) && /*#__PURE__*/React.createElement("button", {
    style: {
      border: "1px solid rgba(255,255,255,0.4)",
      background: "transparent",
      color: "#cfe0ff",
      fontSize: "11px",
      fontWeight: 700,
      padding: "2px 8px",
      borderRadius: "6px"
    },
    onClick: () => {
      setViewYear(now.getFullYear());
      setViewMonth(now.getMonth());
    }
  }, "오늘로")), /*#__PURE__*/React.createElement("button", {
    style: cal.navBtn,
    onClick: () => changeMonth(1)
  }, "›")), /*#__PURE__*/React.createElement("div", {
    style: cal.weekRow
  }, WEEKDAYS.map((w, i) => /*#__PURE__*/React.createElement("div", {
    key: w,
    style: {
      color: i === 0 ? "#ff8a80" : i === 6 ? "#8ecdff" : "#c9d4de"
    }
  }, w))), /*#__PURE__*/React.createElement("div", {
    style: cal.railDivider
  })), loading ? /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "24px"
    }
  }, "불러오는 중...") : /*#__PURE__*/React.createElement("div", {
    style: {
      overflow: "hidden",
      width: "100%"
    },
    onTouchStart: handleTouchStart,
    onTouchMove: handleTouchMove,
    onTouchEnd: handleTouchEnd
  }, /*#__PURE__*/React.createElement("div", {
    ref: gridRef,
    style: {
      ...cal.grid,
      transform: `translateX(${slideX}px)`,
      transition: slideTransition ? "transform 220ms ease" : "none"
    }
  }, cells.map((d, i) => {
    if (d === null) return /*#__PURE__*/React.createElement("div", {
      key: i,
      style: cal.emptyCell
    });
    const key = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`;
    const dayRequests = monthMap[key] || [];
    const confirmedList = dayRequests.filter(r => r.confirmedBy);
    const pendingList = dayRequests.filter(r => !r.confirmedBy);
    const isConfirmedState = key < todayKey || confirmedList.length > 0;
    const displayCount = isConfirmedState ? confirmedList.length : pendingList.length;
    const badgeColor = isConfirmedState ? "#1caa5c" : displayCount > 0 ? "#e08a20" : "#ccc";
    const dayType = getDayType(key, holidaySet);
    return /*#__PURE__*/React.createElement("div", {
      key: i,
      style: cal.dayCell(key === todayKey),
      onClick: () => setSelectedDate(key)
    }, /*#__PURE__*/React.createElement("div", {
      style: cal.dayNum(dayType)
    }, d), /*#__PURE__*/React.createElement("div", {
      style: cal.dayDivider
    }), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "11px",
        color: "#aaa"
      }
    }, isConfirmedState ? "확정" : "신청"), /*#__PURE__*/React.createElement("div", {
      style: cal.dayBadge(badgeColor)
    }, displayCount));
  })))), selectedDate && (() => {
    const headerColor = dateHeaderColor(selectedDate, holidaySet);
    // 🆕 PC에서는 휴가확인 창처럼 떠있는 창 (끌어서 이동·아래로 높이 조절), 휴대폰은 지금처럼
    const wrapHyuDetail_ = sheetEl => isWideScreen ? renderFloatingWindow_(hyuWin, 560, closeDetail, /*#__PURE__*/React.createElement("div", {
      style: {
        flex: "1 1 auto",
        minHeight: 0,
        overflowY: "auto"
      }
    }, sheetEl)) : /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.overlay,
        alignItems: "safe center",
        justifyContent: "center",
        zIndex: 200
      },
      onClick: e => {
        e.stopPropagation();
        closeDetail();
      }
    }, sheetEl);
    return wrapHyuDetail_(/*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.sheet,
        maxWidth: "480px",
        ...(isWideScreen ? {
          maxWidth: "none",
          width: "100%",
          maxHeight: "none",
          margin: 0,
          padding: "4px",
          boxShadow: "none",
          background: "transparent"
        } : {})
      },
      onClick: e => e.stopPropagation()
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        marginBottom: "4px"
      }
    }, /*#__PURE__*/React.createElement("button", {
      style: {
        ...adminStyles.adminBtn,
        padding: "6px 10px",
        fontSize: "14px"
      },
      onClick: () => changeSelectedDate(-1)
    }, "‹"), /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.dateTitle,
        marginBottom: 0,
        color: headerColor
      }
    }, formatDateHeader(selectedDate)), /*#__PURE__*/React.createElement("button", {
      style: {
        ...adminStyles.adminBtn,
        padding: "6px 10px",
        fontSize: "14px"
      },
      onClick: () => changeSelectedDate(1)
    }, "›")), /*#__PURE__*/React.createElement("div", {
      style: {
        overflowX: "hidden"
      },
      onTouchStart: handleDayTouchStart,
      onTouchMove: handleDayTouchMove,
      onTouchEnd: handleDayTouchEnd
    }, /*#__PURE__*/React.createElement("div", {
      ref: dayGridRef,
      style: {
        transform: `translateX(${daySlideX}px)`,
        transition: daySlideTransition ? "transform 220ms ease" : "none"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: modal.countText
    }, "신청중 ", selectedRows.length, "명"), selectedRows.length === 0 ? /*#__PURE__*/React.createElement("div", {
      style: {
        textAlign: "center",
        color: "#aaa",
        padding: "16px 0"
      }
    }, "신청자가 없어요") : /*#__PURE__*/React.createElement("div", {
      ref: hyuTableScrollRef,
      onTouchStart: stopIfTableScrolls_,
      onTouchMove: stopIfTableScrolls_,
      onTouchEnd: stopIfTableScrolls_,
      style: {
        overflowX: "auto",
        marginBottom: "12px",
        WebkitOverflowScrolling: "touch"
      }
    }, /*#__PURE__*/React.createElement("table", {
      style: {
        width: "max-content",
        minWidth: "100%",
        borderCollapse: "collapse",
        fontSize: "13px"
      }
    }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", {
      style: {
        borderBottom: "2px solid #333"
      }
    }, /*#__PURE__*/React.createElement("th", {
      style: tbl.th
    }, "#"), /*#__PURE__*/React.createElement("th", {
      style: {
        ...tbl.th,
        textAlign: "left"
      }
    }, "이름"), /*#__PURE__*/React.createElement("th", {
      style: tbl.th
    }, "교번"), /*#__PURE__*/React.createElement("th", {
      style: tbl.th
    }, "충당교번"), /*#__PURE__*/React.createElement("th", {
      style: tbl.th
    }, "확인"), /*#__PURE__*/React.createElement("th", {
      style: tbl.th
    }, "올해 확정"), /*#__PURE__*/React.createElement("th", {
      style: tbl.th
    }), /*#__PURE__*/React.createElement("th", {
      style: tbl.th
    }))), /*#__PURE__*/React.createElement("tbody", null, selectedRows.map((r, idx) => /*#__PURE__*/React.createElement("tr", {
      key: r.id,
      style: {
        borderBottom: "1px solid #eee"
      }
    }, /*#__PURE__*/React.createElement("td", {
      style: tbl.td
    }, idx + 1), /*#__PURE__*/React.createElement("td", {
      style: {
        ...tbl.td,
        textAlign: "left",
        fontWeight: 700
      }
    }, r.name, r.requestedAt && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "11px",
        fontWeight: 400,
        color: "#888"
      }
    }, formatEntryTime(r.requestedAt))), /*#__PURE__*/React.createElement("td", {
      style: {
        ...tbl.td,
        fontWeight: 700,
        color: hyuHyuSet.has(String(r.originalDia || "").trim()) ? "#e02020" : "#1b3a5c"
      }
    }, r.originalDia || "-"), /*#__PURE__*/React.createElement("td", {
      style: tbl.td
    }, /*#__PURE__*/React.createElement(SpecialCodeSelect, {
      popup: true,
      value: r.substituteDia || "",
      options: [{
        value: "",
        label: "선택"
      }, ...regOpts_(r.date), ...substituteCodes.map(c => ({
        value: c,
        label: c
      }))],
      onChange: v => patchRequest(r, {
        substituteDia: v
      }),
      style: {
        fontSize: "12px",
        padding: "2px",
        maxWidth: "76px"
      }
    })), /*#__PURE__*/React.createElement("td", {
      style: tbl.td
    }, r.confirmedBy ? editingConfirmId === r.id ? /*#__PURE__*/React.createElement("select", {
      value: r.confirmedBy,
      onChange: e => {
        if (e.target.value) handleConfirmSelect(r, e.target.value);
      },
      onBlur: () => setEditingConfirmId(null),
      style: {
        fontSize: "11px",
        padding: "2px",
        maxWidth: "80px"
      },
      autoFocus: true
    }, branchManagerNames.map(name => /*#__PURE__*/React.createElement("option", {
      key: name,
      value: name
    }, name))) : /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#1caa5c",
        cursor: "pointer"
      },
      onClick: () => setEditingConfirmId(r.id)
    }, "✅", r.confirmedBy, " ✏️") : /*#__PURE__*/React.createElement("select", {
      value: "",
      onChange: e => {
        if (e.target.value) handleConfirmSelect(r, e.target.value);
      },
      style: {
        fontSize: "11px",
        padding: "2px",
        maxWidth: "80px"
      }
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "확인"), branchManagerNames.map(name => /*#__PURE__*/React.createElement("option", {
      key: name,
      value: name
    }, name)))), /*#__PURE__*/React.createElement("td", {
      style: tbl.td
    }, confirmedCountForEmployee(r.employeeId, r.date), "건"), /*#__PURE__*/React.createElement("td", {
      style: tbl.td
    }, r.confirmedBy && /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#e02020",
        textDecoration: "underline",
        cursor: "pointer",
        fontSize: "12px"
      },
      onClick: () => handleCancelByAdmin(r)
    }, "확정취소")), /*#__PURE__*/React.createElement("td", {
      style: tbl.td
    }, (r.assignedByAdmin || !r.confirmedBy) && /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#999",
        textDecoration: "underline",
        cursor: "pointer",
        fontSize: "12px"
      },
      onClick: () => handleRemoveAssigned(r)
    }, "삭제"))))))), !showAssignForm ? /*#__PURE__*/React.createElement("button", {
      style: {
        ...modal.addBtn,
        background: "#e08a20"
      },
      onClick: openAssignForm
    }, "+ 휴충당 지정") : /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.dateTitle,
        fontSize: "16px",
        marginTop: "10px"
      }
    }, formatDateHeader(selectedDate), " 휴충당 지정"), /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.countText,
        marginBottom: "18px"
      }
    }, "운용이 직접 지정하는 기록이에요"), /*#__PURE__*/React.createElement("div", {
      style: modal.formRow
    }, /*#__PURE__*/React.createElement("label", {
      style: modal.label
    }, "대상자"), /*#__PURE__*/React.createElement("select", {
      style: modal.input,
      value: assignTargetId,
      onChange: e => setAssignTargetId(e.target.value)
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "이름 선택"), [...branchEmployees].map(e => ({
      ...e,
      restCode: codeForEmployeeOnDate(e.id, selectedDate)
    })).filter(e => String(e.restCode || "").startsWith("휴")).sort((a, b) => {
      const na = parseInt(String(a.restCode).replace(/[^0-9]/g, ""), 10) || 0;
      const nb = parseInt(String(b.restCode).replace(/[^0-9]/g, ""), 10) || 0;
      return na - nb;
    }).map(e => {
      const isNightEligible = hyuHyuSet.has(String(e.restCode || "").trim());
      return /*#__PURE__*/React.createElement("option", {
        key: e.id,
        value: e.id
      }, isNightEligible ? "⭐ " : "", e.name, " (", e.restCode, ")");
    })), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        color: "#888",
        marginTop: "4px"
      }
    }, "그날 교번이 \"휴\"인 사람만 목록에 나와요 · ⭐ 표시는 다음날도 휴무라 야간 근무 휴충당이 가능한 교번이에요")), /*#__PURE__*/React.createElement("div", {
      style: modal.formRow
    }, /*#__PURE__*/React.createElement("label", {
      style: modal.label
    }, "충당교번"), /*#__PURE__*/React.createElement(SpecialCodeSelect, {
      style: modal.input,
      value: assignSubstituteDia,
      options: [{
        value: "",
        label: "교번을 선택해주세요"
      }, ...regOpts_(selectedDate), ...substituteCodes.map(c => ({
        value: c,
        label: c
      }))],
      onChange: v => setAssignSubstituteDia(v)
    })), /*#__PURE__*/React.createElement("button", {
      style: modal.addBtn,
      onClick: handleAssign,
      disabled: assignSaving
    }, assignSaving ? "저장 중..." : "저장"), /*#__PURE__*/React.createElement("button", {
      style: modal.closeBtn,
      onClick: () => {
        setShowAssignForm(false);
        setAssignTargetId("");
        setAssignSubstituteDia("");
      }
    }, "취소")))), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        color: "#888",
        margin: "10px 0"
      }
    }, "신청자가 없어도, 운용이 기관사와 협의 후 직접 지정할 수 있어요."), /*#__PURE__*/React.createElement("button", {
      style: modal.closeBtn,
      onClick: closeDetail
    }, "닫기")));
  })());
}
function AdminPanel({
  branch,
  isSuperAdmin,
  onClose,
  employees,
  managers
}) {
  const [tab, setTab] = useState("pending"); // "pending" | "approved"
  const [viewBranch, setViewBranch] = useState(branch); // 전체관리자만 전환 가능, 그 외엔 항상 본인 소속
  const [pending, setPending] = useState([]);
  const [approved, setApproved] = useState([]);
  const [resets, setResets] = useState([]); // 🆕 PIN 재설정 요청
  const [loading, setLoading] = useState(true);
  const load = () => {
    setLoading(true);
    waitForFirestore().then(() => Promise.all([window.ApprovalAPI.listPending(), window.ApprovalAPI.listApproved()])).then(([pendingList, approvedList]) => {
      const pl = (pendingList || []).filter(p => p.branch === viewBranch);
      const al = (approvedList || []).filter(p => p.branch === viewBranch);
      const rl = [...al, ...pl].filter(p => p.resetRequest);
      setPending(pl);
      setApproved(al);
      setResets(rl);
      if (rl.length) setTab("reset");
    }).catch(err => alert("불러오기 실패: " + (err && err.message ? err.message : err))).finally(() => setLoading(false));
  };
  useEffect(() => {
    load();
  }, [viewBranch]);
  const handleAction = (id, status) => {
    window.ApprovalAPI.setStatus(id, status).then(() => {
      setPending(prev => prev.filter(p => p.id !== id));
    });
  };
  // 🆕 PIN 재설정 요청 확인 - 예전 PIN을 지우고 "재설정됨"으로 바꿔요 (휴가 기록은 그대로)
  // 쓰던 기기에서 요청했으면 그 기기에서 다시 등록할 때 재승인 없이 바로 써요.
  const handleResetConfirm = p => {
    const r = p.resetRequest || {};
    if (!confirm(`${p.name}님의 PIN 재설정 요청을 확인할까요?\n\n${r.sameDevice ? "쓰던 폰에서 요청했어요. 새 PIN을 정하면 바로 사용할 수 있어요." : "새 폰에서 요청했어요. 새 PIN으로 다시 등록하면 '승인 대기'에 올라와요. 그때 승인해주세요."}`)) return;
    window.ApprovalAPI.patch(p.id, {
      status: "reset",
      pinHash: null,
      resetRequest: null,
      resetDeviceId: r.sameDevice ? r.deviceId || null : null,
      resetAt: new Date().toISOString()
    }).then(() => {
      setResets(prev => prev.filter(a => a.id !== p.id));
      setApproved(prev => prev.filter(a => a.id !== p.id));
      setPending(prev => prev.filter(a => a.id !== p.id));
      alert(`${p.name}님 PIN 재설정을 확인했어요.`);
    }).catch(err => {
      console.error(err);
      alert("처리 실패: " + (err && err.message ? err.message : err));
    });
  };
  const handleResetReject = p => {
    if (!confirm(`${p.name}님의 PIN 재설정 요청을 거절할까요?\n(본인이 요청한 게 아니면 거절해주세요)`)) return;
    window.ApprovalAPI.patch(p.id, {
      resetRequest: null
    }).then(() => {
      setResets(prev => prev.filter(a => a.id !== p.id));
    }).catch(err => {
      console.error(err);
      alert("처리 실패: " + (err && err.message ? err.message : err));
    });
  };
  const handleResetDevice = p => {
    if (!confirm(`${p.name} (${p.branch})님의 승인 기록을 삭제할까요?\n삭제 후 다시 등록하면 재승인을 받아야 해요.`)) return;
    window.ApprovalAPI.reset(p.id).then(() => {
      setApproved(prev => prev.filter(a => a.id !== p.id));
      alert(`${p.name}님의 승인 기록을 삭제했어요.`);
    }).catch(err => {
      console.error(err);
      alert("기록삭제 실패: " + (err && err.message ? err.message : err));
    });
  };
  const handleDeleteAll = () => {
    if (!confirm("테스트용으로 쌓인 승인 기록을 전부 삭제할까요?\n(대기중·승인됨 전부 지워져서, 다들 처음부터 자유롭게 다시 등록해볼 수 있어요)")) return;
    window.ApprovalAPI.deleteAll().then(count => {
      alert(`승인 기록 ${count}건을 삭제했어요.`);
      load(); // 서버에서 다시 불러와서 실제로 지워졌는지 화면에 확인
    }).catch(err => {
      console.error(err);
      alert("삭제 실패: " + (err && err.message ? err.message : err));
    });
  };
  return /*#__PURE__*/React.createElement("div", {
    style: modal.overlay,
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.sheet,
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.dateTitle,
      marginBottom: "10px"
    }
  }, viewBranch, " 승인 관리"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: "6px",
      marginBottom: "14px"
    }
  }, /*#__PURE__*/React.createElement("button", {
    style: tab === "pending" ? adminStyles.tabBtnActive : adminStyles.tabBtn,
    onClick: () => setTab("pending")
  }, "승인 대기 (", pending.length, ")"), /*#__PURE__*/React.createElement("button", {
    style: {
      ...(tab === "reset" ? adminStyles.tabBtnActive : adminStyles.tabBtn),
      ...(resets.length && tab !== "reset" ? {
        color: "#e02020",
        borderColor: "#e02020"
      } : {})
    },
    onClick: () => setTab("reset")
  }, "PIN 재설정 (", resets.length, ")"), /*#__PURE__*/React.createElement("button", {
    style: tab === "approved" ? adminStyles.tabBtnActive : adminStyles.tabBtn,
    onClick: () => setTab("approved")
  }, "승인된 사용자")), TEST_MODE && /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      border: "1px dashed #e02020",
      color: "#e02020",
      marginBottom: "14px",
      padding: "10px"
    },
    onClick: handleDeleteAll
  }, "🔄 (테스트용) 승인 기록 전체 삭제"), loading && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "불러오는 중..."), !loading && tab === "pending" && /*#__PURE__*/React.createElement(React.Fragment, null, pending.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "대기중인 요청이 없어요"), pending.map(p => /*#__PURE__*/React.createElement("div", {
    key: p.id,
    style: modal.card
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: modal.name
  }, p.name, ROSTER_CHANGES.some(c => c.inId === p.id) ? " · 🚚 전입 예정" : ""), /*#__PURE__*/React.createElement("div", {
    style: modal.typeRow
  }, p.branch, " · ", p.id)), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: "8px"
    }
  }, /*#__PURE__*/React.createElement("button", {
    style: adminStyles.approveBtn,
    onClick: () => handleAction(p.id, "approved")
  }, "승인"), /*#__PURE__*/React.createElement("button", {
    style: adminStyles.rejectBtn,
    onClick: () => handleAction(p.id, "rejected")
  }, "거절"))))), !loading && tab === "reset" && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      marginBottom: "10px"
    }
  }, "PIN을 잊은 사람이 앱에서 보낸 요청이에요. 확인하면 새 PIN으로 다시 등록할 수 있어요. (휴가 기록은 그대로)"), resets.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "PIN 재설정 요청이 없어요"), resets.map(p => {
    const r = p.resetRequest || {};
    const at = r.at ? new Date(r.at) : null;
    const atText = at && !isNaN(at) ? `${at.getMonth() + 1}/${at.getDate()} ${pad2(at.getHours())}:${pad2(at.getMinutes())}` : "";
    return /*#__PURE__*/React.createElement("div", {
      key: p.id,
      style: modal.card
    }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
      style: modal.name
    }, p.name, ROSTER_CHANGES.some(c => c.inId === p.id) ? " · 🚚 전입 예정" : ""), /*#__PURE__*/React.createElement("div", {
      style: modal.typeRow
    }, p.branch, " · ", p.id, atText ? " · " + atText : ""), /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: "12px",
        fontWeight: 700,
        color: r.sameDevice ? "#0F6E56" : "#e08a20",
        marginTop: "2px"
      }
    }, r.sameDevice ? "📱 쓰던 폰에서 요청" : "🆕 새 폰에서 요청 (다시 등록 후 승인 필요)")), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        gap: "8px"
      }
    }, /*#__PURE__*/React.createElement("button", {
      style: adminStyles.approveBtn,
      onClick: () => handleResetConfirm(p)
    }, "확인"), /*#__PURE__*/React.createElement("button", {
      style: adminStyles.rejectBtn,
      onClick: () => handleResetReject(p)
    }, "거절")));
  })), !loading && tab === "approved" && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      marginBottom: "10px"
    }
  }, "폰을 바꾼 사람이나, 다시 등록시켜야 하는 사람은 \"기록삭제\"를 눌러주세요"), approved.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "승인된 사용자가 없어요"), approved.map(p => {
    return /*#__PURE__*/React.createElement("div", {
      key: p.id,
      style: {
        ...modal.card,
        flexDirection: "column",
        alignItems: "stretch"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center"
      }
    }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
      style: modal.name
    }, p.name, ROSTER_CHANGES.some(c => c.inId === p.id) ? " · 🚚 전입 예정" : ""), /*#__PURE__*/React.createElement("div", {
      style: modal.typeRow
    }, p.branch, " · ", p.id)), /*#__PURE__*/React.createElement("button", {
      style: adminStyles.resetBtn,
      onClick: () => handleResetDevice(p)
    }, "기록삭제")));
  })), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: onClose
  }, "닫기")));
}

/* ------------------------------------------------------------------ */
/* 교번 변경 예약 패널 (관리자 전용)                                      */
/* 시트는 건드리지 않고, "이 날짜부터 두 사람 자리 맞교환"을 Firestore에 예약해요. */
/* ------------------------------------------------------------------ */
function RosterChangePanel({
  branch,
  isSuperAdmin,
  onClose,
  employees,
  currentUser
}) {
  const today = koreaTodayStr();
  const firstOfNextMonth = (() => {
    const [y, m] = today.split("-").map(Number);
    const ny = m === 12 ? y + 1 : y;
    const nm = m === 12 ? 1 : m + 1;
    return `${ny}-${pad2(nm)}-01`;
  })();
  const [viewBranch, setViewBranch] = useState(branch);
  const [items, setItems] = useState(ROSTER_CHANGES);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [nameA, setNameA] = useState("");
  const [nameB, setNameB] = useState("");
  const [date, setDate] = useState(firstOfNextMonth);
  const [listTab, setListTab] = useState("pending"); // "pending" 적용 전 | "needSheet" 시트 수정 필요 | "done" 완료
  const [mode, setMode] = useState("swap"); // "swap" 두 사람 맞바꾸기 | "move" 🚚 소속 이동(자리 주인 바뀜)
  const [moveRows, setMoveRows] = useState([{
    slotId: "",
    pick: "",
    manual: ""
  }]);
  const supported = !!(window.SystemAPI && window.SystemAPI.getRosterChanges && window.SystemAPI.saveRosterChanges);
  const sourceList = LAST_RAW_EMPLOYEES && LAST_RAW_EMPLOYEES.length ? LAST_RAW_EMPLOYEES : employees || [];

  // 시트에 이미 새 주인 이름이 적혀 있는지 (교번앱 반영 여부 표시용)
  const sheetNameOf = slotId => {
    const e = (LAST_RAW_EMPLOYEES || []).find(x => x.id === slotId);
    return e ? e.name : null;
  };
  // 그 뒤 날짜에 같은 자리를 또 바꾼 예약이 이미 적용됐으면(예: 다음 달 소속 이동) 이 예약은 끝난 걸로 봐요
  const supersededBy_ = c => {
    const td = todayStr();
    return (items || []).some(x => x !== c && x.slotId === c.slotId && (!x.branch || !c.branch || x.branch === c.branch) && (x.date || "") > (c.date || "") && (x.date || "") <= td);
  };
  // 새 주인이 지금 시트에 아예 없으면(다른 소속으로 옮김·퇴직 등) 고칠 게 없으니 끝난 걸로 봐요
  const goneFromSheet_ = c => !!c.newName && (LAST_RAW_EMPLOYEES || []).length > 0 && !(LAST_RAW_EMPLOYEES || []).some(e => e.name === c.newName && (!c.branch || !e.branch || e.branch === c.branch));
  const groupReflected = group => group.every(c => (sheetNameOf(c.slotId) || "") === (c.newName || "") || supersededBy_(c) || goneFromSheet_(c));
  const saveAll = next => window.SystemAPI.saveRosterChanges(next).then(() => {
    setRosterChanges_(next);
    setItems(next);
  });
  useEffect(() => {
    if (!supported) {
      setLoading(false);
      return;
    }
    waitForFirestore().then(() => window.SystemAPI.getRosterChanges()).then(list => {
      // 🆕 지난 예약은 지우지 않고 남겨둬요 - 직원번호가 언제 어디서 어디로 바뀌었는지 기억해야
      // 예전 번호 기록(내 휴가현황)과 폰 로그인 번호를 맞출 수 있어요. 목록에서는 31일 지나면 숨겨요.
      setRosterChanges_(list || []);
      setItems(list || []);
    }).catch(err => alert("불러오기 실패: " + (err && err.message ? err.message : err))).finally(() => setLoading(false));
  }, []);

  // 적용일 전날 기준 명단 - 그 시점에 누가 어느 자리에 있는지
  const eveList = employeesOnDate_(sourceList, shiftDateStr_(date || today, -1)).filter(e => e.branch === viewBranch);
  const names = [...new Set(eveList.map(e => e.name))].sort((a, b) => a.localeCompare(b, "ko"));
  const teamKey = REVERSE_TEAM_MAP[viewBranch];
  const order = GYOBUN_ORDER[teamKey] || [];
  const codeOn = (baseCode, dateStr) => !BASE_DATE || !baseCode || !order.length ? "" : shiftCodeByDays_(order, baseCode, diffDays_(BASE_DATE, dateStr));
  const slotA = eveList.find(e => e.name === nameA);
  const slotB = eveList.find(e => e.name === nameB);
  const busySlot = slotId => ROSTER_CHANGES.some(c => c.branch === viewBranch && c.slotId === slotId && c.date >= today);
  const handleSave = () => {
    if (!nameA || !nameB) return alert("바꿀 두 사람을 선택해주세요.");
    if (nameA === nameB) return alert("서로 다른 두 사람을 선택해주세요.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return alert("적용일을 선택해주세요.");
    if (date <= today) return alert("적용일은 내일 이후로 선택해주세요.");
    if (!slotA || !slotB) return alert("명단에서 자리를 찾지 못했어요. 새로고침 후 다시 시도해주세요.");
    if (!confirm(`${date}부터 ${nameA} ↔ ${nameB} 자리를 맞바꿀까요?\n\n${date} 교번: ${nameA} ${codeOn(slotA.baseCode, date)}→${codeOn(slotB.baseCode, date)}, ${nameB} ${codeOn(slotB.baseCode, date)}→${codeOn(slotA.baseCode, date)}`)) return;
    setSaving(true);
    waitForFirestore().then(() => window.SystemAPI.getRosterChanges()).then(latest => {
      setRosterChanges_(latest || []);
      if (busySlot(slotA.id) || busySlot(slotB.id)) {
        throw new Error("두 사람 중 이미 적용 전인 예약이 있는 자리가 있어요. 기존 예약을 먼저 취소해주세요.");
      }
      const groupId = `rc_${Date.now()}`;
      const meta = {
        groupId,
        branch: viewBranch,
        date,
        createdBy: currentUser && currentUser.name || "",
        createdAt: Date.now()
      };
      const next = [...(latest || []), {
        ...meta,
        id: groupId + "_a",
        slotId: slotA.id,
        oldName: nameA,
        newName: nameB
      }, {
        ...meta,
        id: groupId + "_b",
        slotId: slotB.id,
        oldName: nameB,
        newName: nameA
      }];
      return saveAll(next);
    }).then(() => {
      setNameA("");
      setNameB("");
      alert("예약했어요. 휴가앱에서는 적용일부터 새 자리 교번으로 계산돼요.\n(교번앱은 시트 이름을 바꿔야 반영돼요)");
    }).catch(err => alert(err && err.message ? err.message : String(err))).finally(() => setSaving(false));
  };
  // ── 🚚 소속 이동(자리 주인 바뀜) 예약 ──
  // 자리마다 적용일부터 새 주인을 정해요: 같은 소속 사람(자리 이동) · 다른 소속 사람(전입) · 직접 입력(신규 등) · 공란
  const eveNames = new Set(eveList.map(e => e.name));
  const otherPeople = (OTHER_TEAM_PEOPLE || []).filter(o => o.branch !== viewBranch && !eveNames.has(o.name));
  const resolvedRows = moveRows.map(r => {
    const slot = eveList.find(e => e.id === r.slotId) || null;
    const newName = r.pick === "__blank__" ? "" : r.pick === "__manual__" ? String(r.manual || "").trim() : r.pick.startsWith("same:") || r.pick.startsWith("other:") ? r.pick.slice(r.pick.indexOf(":") + 1) : "";
    const kind = r.pick === "__blank__" ? "blank" : !newName ? "" : eveNames.has(newName) ? "same" : "in";
    return {
      slot,
      newName,
      kind,
      pick: r.pick
    };
  });
  const moveErrors = (() => {
    const errs = [];
    const filled = resolvedRows.filter(r => r.slot || r.pick);
    if (!filled.length) return ["바뀌는 자리를 골라주세요"];
    filled.forEach((r, i) => {
      if (!r.slot) errs.push(`${i + 1}번째 줄: 자리를 골라주세요`);else if (!r.pick || r.pick === "__manual__" && !r.newName) errs.push(`${r.slot.name} 자리: 새 주인을 정해주세요`);else if (r.newName && r.newName === r.slot.name) errs.push(`${r.slot.name} 자리: 지금 주인과 같아요`);
    });
    const slots = filled.filter(r => r.slot).map(r => r.slot.id);
    if (new Set(slots).size !== slots.length) errs.push("같은 자리가 두 번 들어 있어요");
    const names = filled.map(r => r.newName).filter(Boolean);
    names.filter((n, i) => names.indexOf(n) !== i).forEach(n => errs.push(`${n}님이 두 자리에 들어 있어요`));
    // 같은 소속 사람이 자리를 옮기면, 그 사람 원래 자리도 새 주인(또는 공란)을 정해야 해요
    filled.filter(r => r.kind === "same").forEach(r => {
      const own = eveList.find(e => e.name === r.newName);
      if (own && !filled.some(x => x.slot && x.slot.id === own.id)) errs.push(`${r.newName}님 원래 자리(${codeOn(own.baseCode, date)})도 새 주인을 정해주세요 (공란 가능)`);
    });
    filled.forEach(r => {
      if (r.slot && busySlot(r.slot.id)) errs.push(`${r.slot.name} 자리에는 이미 적용 전 예약이 있어요`);
      if (r.newName && ROSTER_CHANGES.some(c => c.branch === viewBranch && c.date >= today && c.newName === r.newName && !c.migratedAt)) errs.push(`${r.newName}님은 이미 다른 적용 전 예약에 들어 있어요 · 기존 예약을 먼저 취소해주세요`);
    });
    return [...new Set(errs)];
  })();
  const moveLeavers = resolvedRows.filter(r => r.slot && r.pick && !resolvedRows.some(x => x.newName === r.slot.name)).map(r => r.slot.name);
  const moveSummary = resolvedRows.filter(r => r.slot && r.pick && (r.kind === "blank" || r.newName)).map(r => {
    const at = `${r.slot.name} 자리(${codeOn(r.slot.baseCode, date)})`;
    if (r.kind === "blank") return `⬜ ${at} → 공란`;
    if (r.kind === "same") {
      const own = eveList.find(e => e.name === r.newName);
      return `🔄 ${r.newName}: ${own ? codeOn(own.baseCode, date) : "?"} → ${codeOn(r.slot.baseCode, date)} 자리`;
    }
    return `📥 ${r.newName} → ${at} · 미리 가입해서 ${mdLabel_(date)} 이후 휴가 신청 가능`;
  });
  const setMoveRow = (i, patch) => setMoveRows(prev => prev.map((r, j) => j === i ? {
    ...r,
    ...patch
  } : r));
  const handleSaveMove = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return alert("적용일을 선택해주세요.");
    if (date <= today) return alert("적용일은 내일 이후로 선택해주세요.");
    if (moveErrors.length) return alert(moveErrors.join("\n"));
    const rows = resolvedRows.filter(r => r.slot && r.pick);
    setSaving(true);
    // 나가는 사람의 적용일 이후 휴가 신청이 남아 있는지 확인해요 (관리자가 예약할 때만 한 번 읽어요)
    const leaverCheck = moveLeavers.length && window.VacationDayAPI && window.VacationDayAPI.getByRange ? window.VacationDayAPI.getByRange(date, "9999-12-31", viewBranch).then(list => (list || []).filter(v => moveLeavers.includes(v.name) && v.status !== "취소됨")).catch(() => []) : Promise.resolve([]);
    waitForFirestore().then(() => leaverCheck).then(left => {
      const leftMsg = left.length ? `\n\n⚠️ ${mdLabel_(date)} 이후에 남아 있는 휴가 신청 - 적용일이 되면 자동으로 지워져요 (휴충당 신청도 같이):\n` + left.slice(0, 10).map(v => `· ${v.name} ${v.date} ${v.vacationType}`).join("\n") + (left.length > 10 ? `\n… 외 ${left.length - 10}건` : "") + "\n옮겨 갈 소속 앱에서 다시 신청하도록 안내해주세요." : "";
      const msg = `${date}부터 아래처럼 바꿀까요?\n\n${moveSummary.join("\n")}${moveLeavers.length ? `\n\n📤 나가는 사람 (새 자리 없음): ${moveLeavers.join(", ")}\n  → ${mdLabel_(date)}부터 이 앱에서 신청할 수 없고, 그날 이후 휴가·휴충당 신청은 자동으로 지워져요` : ""}${leftMsg}`;
      if (!confirm(msg)) return null;
      // 📥 들어오는 사람이 예전 예약으로 이미 미리 가입해 있으면 그 번호를 그대로 써요 (예약을 다시 해도 가입·휴가가 이어지게)
      const needIn = rows.some(r => r.kind === "in");
      const prevInIds = needIn ? Promise.all([window.ApprovalAPI.listApproved(), window.ApprovalAPI.listPending()]).then(([a, b]) => {
        const map = {};
        [...(a || []), ...(b || [])].forEach(d => {
          if (d && d.id && String(d.id).indexOf("in-") === 0 && d.branch === viewBranch && d.name && !map[d.name]) map[d.name] = d.id;
        });
        return map;
      }).catch(() => ({})) : Promise.resolve({});
      return Promise.all([window.SystemAPI.getRosterChanges(), prevInIds]).then(([latest, inIdByName]) => {
        setRosterChanges_(latest || []);
        if (rows.some(r => busySlot(r.slot.id))) throw new Error("이미 적용 전인 예약이 있는 자리가 있어요. 기존 예약을 먼저 취소해주세요.");
        const groupId = `rc_${Date.now()}`;
        const meta = {
          groupId,
          branch: viewBranch,
          date,
          kind: "move",
          createdBy: currentUser && currentUser.name || "",
          createdAt: Date.now()
        };
        const entries = rows.map((r, i) => ({
          ...meta,
          id: `${groupId}_${i}`,
          slotId: r.slot.id,
          oldName: r.slot.name,
          newName: r.newName,
          baseCode: r.slot.baseCode || "",
          ...(r.kind === "in" ? {
            inId: inIdByName[r.newName] || `in-${r.slot.id}-${date}`
          } : {})
        }));
        return saveAll([...(latest || []), ...entries]).then(() => {
          setMoveRows([{
            slotId: "",
            pick: "",
            manual: ""
          }]);
          alert(`예약했어요.\n${mdLabel_(date)}부터 새 주인으로 계산돼요. 시트는 미리 바꿔도, 나중에 바꿔도 돼요.${rows.some(r => r.kind === "in") ? "\n\n📥 새로 오는 사람은 지금 이 앱에 미리 가입할 수 있어요 (승인 관리에서 승인해주세요)." : ""}`);
        });
      });
    }).catch(err => alert(err && err.message ? err.message : String(err))).finally(() => setSaving(false));
  };
  const renderModeTabs_ = () => /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: "6px",
      margin: "0 0 10px"
    }
  }, [["swap", "🔀 두 사람 맞바꾸기"], ["move", "🚚 소속 이동·자리 주인 바뀜"]].map(([k, label]) => /*#__PURE__*/React.createElement("button", {
    key: k,
    style: {
      ...(mode === k ? adminStyles.tabBtnActive : adminStyles.tabBtn),
      flex: 1
    },
    onClick: () => setMode(k)
  }, label)));
  const renderMoveForm_ = () => /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "12px",
      color: "#666",
      margin: "0 0 8px",
      lineHeight: 1.5
    }
  }, "자리마다 적용일부터의 새 주인을 정해요. 다른 소속에서 오는 사람은 미리 가입해서 적용일 이후 휴가를 신청할 수 있어요."), moveRows.map((r, i) => {
    const rr = resolvedRows[i];
    const usedSlots = new Set(moveRows.filter((_, j) => j !== i).map(x => x.slotId));
    return /*#__PURE__*/React.createElement("div", {
      key: i,
      style: {
        border: "1px solid #e3e7ee",
        borderRadius: "10px",
        padding: "8px",
        marginBottom: "8px",
        background: "#fff"
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        fontSize: "12px",
        color: "#888",
        marginBottom: "4px"
      }
    }, /*#__PURE__*/React.createElement("span", null, "바뀌는 자리 ", i + 1), moveRows.length > 1 && /*#__PURE__*/React.createElement("span", {
      style: {
        color: "#c62828",
        cursor: "pointer"
      },
      onClick: () => setMoveRows(prev => prev.filter((_, j) => j !== i))
    }, "빼기")), /*#__PURE__*/React.createElement("select", {
      style: selectStyle,
      value: r.slotId,
      onChange: e => setMoveRow(i, {
        slotId: e.target.value
      })
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "자리 선택 (지금 주인)"), [...eveList].sort((a, b) => a.name.localeCompare(b.name, "ko")).filter(e => !usedSlots.has(e.id)).map(e => /*#__PURE__*/React.createElement("option", {
      key: e.id,
      value: e.id
    }, e.name, " 자리 (", codeOn(e.baseCode, date), ")"))), /*#__PURE__*/React.createElement("div", {
      style: {
        textAlign: "center",
        color: "#888",
        fontSize: "12px"
      }
    }, "↓ ", mdLabel_(date), "부터 새 주인"), /*#__PURE__*/React.createElement("select", {
      style: selectStyle,
      value: r.pick,
      onChange: e => setMoveRow(i, {
        pick: e.target.value
      })
    }, /*#__PURE__*/React.createElement("option", {
      value: ""
    }, "새 주인 선택"), /*#__PURE__*/React.createElement("option", {
      value: "__manual__"
    }, "✏️ 이름 직접 입력 (신규·견습 등)"), otherPeople.length > 0 && /*#__PURE__*/React.createElement("optgroup", {
      label: "📥 다른 소속에서 옴"
    }, otherPeople.map(o => /*#__PURE__*/React.createElement("option", {
      key: "o" + o.name,
      value: "other:" + o.name
    }, o.name, " (", o.branch, ")"))), /*#__PURE__*/React.createElement("optgroup", {
      label: "🔄 같은 소속에서 자리 이동"
    }, names.filter(n => !rr.slot || n !== rr.slot.name).map(n => /*#__PURE__*/React.createElement("option", {
      key: "s" + n,
      value: "same:" + n
    }, n))), /*#__PURE__*/React.createElement("optgroup", {
      label: "기타"
    }, /*#__PURE__*/React.createElement("option", {
      value: "__blank__"
    }, "⬜ 공란 (빈 자리)"))), r.pick === "__manual__" && /*#__PURE__*/React.createElement("input", {
      style: {
        ...modal.input,
        marginTop: "6px"
      },
      value: r.manual,
      maxLength: 20,
      placeholder: "시트에 적을 이름과 똑같이 입력",
      onChange: e => setMoveRow(i, {
        manual: e.target.value
      })
    }));
  }), /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      background: "#fff",
      color: "#185FA5",
      border: "1px dashed #85B7EB",
      marginBottom: "8px"
    },
    onClick: () => setMoveRows(prev => [...prev, {
      slotId: "",
      pick: "",
      manual: ""
    }])
  }, "+ 바뀌는 자리 추가"), (moveSummary.length > 0 || moveLeavers.length > 0) && /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      color: "#1b3a5c",
      background: "#eef4fb",
      borderRadius: "10px",
      padding: "8px 10px",
      lineHeight: 1.7,
      marginBottom: "8px"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 800
    }
  }, date, "부터"), moveSummary.map((l, i) => /*#__PURE__*/React.createElement("div", {
    key: i
  }, l)), moveLeavers.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      color: "#b45309"
    }
  }, "📤 나감 (새 자리 없음): ", moveLeavers.join(", "), " · ", mdLabel_(date), "부터 이 앱에서 신청 불가 · 그날 이후 휴가·휴충당 신청은 자동 삭제")), moveErrors.length > 0 && resolvedRows.some(r => r.slot || r.pick) && /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "12px",
      color: "#c62828",
      lineHeight: 1.6,
      marginBottom: "8px"
    }
  }, moveErrors.map((e, i) => /*#__PURE__*/React.createElement("div", {
    key: i
  }, "· ", e))), /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      marginTop: "2px",
      opacity: saving ? 0.6 : 1
    },
    disabled: saving,
    onClick: handleSaveMove
  }, saving ? "저장 중..." : "예약 저장"));
  const handleCancel = groupId => {
    if (!confirm("이 예약을 취소할까요?")) return;
    setSaving(true);
    waitForFirestore().then(() => window.SystemAPI.getRosterChanges()).then(latest => saveAll((latest || []).filter(c => c.groupId !== groupId))).catch(err => alert("취소 실패: " + (err && err.message ? err.message : err))).finally(() => setSaving(false));
  };
  const groups = {};
  items.filter(c => c.branch === viewBranch && !c.idOnly).forEach(c => {
    (groups[c.groupId] = groups[c.groupId] || []).push(c);
  });
  const hideBefore = shiftDateStr_(today, -31);
  const groupList = Object.values(groups).filter(g => !(g[0].date < hideBefore && groupReflected(g) && g.every(c => c.migratedAt))).sort((a, b) => a[0].date < b[0].date ? 1 : -1);
  // 적용 전·시트 미반영은 기본으로 보이고, 시트 반영까지 끝난 건 "지난 내역"으로 접어둬요
  const stageOf = group => group[0].date > today ? "pending" : groupReflected(group) ? "done" : "needSheet";
  const tabGroups = {
    pending: groupList.filter(g => stageOf(g) === "pending"),
    needSheet: groupList.filter(g => stageOf(g) === "needSheet"),
    done: groupList.filter(g => stageOf(g) === "done")
  };
  const tabInfo = {
    pending: {
      label: "적용 전",
      empty: "적용을 기다리는 예약이 없어요",
      help: "적용일이 아직 안 된 예약이에요. 휴가앱은 적용일부터 새 자리로 계산해요."
    },
    needSheet: {
      label: "시트 수정 필요",
      empty: "시트를 고칠 예약이 없어요",
      help: "휴가앱은 이미 새 자리로 동작 중이에요. 교번앱도 맞추려면 직원목록 시트에서 두 사람 이름을 바꿔주세요. 바꾸면 자동으로 '완료'로 넘어가요."
    },
    done: {
      label: "완료",
      empty: "완료된 예약이 없어요",
      help: "시트까지 반영된 예약이에요. 적용일 31일 뒤 자동으로 정리돼요."
    }
  };
  // 적용일 지난 예약의 직원번호 정리를 지금 바로 실행 (보통은 관리자가 앱을 켤 때 자동으로 돼요)
  const handleMigrateNow = () => {
    setSaving(true);
    waitForFirestore().then(() => migrateDueRosterChanges_(viewBranch, employees)).then(done => {
      setItems(ROSTER_CHANGES);
      const names = [...new Set((done || []).map(m => m.name))].join(", ");
      alert(done && done.length ? `직원번호를 정리했어요.\n(${names})` : "정리할 예약이 없어요.");
    }).catch(err => {
      console.error(err);
      alert("정리 실패: " + (err && err.message ? err.message : err));
    }).finally(() => setSaving(false));
  };
  const renderMoveGroup_ = group => {
    const a = group[0];
    const migrated = group.every(c => c.migratedAt);
    return /*#__PURE__*/React.createElement("div", {
      key: a.groupId,
      style: modal.card
    }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
      style: modal.name
    }, "🚚 소속 이동·자리 주인 바뀜 (", group.length, "자리)"), /*#__PURE__*/React.createElement("div", {
      style: modal.typeRow
    }, a.date, "부터"), group.map(c => /*#__PURE__*/React.createElement("div", {
      key: c.id,
      style: {
        ...modal.typeRow,
        color: listTab === "needSheet" && (sheetNameOf(c.slotId) || "") !== (c.newName || "") ? "#e08a20" : modal.typeRow.color
      }
    }, c.baseCode ? `${codeOn(c.baseCode, a.date)} ` : "", c.oldName || "공란", " → ", c.newName || "공란", c.inId ? " 📥" : "")), a.date <= today && /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.typeRow,
        fontWeight: 700,
        color: migrated ? "#0F6E56" : "#c2410c"
      }
    }, migrated ? "✅ 직원번호 정리 완료" : "⏳ 직원번호 정리 전")), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        flexDirection: "column",
        gap: "6px"
      }
    }, a.date <= today && !migrated && /*#__PURE__*/React.createElement("button", {
      style: {
        ...adminStyles.rejectBtn,
        background: "#185FA5"
      },
      disabled: saving,
      onClick: handleMigrateNow
    }, "지금 정리"), /*#__PURE__*/React.createElement("button", {
      style: adminStyles.rejectBtn,
      disabled: saving,
      onClick: () => handleCancel(a.groupId)
    }, "취소")));
  };
  const renderGroup = group => {
    if (isMoveChange_(group[0])) return renderMoveGroup_(group);
    const a = group.find(c => c.id.endsWith("_a")) || group[0];
    const sa = group.find(c => c.id.endsWith("_a"));
    const sb = group.find(c => c.id.endsWith("_b"));
    return /*#__PURE__*/React.createElement("div", {
      key: a.groupId,
      style: modal.card
    }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
      style: modal.name
    }, a.oldName, " ↔ ", a.newName), /*#__PURE__*/React.createElement("div", {
      style: modal.typeRow
    }, a.date, "부터"), listTab === "needSheet" && sa && sb && /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.typeRow,
        color: "#e08a20"
      }
    }, "시트: ", sa.slotId, " → ", sa.newName, ", ", sb.slotId, " → ", sb.newName), a.date <= today && /*#__PURE__*/React.createElement("div", {
      style: {
        ...modal.typeRow,
        fontWeight: 700,
        color: group.every(c => c.migratedAt) ? "#0F6E56" : "#c2410c"
      }
    }, group.every(c => c.migratedAt) ? "✅ 직원번호 정리 완료" : "⏳ 직원번호 정리 전")), /*#__PURE__*/React.createElement("div", {
      style: {
        display: "flex",
        flexDirection: "column",
        gap: "6px"
      }
    }, a.date <= today && !group.every(c => c.migratedAt) && /*#__PURE__*/React.createElement("button", {
      style: {
        ...adminStyles.rejectBtn,
        background: "#185FA5"
      },
      disabled: saving,
      onClick: handleMigrateNow
    }, "지금 정리"), /*#__PURE__*/React.createElement("button", {
      style: adminStyles.rejectBtn,
      disabled: saving,
      onClick: () => handleCancel(a.groupId)
    }, "취소")));
  };
  const selectStyle = {
    ...styles.select,
    maxWidth: "none",
    padding: "11px",
    fontSize: "15px"
  };
  return /*#__PURE__*/React.createElement("div", {
    style: modal.overlay,
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.sheet,
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.dateTitle,
      marginBottom: "10px"
    }
  }, "🔀 ", viewBranch, " 교번 변경 예약"), /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      marginBottom: "12px",
      lineHeight: 1.5
    }
  }, "적용일 전에는 원래 자리, 적용일부터는 새 자리 교번으로 휴가 신청·정원이 계산돼요. 시트는 그대로라 교번앱은 시트 이름을 바꿔야 반영돼요."), !supported && /*#__PURE__*/React.createElement("div", {
    style: {
      color: "#e02020",
      fontSize: "13px",
      padding: "10px 0"
    }
  }, "이 버전의 index.html은 교번 변경 예약을 지원하지 않아요. index.html을 최신으로 올려주세요."), supported && /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#f8f9fb",
      borderRadius: "12px",
      padding: "12px",
      marginBottom: "14px"
    }
  }, /*#__PURE__*/React.createElement("label", {
    style: styles.fieldLabel
  }, "적용일"), /*#__PURE__*/React.createElement("input", {
    type: "date",
    style: {
      ...modal.input,
      marginBottom: "10px"
    },
    value: date,
    min: shiftDateStr_(today, 1),
    onChange: e => setDate(e.target.value)
  }), renderModeTabs_(), mode === "swap" && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("label", {
    style: styles.fieldLabel
  }, "바꿀 두 사람"), /*#__PURE__*/React.createElement("select", {
    style: selectStyle,
    value: nameA,
    onChange: e => setNameA(e.target.value)
  }, /*#__PURE__*/React.createElement("option", {
    value: ""
  }, "첫 번째 사람 선택"), names.map(n => /*#__PURE__*/React.createElement("option", {
    key: n,
    value: n
  }, n))), /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#888",
      fontSize: "13px"
    }
  }, "↕ 자리 맞교환"), /*#__PURE__*/React.createElement("select", {
    style: selectStyle,
    value: nameB,
    onChange: e => setNameB(e.target.value)
  }, /*#__PURE__*/React.createElement("option", {
    value: ""
  }, "두 번째 사람 선택"), names.filter(n => n !== nameA).map(n => /*#__PURE__*/React.createElement("option", {
    key: n,
    value: n
  }, n))), slotA && slotB && nameA !== nameB && /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "13px",
      color: "#1b3a5c",
      margin: "8px 0",
      lineHeight: 1.6
    }
  }, date, " 교번 미리보기", /*#__PURE__*/React.createElement("br", null), "· ", nameA, ": ", codeOn(slotA.baseCode, date), " → ", /*#__PURE__*/React.createElement("strong", null, codeOn(slotB.baseCode, date)), /*#__PURE__*/React.createElement("br", null), "· ", nameB, ": ", codeOn(slotB.baseCode, date), " → ", /*#__PURE__*/React.createElement("strong", null, codeOn(slotA.baseCode, date))), /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      marginTop: "6px",
      opacity: saving ? 0.6 : 1
    },
    disabled: saving,
    onClick: handleSave
  }, saving ? "저장 중..." : "예약 저장")), mode === "move" && renderMoveForm_()), loading && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "불러오는 중..."), !loading && supported && groupList.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "12px 0"
    }
  }, "예약된 교번 변경이 없어요"), !loading && groupList.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: "6px",
      margin: "4px 0 10px"
    }
  }, ["pending", "needSheet", "done"].map(t => /*#__PURE__*/React.createElement("button", {
    key: t,
    style: {
      ...(listTab === t ? adminStyles.tabBtnActive : adminStyles.tabBtn),
      ...(t === "needSheet" && tabGroups.needSheet.length > 0 && listTab !== t ? {
        color: "#e08a20",
        borderColor: "#e08a20"
      } : {})
    },
    onClick: () => setListTab(t)
  }, tabInfo[t].label, " (", tabGroups[t].length, ")"))), !loading && groupList.length > 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      margin: "0 0 8px",
      lineHeight: 1.5
    }
  }, tabInfo[listTab].help), !loading && groupList.length > 0 && tabGroups[listTab].length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "12px 0"
    }
  }, tabInfo[listTab].empty), !loading && tabGroups[listTab].map(renderGroup), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: onClose
  }, "닫기")));
}

/* ------------------------------------------------------------------ */
/* 운용(중간관리자) 인원 관리 패널 (관리자 전용)                          */
/* ------------------------------------------------------------------ */
function ManagerAdminPanel({
  branch,
  isSuperAdmin,
  onClose
}) {
  const [viewBranch, setViewBranch] = useState(branch); // 전체관리자만 전환 가능, 그 외엔 항상 본인 소속
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState("");
  const [saving, setSaving] = useState(false);
  const load = () => {
    setLoading(true);
    waitForFirestore().then(() => loadCachedList(MANAGER_CACHE_KEY, MANAGER_CACHE_TTL_MS, () => window.ManagerAPI.list(), true // 관리 화면이라 항상 최신 데이터로 새로 불러오고, 그 결과로 캐시도 갱신해요
    )).then(data => setList(data.filter(m => m.branch === viewBranch))).catch(err => alert("불러오기 실패: " + (err && err.message ? err.message : err))).finally(() => setLoading(false));
  };
  useEffect(() => {
    load();
  }, [viewBranch]);
  const handleAdd = () => {
    const name = newName.trim();
    if (!name) {
      alert("이름을 입력해주세요");
      return;
    }
    if (list.some(m => m.name === name && m.branch === viewBranch)) {
      alert("이미 등록된 이름이에요");
      return;
    }
    setSaving(true);
    window.ManagerAPI.add({
      name,
      branch: viewBranch
    }).then(() => {
      setNewName("");
      load();
    }).catch(err => alert("추가 실패: " + (err && err.message ? err.message : err))).finally(() => setSaving(false));
  };
  const handleRemove = m => {
    if (!confirm(`${m.name} (${m.branch})님을 운용 명단에서 삭제할까요?`)) return;
    window.ManagerAPI.remove(m.id).then(() => {
      setList(prev => prev.filter(x => x.id !== m.id));
      invalidateCachedList(MANAGER_CACHE_KEY);
    }).catch(err => alert("삭제 실패: " + (err && err.message ? err.message : err)));
  };
  return /*#__PURE__*/React.createElement("div", {
    style: modal.overlay,
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.sheet,
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.dateTitle
  }, viewBranch, " 운용 인원 관리"), /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      marginBottom: "12px"
    }
  }, "인사이동으로 인원이 바뀌면 여기서 바로 추가/삭제하면 돼요 (", viewBranch, " 소속만 관리해요)"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: "6px",
      marginBottom: "16px"
    }
  }, /*#__PURE__*/React.createElement("input", {
    style: {
      ...styles.select,
      flex: 1,
      marginBottom: 0
    },
    placeholder: "이름 입력",
    value: newName,
    onChange: e => setNewName(e.target.value)
  }), /*#__PURE__*/React.createElement("button", {
    style: adminStyles.approveBtn,
    disabled: saving,
    onClick: handleAdd
  }, "추가")), loading && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "불러오는 중..."), !loading && list.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "등록된 운용 인원이 없어요"), !loading && list.map(m => /*#__PURE__*/React.createElement("div", {
    key: m.id,
    style: modal.card
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: modal.name
  }, m.name), /*#__PURE__*/React.createElement("div", {
    style: modal.typeRow
  }, m.branch)), /*#__PURE__*/React.createElement("button", {
    style: adminStyles.rejectBtn,
    onClick: () => handleRemove(m)
  }, "삭제"))), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: onClose
  }, "닫기")));
}

/* ------------------------------------------------------------------ */
/* 가져오기 테스트 패널 (관리자 전용, TEST_MODE에서만 노출)                */
/* 교번앱이 쓰는 검증된 VACATION_API_URL로 경산 휴가 데이터를 가져와        */
/* 확인·집계 후 실제로 저장까지 할 수 있어요                              */
/* ------------------------------------------------------------------ */

// 스프레드시트 "신청일" 값을 {year, month, day}로 변환. 두 가지 형식이 섞여 있어요:
// 1) "10.1", "12.22" 같은 직접입력(월.일, 또는 월/일) - 휴가일(vacationDateStr) 기준으로 연도를 추정해요
//    (신청월이 휴가월보다 크면 전년도로 - 예: 신청 "12.1", 휴가 "2026-01-01" → 2025년 12월 1일)
// 2) "2025-12-04T15:00:00.000Z" 같은 ISO 시각(시트 날짜셀이 자동변환된 것) - UTC라 KST로 9시간 보정해요
function parseReqDateToYMD(reqDateRaw, vacationDateStr) {
  if (!reqDateRaw) return null;
  const raw = String(reqDateRaw).trim();
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})T/);
  if (isoMatch) {
    const utcDate = new Date(raw);
    if (isNaN(utcDate.getTime())) return null;
    const kst = new Date(utcDate.getTime() + 9 * 60 * 60000);
    return {
      year: kst.getUTCFullYear(),
      month: kst.getUTCMonth() + 1,
      day: kst.getUTCDate()
    };
  }
  const dotMatch = raw.match(/^(\d{1,2})[./](\d{1,2})$/);
  if (dotMatch) {
    const month = parseInt(dotMatch[1], 10);
    const day = parseInt(dotMatch[2], 10);
    if (!month || !day) return null;
    const vacYear = parseInt(vacationDateStr.slice(0, 4), 10);
    const vacMonth = parseInt(vacationDateStr.slice(5, 7), 10);
    const year = month > vacMonth ? vacYear - 1 : vacYear;
    return {
      year,
      month,
      day
    };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 데이터 초기화 패널 - TEST_MODE 종료 후에도 계속 남아있어요.               */
/* 지금은 경산 휴가 데이터 수동 백업 버튼이 들어 있어요.                     */
/* ------------------------------------------------------------------ */
function DataResetPanel({
  onClose,
  branch
}) {
  const [working, setWorking] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [backupResult, setBackupResult] = useState(null);

  // 수동 백업 - 자동 백업(1주 1회, 조건 맞을 때만)과 완전히 같은 로직을 그 자리에서 바로 실행해요.
  // ⚠️ 휴가앱(경산 실제 프로젝트)에서만 보이는 버튼이에요 - 실제 스프레드시트에 그대로 쓰여서,
  // 문양테스트버전에서 눌러버리면 테스트 데이터가 진짜 백업 기록에 섞여 들어가요.
  const handleBackupNow = () => {
    if (!confirm("지금 바로 경산 휴가 데이터를 스프레드시트로 백업할까요?")) return;
    setBackingUp(true);
    setBackupResult(null);
    promiseWithTimeout(Promise.resolve().then(() => VacFacade.getAll("경산")).then(records => {
      const payload = (records || []).map(r => ({
        date: r.date || "",
        name: r.name || "",
        branch: r.branch || "",
        employeeId: r.employeeId || "",
        vacationType: r.vacationType || "",
        dia: r.dia == null ? "" : String(r.dia),
        status: r.status || "",
        confirmedBy: r.confirmedBy || "",
        priority: r.priority == null ? "" : r.priority,
        reqDate: r.createdAt ? formatEntryDateOnly(r.createdAt) : "",
        note: r.note || "",
        recordedBy: r.recordedBy || ""
      })).sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        const pa = a.priority === "" ? Infinity : a.priority;
        const pb = b.priority === "" ? Infinity : b.priority;
        if (pa !== pb) return pa - pb;
        return a.name.localeCompare(b.name, "ko");
      });
      return fetchWithTimeout(VACATION_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain;charset=utf-8"
        },
        body: JSON.stringify({
          action: "backup",
          records: payload
        })
      }).then(res => res.json()).then(json => {
        if (!json || !json.ok) throw new Error(json && json.error || "백업 실패");
        return window.SystemAPI.markBackupDone().then(() => payload.length);
      });
    }), 90000, "백업").then(count => {
      setBackupResult({
        count
      });
      alert(`백업 완료! 총 ${count}건을 스프레드시트로 보냈어요.`);
    }).catch(err => {
      console.error(err);
      alert("백업 실패: " + (err && err.message ? err.message : err));
    }).finally(() => setBackingUp(false));
  };
  return /*#__PURE__*/React.createElement("div", {
    style: modal.overlay,
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.sheet,
      maxWidth: "340px"
    },
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.dateTitle
  }, "🗑️ 데이터 초기화"), /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      marginBottom: "16px"
    }
  }, "아직 테스트 중인 것만 모아뒀어요. 필요 없어지면 요청 주시면 없애드려요."), branch === "경산" && !TEST_MODE && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      border: "1px dashed #1caa5c",
      color: "#1caa5c",
      padding: "10px",
      marginBottom: "4px"
    },
    disabled: backingUp,
    onClick: handleBackupNow
  }, backingUp ? "백업 중..." : "📤 지금 바로 스프레드시트로 백업"), backupResult && /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      marginBottom: "14px",
      color: "#1caa5c"
    }
  }, "최근 결과: ", backupResult.count, "건 백업 완료")), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: onClose
  }, "닫기")));
}
function ImportTestPanel({
  onClose,
  employees,
  managers
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [rows, setRows] = useState([]); // 검증된 VACATION_API_URL에서 받아온 원본 기록들
  const [tab, setTab] = useState("raw"); // "raw" | "tally" | "convert"
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState(null); // { success, fail }
  const [importedIds, setImportedIds] = useState([]); // 방금 실제로 저장한 기록 id들 (되돌리기용)

  useEffect(() => {
    setLoading(true);
    setError("");

    // 실제 배포된 API 응답 형식(재배포 후 확인됨): { entries: { "YYYY-MM-DD": [...] }, holidays: {...} }
    // 각 항목엔 row/name/type/dia/confirmer/cancelled/note/reqDate/seq가 들어있어요.
    // 이 스크립트의 doGet은 JSONP 콜백을 감싸주지 않고 순수 JSON만 반환해서, jsonpRequest 대신
    // 일반 fetch로 받아요. 실패하면 실제로 뭐가 왔는지 에러 메시지에 같이 남겨서 바로 원인을 알 수 있게 해요.
    // 캐시버스팅용 쿼리(_=시각) + no-store로, 서비스워커/브라우저/구글 쪽 캐시에 걸려서 옛날 응답이
    // 재사용되는 걸 확실히 막아요 (같은 URL을 반복 호출하면 캐시된 옛 응답이 나올 수 있어서).
    fetch(`${VACATION_API_URL}?_=${Date.now()}`, {
      cache: "no-store"
    }).then(res => {
      if (!res.ok) throw new Error(`서버 응답 오류 (${res.status})`);
      return res.text();
    }).then(text => {
      console.log("VACATION_API_URL 원본 응답:", text.slice(0, 500));
      let json;
      try {
        json = JSON.parse(text);
      } catch (parseErr) {
        throw new Error("JSON 파싱 실패 (응답이 JSON이 아니에요) - 응답 앞부분: " + text.slice(0, 150));
      }
      if (!json || !json.entries) {
        const keyInfo = json ? `실제로 받은 키: [${Object.keys(json).join(", ")}]` : "응답이 비어있어요";
        throw new Error(json && json.error || `응답 형식이 예상과 달라요 - ${keyInfo}`);
      }
      const flat = [];
      Object.keys(json.entries).forEach(dateStr => {
        (json.entries[dateStr] || []).forEach(item => {
          if (!item || !item.name) return;
          flat.push({
            date: dateStr,
            name: String(item.name).trim(),
            type: item.type ? String(item.type).trim() : "",
            // 스프레드시트 셀이 "숫자" 형식이면 dia가 숫자로 넘어와서, 문자열 메서드를 쓰는
            // 다른 코드에서 예상 못한 오류가 날 수 있어요. 여기서 무조건 문자열로 통일해요.
            dia: item.dia == null ? "" : String(item.dia).trim(),
            cancelled: !!item.cancelled,
            confirmer: item.confirmer || null,
            reqDate: item.reqDate || null,
            // "M.d" 또는 ISO 시각 - parseReqDateToYMD로 해석
            seq: item.seq == null || item.seq === "" ? null : item.seq
          });
        });
      });
      const filtered = flat.filter(v => v.date >= IMPORT_FROM_DATE) // 이 날짜 이전 데이터는 제외
      .sort((a, b) => a.date.localeCompare(b.date));
      setRows(filtered);
    }).catch(err => {
      console.error(err);
      setError("불러오기 실패: " + (err && err.message ? err.message : err));
    }).finally(() => setLoading(false));
  }, []);
  const total = rows.length;
  const cancelledCount = rows.filter(r => r.cancelled).length;
  const activeCount = total - cancelledCount;

  // 이름 -> employeeId 매칭 (직원목록 우선, 없으면 운용 명단에서 확인). 인사이동으로 명단에 없으면 null.
  const matchEmployeeId = name => {
    const emp = (employees || []).find(e => e.name === name && e.branch === "경산");
    if (emp) return emp.id;
    const mgr = (managers || []).find(m => m.name === name && m.branch === "경산");
    if (mgr) return mgr.id;
    return null;
  };

  // 지금 "기관사 직원목록"에 실제로 있는 사람인지만 확인 (운용으로 넘어간 사람은 제외) - 미래 날짜 필터링용
  const isCurrentLineEmployee = name => (employees || []).some(e => e.name === name && e.branch === "경산");

  // 종류별 집계 미리보기 - 현재 명단에 있는 사람만 집계 (인사이동으로 빠진 사람은 기록은 가져오되 집계에서 제외)
  const NIGHT_COMPANION_TYPES = ["연차비", "분지비", "장재비"];
  const tallyByPerson = {};
  rows.forEach(r => {
    if (r.cancelled) return;
    if (!isCapacityType(r.type)) return;
    if (NIGHT_COMPANION_TYPES.includes(r.type)) return;
    if (!isCurrentLineEmployee(r.name)) return; // 지금 기관사가 아니면 집계 제외
    if (!tallyByPerson[r.name]) tallyByPerson[r.name] = {};
    tallyByPerson[r.name][r.type] = (tallyByPerson[r.name][r.type] || 0) + 1;
  });
  const tallyList = Object.keys(tallyByPerson).sort((a, b) => a.localeCompare(b, "ko")).map(name => ({
    name,
    summary: Object.entries(tallyByPerson[name]).map(([t, c]) => `${t} ${c}`).join(" · ")
  }));

  // 전체 기간(과거+미래) - 실제 앱에서 쓰는 Firestore 레코드 형태로 변환
  // 과거 ~ 오늘+2일까지는 이미 확정된 거나 마찬가지라 "확인됨"으로 자동 처리하고,
  // 그보다 먼 미래 날짜만 운용이 앱에서 직접 확인하도록 "대기중"으로 남겨둬요.
  // 인사이동으로 명단에 없는 사람: 과거 기록은 그대로 가져오되(이미 지난 사실이니까),
  // 오늘 이후(미래) 기록은 혼란 방지를 위해 아예 제외해요.
  const today = todayStr();
  const cutoffDate = (() => {
    const d = new Date(today + "T00:00:00");
    d.setDate(d.getDate() + 2);
    const y = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${y}-${mo}-${dd}`;
  })();
  const excludedFutureCount = rows.filter(r => r.date >= today && !isCurrentLineEmployee(r.name)).length;
  const converted = rows.filter(r => isCurrentLineEmployee(r.name) || r.date < today) // 미래+지금 기관사 아닌 사람은 제외
  .map(r => {
    const matchedId = matchEmployeeId(r.name);
    const autoConfirmed = r.date <= cutoffDate;
    let createdAt = null;
    let createdAtDateOnly = false;
    const parsed = parseReqDateToYMD(r.reqDate, r.date);
    if (parsed && window.VacationAPI && typeof window.VacationAPI.timestampFromDate === "function") {
      try {
        const ts = window.VacationAPI.timestampFromDate(parsed.year, parsed.month, parsed.day);
        // timestampFromDate가 실수로 async(Promise 반환)로 정의돼 있으면 여기서 걸러내요
        if (ts && typeof ts.then !== "function") {
          createdAt = ts;
          createdAtDateOnly = true;
        }
      } catch (err) {
        console.error("신청일 변환 실패:", err);
      }
    }
    return {
      date: r.date,
      name: r.name,
      branch: "경산",
      employeeId: matchedId || `departed-${r.name}`,
      isDeparted: !isCurrentLineEmployee(r.name),
      vacationType: r.type,
      dia: r.dia,
      status: r.cancelled ? "취소됨" : "정상",
      confirmedBy: r.confirmer || (autoConfirmed ? "확인" : null),
      priority: isCapacityType(r.type) ? r.seq || 0 : null,
      // 일단 원본 순번(임시), 아래에서 날짜별로 다시 매김
      createdAt,
      createdAtDateOnly
    };
  });
  // 제외된 사람 때문에 순번에 구멍이 생기지 않도록, 날짜별로 보장휴가 순번을 1번부터 다시 매겨요
  const priorityCounters = {};
  converted.filter(c => c.priority != null).sort((a, b) => a.date.localeCompare(b.date) || a.priority - b.priority).forEach(c => {
    priorityCounters[c.date] = (priorityCounters[c.date] || 0) + 1;
    c.priority = priorityCounters[c.date];
  });
  const departedCount = converted.filter(c => c.isDeparted).length;
  const handleRealImport = () => {
    if (converted.length === 0) {
      alert("가져올 기록이 없어요");
      return;
    }
    if (!confirm(`전체 ${converted.length}건을 실제로 저장할까요?\n` + `(과거 날짜는 이미 사용한 기록으로, 미래 날짜는 확인 대기중으로 들어가요.\n` + `달력에 바로 나타나요. 문제 있으면 "방금 저장한 것 되돌리기"로 지울 수 있어요)`)) return;
    setImporting(true);
    setImportResult(null);

    // 한 건씩 저장하면 실시간 리스너가 매번 다시 그려지면서 (특히 건수가 많을 때) 화면이
    // 버벅이거나 멈출 수 있어서, 여러 건을 묶어서 한 번에 저장하는 방식으로 처리해요.
    const payload = converted.map(c => ({
      name: c.name,
      branch: c.branch,
      employeeId: c.employeeId,
      vacationType: c.vacationType,
      dia: c.dia,
      date: c.date,
      status: c.status,
      ...(c.priority != null ? {
        priority: c.priority
      } : {}),
      ...(c.confirmedBy ? {
        confirmedBy: c.confirmedBy
      } : {}),
      ...(c.createdAt ? {
        createdAt: c.createdAt,
        createdAtDateOnly: true
      } : {})
    }));
    Promise.resolve().then(() => {
      if (USE_DAY_DOCS) {
        if (!window.VacationDayAPI || typeof window.VacationDayAPI.bulkSetDays !== "function") {
          throw new Error("index.html에 VacationDayAPI.bulkSetDays 함수가 아직 없어요. index.html을 먼저 업데이트해주세요.");
        }
      } else if (!window.VacationAPI || typeof window.VacationAPI.bulkImport !== "function") {
        throw new Error("index.html에 VacationAPI.bulkImport 함수가 아직 없어요. index.html을 먼저 업데이트해주세요.");
      }
      return VacFacade.bulkImport("경산", payload);
    }).then(ids => {
      setImportedIds(prev => [...prev, ...ids]);
      setImportResult({
        success: ids.length,
        fail: converted.length - ids.length
      });
    }).catch(err => {
      console.error(err);
      alert("저장 실패: " + (err && err.message ? err.message : err));
      setImportResult({
        success: 0,
        fail: converted.length
      });
    }).finally(() => setImporting(false));
  };
  const handleUndoImport = () => {
    if (importedIds.length === 0) return;
    if (!confirm(`방금 저장한 ${importedIds.length}건을 전부 삭제할까요? (되돌릴 수 없어요)`)) return;
    setImporting(true);
    Promise.resolve().then(() => Promise.all(importedIds.map(ref => VacFacade.remove(ref.branch, ref.date, ref.id)))).then(() => {
      setImportedIds([]);
      setImportResult(null);
      alert("삭제했어요");
    }).catch(err => alert("삭제 중 오류: " + (err && err.message ? err.message : err))).finally(() => setImporting(false));
  };

  // 경산 휴가 기록 전체 삭제 - 중복 저장 등으로 꼬였을 때, 완전히 비우고 처음부터 다시 가져오기 위한 기능
  const handleResetAllBranchData = branch => {
    if (!confirm(`⚠️ ${branch} 소속의 휴가 기록을 전부 삭제할까요?\n\n` + `지금까지 신청/저장된 기록이 전부 사라져요 (되돌릴 수 없어요). 다른 소속 데이터는 전혀 안 건드려요.\n` + (branch === "경산" ? "삭제 후 위쪽 '가져오기' 탭에서 다시 '실제로 저장하기'를 누르면 깨끗하게 다시 채울 수 있어요." : ""))) return;
    if (!confirm("정말로 진행할까요? 한 번 더 확인할게요.")) return;
    setImporting(true);
    Promise.resolve().then(() => VacFacade.removeAllForBranch(branch)).then(count => {
      alert(`${branch} 휴가 기록 ${count}건을 전부 삭제했어요.`);
      setImportedIds([]);
      setImportResult(null);
    }).catch(err => alert("삭제 중 오류: " + (err && err.message ? err.message : err))).finally(() => setImporting(false));
  };

  // 휴충당 신청 기록 전체 삭제 (경산 전용) - 테스트 데이터를 지우고 처음부터 다시 시작할 때
  const handleResetHyuchungdang = () => {
    if (!confirm("⚠️ 휴충당 신청/지정 기록을 전부 삭제할까요?\n\n" + "지금까지 신청·확정된 휴충당 기록이 전부 사라져요 (되돌릴 수 없어요). 휴가 기록은 안 건드려요.")) return;
    if (!confirm("정말로 진행할까요? 한 번 더 확인할게요.")) return;
    setImporting(true);
    Promise.resolve().then(() => {
      if (!window.HyuchungdangAPI || typeof window.HyuchungdangAPI.removeAllForBranch !== "function") {
        throw new Error("index.html에 HyuchungdangAPI.removeAllForBranch 함수가 아직 없어요. index.html을 먼저 업데이트해주세요.");
      }
      return window.HyuchungdangAPI.removeAllForBranch("경산");
    }).then(count => {
      alert(`휴충당 기록 ${count}건을 전부 삭제했어요.`);
    }).catch(err => alert("삭제 중 오류: " + (err && err.message ? err.message : err))).finally(() => setImporting(false));
  };

  // 예전 코드로 저장된 "가져오기(자동확인)" 문구만 "확인"으로 바꿔주는 일회성 정리 (기존 기록은 그대로 유지)
  const handleFixAutoConfirmLabel = () => {
    setImporting(true);
    Promise.resolve().then(() => window.VacationAPI.fixAutoConfirmLabel()).then(count => {
      alert(`"가져오기(자동확인)" 문구 ${count}건을 "확인"으로 정리했어요.`);
    }).catch(err => alert("정리 중 오류: " + (err && err.message ? err.message : err))).finally(() => setImporting(false));
  };
  return /*#__PURE__*/React.createElement("div", {
    style: modal.overlay,
    onClick: onClose
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.sheet,
    onClick: e => e.stopPropagation()
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.dateTitle
  }, "가져오기 테스트 (검증된 API 사용)"), /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      marginBottom: "14px"
    }
  }, "교번앱이 쓰는 안정적인 API예요. ", IMPORT_FROM_DATE, " 이후 기록만 가져와요. 아직 Firestore엔 저장 안 해요 - 확인용이에요."), loading && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "불러오는 중..."), !loading && error && /*#__PURE__*/React.createElement("div", {
    style: {
      color: "#e02020",
      fontSize: "13px",
      padding: "10px 0",
      whiteSpace: "pre-wrap"
    }
  }, error), !loading && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      gap: "5px",
      marginBottom: "14px"
    }
  }, /*#__PURE__*/React.createElement("button", {
    style: tab === "raw" ? adminStyles.tabBtnActive : adminStyles.tabBtn,
    onClick: () => setTab("raw")
  }, "전체 (", total, ")"), /*#__PURE__*/React.createElement("button", {
    style: tab === "tally" ? adminStyles.tabBtnActive : adminStyles.tabBtn,
    onClick: () => setTab("tally")
  }, "종류별 집계"), /*#__PURE__*/React.createElement("button", {
    style: tab === "convert" ? adminStyles.tabBtnActive : adminStyles.tabBtn,
    onClick: () => setTab("convert")
  }, "가져오기")), tab === "raw" && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#f8f9fb",
      borderRadius: "10px",
      padding: "10px 14px",
      marginBottom: "16px",
      fontSize: "13px",
      fontWeight: 700,
      color: "#1b3a5c"
    }
  }, "전체 ", total, "건 · 정상 ", activeCount, " · 취소 ", cancelledCount), rows.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "불러온 데이터가 없어요"), rows.map((r, idx) => /*#__PURE__*/React.createElement("div", {
    key: idx,
    style: {
      ...modal.card,
      flexDirection: "column",
      alignItems: "stretch"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.name
  }, r.date, " · ", r.name), /*#__PURE__*/React.createElement("div", {
    style: modal.dia
  }, r.dia)), /*#__PURE__*/React.createElement("div", {
    style: modal.typeRow
  }, r.type || "(종류 없음)", r.cancelled ? " · 취소됨" : "", r.reqDate ? ` · 신청일 ${r.reqDate}` : "", r.seq != null ? ` · 순번 ${r.seq}` : "")))), tab === "tally" && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      marginBottom: "10px"
    }
  }, "현재 직원목록/운용명단에 있는 사람만 집계 (인사이동으로 빠진 사람 제외) · 취소·연차비류 제외"), tallyList.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "집계할 기록이 없어요"), tallyList.map(t => /*#__PURE__*/React.createElement("div", {
    key: t.name,
    style: modal.card
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: modal.name
  }, t.name), /*#__PURE__*/React.createElement("div", {
    style: modal.typeRow
  }, t.summary))))), tab === "convert" && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
    style: {
      ...modal.countText,
      marginBottom: "10px"
    }
  }, "전체 기간을 Firestore 형태로 변환한 미리보기예요 (오늘: ", today, ", ", cutoffDate, "까지는 자동 확인 처리)", departedCount > 0 && /*#__PURE__*/React.createElement("span", {
    style: {
      color: "#e08a20",
      fontWeight: 700
    }
  }, " ", "(⚠️ 과거 기록 중 인사이동 등으로 명단에 없는 사람 ", departedCount, "건 - 기록은 그대로 가져오되 집계엔 안 잡혀요)"), excludedFutureCount > 0 && /*#__PURE__*/React.createElement("span", {
    style: {
      color: "#e02020",
      fontWeight: 700
    }
  }, " ", "(🚫 오늘 이후 날짜 중 명단에 없는 사람 ", excludedFutureCount, "건은 혼란 방지를 위해 아예 제외했어요)")), /*#__PURE__*/React.createElement("button", {
    style: {
      ...adminStyles.approveBtn,
      width: "100%",
      padding: "12px",
      marginBottom: "8px"
    },
    disabled: importing || converted.length === 0,
    onClick: handleRealImport
  }, importing ? "저장 중..." : `실제로 저장하기 (${converted.length}건)`), importResult && /*#__PURE__*/React.createElement("div", {
    style: {
      background: "#f8f9fb",
      borderRadius: "10px",
      padding: "10px 14px",
      marginBottom: "8px",
      fontSize: "13px",
      fontWeight: 700,
      color: "#1b3a5c"
    }
  }, "저장 완료: 성공 ", importResult.success, "건 · 실패 ", importResult.fail, "건 — 달력에서 확인해보세요!"), importedIds.length > 0 && /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      border: "1px dashed #e02020",
      color: "#e02020",
      marginBottom: "8px",
      padding: "10px"
    },
    disabled: importing,
    onClick: handleUndoImport
  }, "🔄 방금 저장한 ", importedIds.length, "건 되돌리기(삭제)"), /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      border: "1px dashed #1b3a5c",
      color: "#1b3a5c",
      marginBottom: "8px",
      padding: "10px"
    },
    disabled: importing,
    onClick: handleFixAutoConfirmLabel
  }, "✏️ \"가져오기(자동확인)\" → \"확인\"으로 문구만 정리"), /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      border: "1px dashed #e02020",
      color: "#e02020",
      marginBottom: "8px",
      padding: "10px"
    },
    disabled: importing,
    onClick: () => handleResetAllBranchData("경산")
  }, "🗑️ 경산 전체 초기화 (모든 휴가 기록 삭제)"), /*#__PURE__*/React.createElement("button", {
    style: {
      ...styles.button,
      border: "1px dashed #e08a20",
      color: "#e08a20",
      marginBottom: "14px",
      padding: "10px"
    },
    disabled: importing,
    onClick: handleResetHyuchungdang
  }, "🔁 휴충당 전체 초기화 (경산 - 신청/지정 기록 삭제)"), converted.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: "center",
      color: "#aaa",
      padding: "20px 0"
    }
  }, "가져올 기록이 없어요"), converted.map((c, idx) => /*#__PURE__*/React.createElement("div", {
    key: idx,
    style: {
      ...modal.card,
      flexDirection: "column",
      alignItems: "stretch"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: "flex",
      justifyContent: "space-between"
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: modal.name
  }, c.date, " · ", c.name), /*#__PURE__*/React.createElement("div", {
    style: modal.dia
  }, c.dia)), /*#__PURE__*/React.createElement("div", {
    style: modal.typeRow
  }, c.vacationType, " · ", c.status, c.confirmedBy ? " · ✅확인됨" : " · 확인 대기중"), c.createdAt ? /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "11px",
      color: "#1b3a5c",
      marginTop: "2px"
    }
  }, "📅 신청일 인식됨: ", formatEntryTime(c.createdAt, true)) : /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "11px",
      color: "#e02020",
      marginTop: "2px"
    }
  }, "⚠️ 신청일 인식 실패 - 가져온 시각으로 기록돼요"), c.isDeparted && /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: "11px",
      color: "#e08a20",
      marginTop: "2px"
    }
  }, "⚠️ 현재 명단에 없는 사람 (집계 제외)"))))), /*#__PURE__*/React.createElement("button", {
    style: modal.closeBtn,
    onClick: onClose
  }, "닫기")));
}
ReactDOM.createRoot(document.getElementById("root")).render(/*#__PURE__*/React.createElement(ErrorBoundary, {
  onClose: () => window.location.reload(),
  closeLabel: "새로고침"
}, /*#__PURE__*/React.createElement(App, null)));
