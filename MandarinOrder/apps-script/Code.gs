/**
 * MandarinOrder — Google Sheets 주문 등록 웹앱
 *
 * 시트: "성전 주문 설문지" (1qleFt66NoZgMmEnuXUdFuiHzYjrrTDpslIHRdQTOF8o)
 * 탭:   "2026 감귤 주문" (sheetId 611916439)
 *
 * 폼 페이로드의 lines[] 배열을 순회하며 한 라인당 한 행씩 append.
 * 5kg + 10kg 동시 주문 시 2행이 추가됨.
 *
 * 주문 로그(복구용):
 *   시트에 쓰기 "전에" 주문 원본을 Google Drive 폴더(LOG_FOLDER_NAME)에
 *   주문 1건당 JSON 파일 1개로 저장한다. 시트와는 별개 파일이라
 *   시트 연결 오류·시트/탭 삭제가 나도 주문 기록은 남는다.
 *   - 시트 저장 성공 → 로그 파일 설명에 "saved ..." 기록
 *   - 시트 저장 실패 → "failed ..." 기록 + 관리자에게 주문 내용 이메일
 *   복구 함수: restorePendingOrders(), rebuildSheetFromLogs() (README 참고)
 */

const SPREADSHEET_ID = '1qleFt66NoZgMmEnuXUdFuiHzYjrrTDpslIHRdQTOF8o';
const SHEET_NAME = '2026 감귤 주문';

const LOG_FOLDER_NAME = 'MandarinOrder 주문 로그';
const LOG_FOLDER_PROP = 'LOG_FOLDER_ID';
// 실패 알림 받을 주소. 비워두면 스크립트를 배포한 계정(시트 소유자)으로 보냄.
const NOTIFY_EMAIL = '';
// 실패 알림 메일 최소 간격(분). 시트가 고장 난 동안 주문마다 메일이 가서
// 하루 메일 한도(개인 계정 100통)를 다 쓰지 않도록 묶는다.
// 단, Drive 로그 저장까지 실패한 주문은 메일이 유일한 기록이라 간격과 상관없이 보낸다.
const NOTIFY_MIN_INTERVAL_MIN = 10;
const NOTIFY_LAST_PROP = 'LAST_FAIL_MAIL_AT';
// 한 요청 본문 최대 크기. 실제 주문은 2KB 안팎.
const MAX_PAYLOAD_CHARS = 10000;

// 상품별 박스 단가 — 금액은 페이지가 보낸 값이 아니라 여기서 계산한다.
// ⚠️ 가격을 바꾸면 주문 페이지 src/shared.jsx 의 PRODUCTS 와 함께 바꾸고 Apps Script도 새 버전으로 재배포.
const PRICES = { '10KG': 35000, '5KG': 25000 };
const MAX_QTY = 99;  // 페이지 수량 버튼 최대값과 같게

// 같은 주문이 다시 들어왔을 때(응답이 끊겨 손님이 다시 누른 경우) 이전 결과를 돌려주기 위한 기록
const ORDER_PROP_PREFIX = 'ORDER_';

const SHEET_HEADER = [
  '번호', '주문자', '주문자 연락처', '받는 분', '받는 분 연락처', '추가연락처',
  '받는 분 주소', '상품 종류', '수량', '금액', '입금자명', '입금 확인', '입금일', '배송일',
];

function doPost(e) {
  if (!e || !e.postData || !e.postData.contents) {
    return jsonOut({ ok: false, error: 'no payload' });
  }
  const raw = e.postData.contents;
  if (raw.length > MAX_PAYLOAD_CHARS) {
    return jsonOut({ ok: false, error: 'payload too large' });
  }
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return jsonOut({ ok: false, error: 'invalid JSON: ' + err.message });
  }

  // 0) 주문 형식이 아니면 로그·메일 없이 거절.
  //    웹훅 주소는 누구나 호출할 수 있어서, 확인 전에 파일을 만들면
  //    엉뚱한 요청마다 Drive 파일과 알림 메일이 쌓인다.
  const invalid = validateOrder(parsed);
  if (invalid) return jsonOut({ ok: false, error: invalid });

  // 0-1) 이미 저장된 주문 번호(order_id)면 다시 쓰지 않고 이전 결과를 돌려준다.
  //      (시트엔 저장됐는데 응답이 끊겨 손님이 다시 누른 경우)
  const prev = savedOrderResult(parsed.order_id);
  if (prev) return jsonOut({ ok: true, rows: prev.count, from: prev.from, to: prev.to, duplicate: true, order_id: parsed.order_id });

  // 1) 시트보다 먼저 로그부터 남긴다 (실패해도 주문 처리는 계속)
  const log = writeOrderLog(parsed);

  // 2) 시트에 저장
  try {
    const saved = appendOrderToSheet(parsed);
    markLog(log, saved.duplicate ? 'duplicate' : 'saved',
      (saved.duplicate ? '이미 저장된 주문, ' : '') + '번호 ' + saved.from + (saved.to !== saved.from ? '~' + saved.to : ''));
    return jsonOut({ ok: true, rows: saved.count, from: saved.from, to: saved.to, duplicate: !!saved.duplicate,
      order_id: parsed.order_id || (log ? log.id : null) });
  } catch (err) {
    const msg = String(err && err.message || err);
    markLog(log, 'failed', msg);
    notifyFailure(parsed, log, msg);
    return jsonOut({ ok: false, error: msg });
  }
}

/**
 * 주문 페이지가 보내는 형식인지 최소 확인. 문제 있으면 사유 문자열, 정상이면 null.
 * (주문 페이지 검증보다 느슨하게 — 정상 주문을 막지 않도록)
 */
function validateOrder(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'invalid payload';
  if (!Array.isArray(d.lines) || d.lines.length === 0) return 'no order lines';
  if (d.lines.length > Object.keys(PRICES).length) return 'too many order lines';
  // 상품은 가격표에 있는 것만, 수량은 1~MAX_QTY 정수만
  const linesOk = d.lines.every(function (l) {
    const qty = Number(l && l.qty);
    return l && Object.prototype.hasOwnProperty.call(PRICES, l.product) &&
      Number.isInteger(qty) && qty >= 1 && qty <= MAX_QTY;
  });
  if (!linesOk) return 'invalid order lines';
  if (d.order_id != null && !isValidOrderId(d.order_id)) return 'invalid order id';
  if (!String(d.orderer_name || '').trim()) return 'missing orderer name';
  if (String(d.orderer_phone || '').replace(/\D/g, '').length < 9) return 'missing orderer phone';
  return null;
}

/**
 * 시트에 주문 행 추가. 실패 시 throw.
 * order_id 가 있으면 잠금 안에서 한 번 더 확인해 같은 주문을 두 번 쓰지 않는다
 * (복구 함수로 다시 넣을 때도 같은 확인을 거침).
 */
function appendOrderToSheet(d) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('lock timeout');
  try {
    const prev = savedOrderResult(d.order_id);
    if (prev) return { count: prev.count, from: prev.from, to: prev.to, duplicate: true };

    const sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(SHEET_NAME);
    if (!sheet) throw new Error('sheet not found: ' + SHEET_NAME);
    const startNo = nextOrderNo(sheet);
    const rows = buildRows(d, startNo);
    if (rows.length === 0) throw new Error('no order lines');
    // 5kg+10kg 같은 여러 줄을 한 번에 기록 (한 줄씩 쓰다 중간에 실패하면
    // 앞 줄만 들어간 채 'failed'가 되고, 복구 때 그 줄이 중복으로 들어감)
    sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
    const result = { count: rows.length, from: startNo, to: startNo + rows.length - 1 };
    rememberSavedOrder(d.order_id, result);
    return result;
  } finally {
    lock.releaseLock();
  }
}

/** 이미 저장된 order_id 면 { count, from, to }, 아니면 null */
function savedOrderResult(orderId) {
  if (!isValidOrderId(orderId)) return null;
  try {
    const v = PropertiesService.getScriptProperties().getProperty(ORDER_PROP_PREFIX + orderId);
    return v ? JSON.parse(v) : null;
  } catch (err) {
    console.error('order id lookup failed: ' + err);
    return null;
  }
}

function rememberSavedOrder(orderId, result) {
  if (!isValidOrderId(orderId)) return;
  try {
    PropertiesService.getScriptProperties().setProperty(ORDER_PROP_PREFIX + orderId,
      JSON.stringify({ count: result.count, from: result.from, to: result.to }));
  } catch (err) {
    // 기록 실패해도 주문 저장 자체는 성공 — 중복 방지만 약해짐
    console.error('order id remember failed: ' + err);
  }
}

// 다음 주문 번호 = A열에서 가장 큰 번호 + 1 (헤더만 있으면 1부터).
// 맨 아래 줄만 보면 시트를 정렬하거나 아래에 메모를 적었을 때 번호가 겹치거나 1로 돌아감.
function nextOrderNo(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 1;
  const values = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  let max = 0;
  values.forEach(function (r) {
    const v = r[0];
    const n = (typeof v === 'number') ? v : parseInt(String(v).replace(/[^\d]/g, ''), 10);
    if (!isNaN(n) && n > max) max = n;
  });
  return max + 1;
}

function buildRows(d, startNo) {
  const lines = Array.isArray(d.lines) ? d.lines : [];
  if (lines.length === 0) return [];
  let nextNo = startNo;

  const ordererName = String(d.orderer_name || '').trim();
  const ordererPhone = String(d.orderer_phone || '').trim();
  const recvName = d.self_receive ? ordererName : String(d.receiver_name || '').trim();
  const recvPhone = d.self_receive ? ordererPhone : String(d.receiver_phone || '').trim();

  const ordererAddr = joinAddr(d.orderer_addr, d.orderer_detail);
  const receiverAddr = joinAddr(d.receiver_addr, d.receiver_detail);
  const recvAddr = d.self_receive ? ordererAddr : receiverAddr;

  const depositor = String(d.depositor || '').trim();

  return lines.map(function (line) {
    const qty = Number(line.qty) || 0;
    // 금액은 서버 가격표로 계산 (페이지가 보낸 subtotal 은 믿지 않음).
    // 가격표에 없는 상품은 validateOrder 에서 이미 거절됨. 옛 로그 복구 시에만 원래 값 사용.
    const subtotal = Object.prototype.hasOwnProperty.call(PRICES, line.product)
      ? PRICES[line.product] * qty
      : (typeof line.subtotal === 'number' ? line.subtotal : 0);
    const row = [
      nextNo++,                         // A 번호
      safeText(ordererName),            // B 주문자
      safeText(ordererPhone),           // C 주문자 연락처
      safeText(recvName),               // D 받는 분
      safeText(recvPhone),              // E 받는 분 연락처
      '',                               // F 추가연락처
      safeText(recvAddr),               // G 받는 분 주소
      safeText(String(line.product || '')), // H 상품 종류 (10KG / 5KG)
      qty,                              // I 수량
      formatWon(subtotal),              // J 금액 (₩35,000)
      safeText(depositor),              // K 입금자명
      '',                               // L 입금 확인
      '',                               // M 입금일
      '',                               // N 배송일
    ];
    return row;
  });
}

/* ───────────────────────── 주문 로그 ───────────────────────── */

function getLogFolder() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty(LOG_FOLDER_PROP);
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (err) { /* 삭제됨 → 아래에서 다시 찾거나 생성 */ }
  }
  const it = DriveApp.getFoldersByName(LOG_FOLDER_NAME);
  let folder = null;
  while (it.hasNext()) {
    const f = it.next();
    if (!f.isTrashed()) { folder = f; break; }
  }
  if (!folder) folder = DriveApp.createFolder(LOG_FOLDER_NAME);
  props.setProperty(LOG_FOLDER_PROP, folder.getId());
  return folder;
}

/** 주문 원본을 JSON 파일로 저장. validateOrder 통과한 주문만. 절대 throw 하지 않음 (실패 시 null). */
function writeOrderLog(parsed) {
  try {
    const now = new Date();
    const id = Utilities.getUuid();
    const stamp = Utilities.formatDate(now, 'Asia/Seoul', 'yyyyMMdd-HHmmss');
    const who = parsed && parsed.orderer_name
      ? String(parsed.orderer_name).replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 20)
      : 'unknown';
    const name = stamp + '_' + who + '_' + id.slice(0, 8) + '.json';
    const body = JSON.stringify({
      id: id,
      received_at: now.toISOString(),
      payload: parsed,
    }, null, 2);
    const file = getLogFolder().createFile(name, body, MimeType.PLAIN_TEXT);
    file.setDescription('pending');
    return { id: id, file: file };
  } catch (err) {
    console.error('order log write failed: ' + err);
    return null;
  }
}

function markLog(log, status, detail) {
  if (!log) return;
  try {
    log.file.setDescription(status + (detail ? ' | ' + detail : '') +
      ' | ' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss'));
  } catch (err) {
    console.error('order log mark failed: ' + err);
  }
}

function notifyFailure(d, log, msg) {
  try {
    const to = NOTIFY_EMAIL || Session.getEffectiveUser().getEmail();
    if (!to) return;
    // 로그가 남은 실패는 NOTIFY_MIN_INTERVAL_MIN 에 한 번만 메일 (나머지는 로그에 failed 로 남음)
    if (log) {
      const props = PropertiesService.getScriptProperties();
      const last = Number(props.getProperty(NOTIFY_LAST_PROP) || 0);
      if (Date.now() - last < NOTIFY_MIN_INTERVAL_MIN * 60 * 1000) return;
      props.setProperty(NOTIFY_LAST_PROP, String(Date.now()));
    }
    const lines = (d.lines || []).map(function (l) { return l.product + ' x ' + l.qty; }).join(', ');
    MailApp.sendEmail(to,
      '[감귤 주문] 시트 저장 실패 — ' + (d.orderer_name || '') + ' (' + lines + ')',
      '주문이 스프레드시트에 저장되지 못했습니다.\n' +
      '오류: ' + msg + '\n\n' +
      (log ? '주문 로그는 Drive "' + LOG_FOLDER_NAME + '" 폴더에 저장됨: ' + log.file.getName() + '\n' +
             '시트 문제를 해결한 뒤 Apps Script에서 restorePendingOrders 를 실행하면 시트에 반영됩니다.\n' +
             '(메일은 ' + NOTIFY_MIN_INTERVAL_MIN + '분에 한 번만 보냅니다. 그 사이 다른 실패 주문은 checkPendingOrders 로 확인하세요.)\n'
           : '⚠️ Drive 로그 저장도 실패했습니다. 아래 원본을 보관하세요.\n') +
      '\n── 주문 원본 ──\n' + JSON.stringify(d, null, 2));
  } catch (err) {
    console.error('failure notify failed: ' + err);
  }
}

/** 로그 폴더의 주문 로그를 오래된 순으로 반환. */
function listOrderLogs() {
  const out = [];
  const it = getLogFolder().getFiles();
  while (it.hasNext()) {
    const file = it.next();
    if (!/\.json$/.test(file.getName())) continue;
    let data = null;
    try { data = JSON.parse(file.getBlob().getDataAsString('UTF-8')); } catch (err) { /* skip */ }
    if (!data || !data.payload) continue;
    out.push({ file: file, data: data, status: String(file.getDescription() || 'pending').split(' ')[0] });
  }
  out.sort(function (a, b) { return a.data.received_at < b.data.received_at ? -1 : 1; });
  return out;
}

/* ───────────────────────── 복구 함수 (편집기에서 실행) ───────────────────────── */

/**
 * 시트 저장에 실패했던 주문(failed)만 골라 원래 시트에 다시 추가.
 * 시트 연결 오류가 해결된 뒤 실행.
 *
 * 'pending'은 자동으로 넣지 않는다: 처리 중이거나, 시트에는 들어갔는데
 * 상태 기록만 실패한 경우일 수 있어 다시 넣으면 중복이 된다.
 * checkPendingOrders 로 목록을 보고 시트에 없을 때만 restoreOrderLog('파일명') 으로 넣는다.
 */
function restorePendingOrders() {
  const all = listOrderLogs();
  const todo = all.filter(function (x) { return x.status === 'failed'; });
  const pending = all.filter(function (x) { return x.status === 'pending'; });
  Logger.log('복구 대상(failed): ' + todo.length + '건');
  if (pending.length) {
    Logger.log('⚠ pending ' + pending.length + '건은 건너뜀 — 시트에 이미 있는지 확인 후 restoreOrderLog 로 개별 복구:');
    pending.forEach(function (x) { Logger.log('   - ' + x.file.getName()); });
  }
  todo.forEach(function (x) {
    const log = { id: x.data.id, file: x.file };
    try {
      const saved = appendOrderToSheet(x.data.payload);
      if (saved.duplicate) {
        markLog(log, 'duplicate', '이미 시트에 있음, 번호 ' + saved.from);
        Logger.log('= ' + x.file.getName() + ' → 이미 시트에 있음 (번호 ' + saved.from + ')');
        return;
      }
      markLog(log, 'saved', '복구, 번호 ' + saved.from + (saved.to !== saved.from ? '~' + saved.to : ''));
      Logger.log('✔ ' + x.file.getName() + ' → 번호 ' + saved.from);
    } catch (err) {
      Logger.log('✘ ' + x.file.getName() + ': ' + err);
    }
  });
}

/**
 * 로그 파일 하나를 골라 시트에 추가 (pending 건을 확인한 뒤 수동으로 넣을 때).
 * 편집기에서 실행 전에 아래 FILE_NAME 을 checkPendingOrders 에 나온 파일명으로 바꿔서 실행.
 */
function restoreOrderLog(fileName) {
  const FILE_NAME = fileName || '여기에_파일명.json';
  const x = listOrderLogs().filter(function (l) { return l.file.getName() === FILE_NAME; })[0];
  if (!x) { Logger.log('로그 파일을 찾지 못함: ' + FILE_NAME); return; }
  if (x.status === 'saved') { Logger.log('이미 시트에 저장된 주문(saved) — 건너뜀: ' + x.file.getDescription()); return; }
  const saved = appendOrderToSheet(x.data.payload);
  if (saved.duplicate) {
    markLog({ id: x.data.id, file: x.file }, 'duplicate', '이미 시트에 있음, 번호 ' + saved.from);
    Logger.log('= ' + FILE_NAME + ' → 이미 시트에 있음 (번호 ' + saved.from + '), 추가하지 않음');
    return;
  }
  markLog({ id: x.data.id, file: x.file }, 'saved', '수동 복구, 번호 ' + saved.from + (saved.to !== saved.from ? '~' + saved.to : ''));
  Logger.log('✔ ' + FILE_NAME + ' → 번호 ' + saved.from);
}

/**
 * 시트가 삭제·훼손됐을 때: 로그 전체로 새 스프레드시트를 만든다.
 * 원본은 건드리지 않음. 번호는 1부터 다시 매김.
 * ※ 입금 확인/입금일/배송일 등 시트에서 직접 입력한 값은 로그에 없으므로 복구되지 않음.
 */
function rebuildSheetFromLogs() {
  // 같은 주문의 재요청 로그(duplicate, 같은 order_id)는 한 번만
  const seen = {};
  const logs = listOrderLogs().filter(function (x) {
    if (x.status === 'duplicate') return false;
    const oid = x.data.payload && x.data.payload.order_id;
    if (isValidOrderId(oid)) { if (seen[oid]) return false; seen[oid] = true; }
    return true;
  });
  const title = SHEET_NAME + ' (로그 복구 ' +
    Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm') + ')';
  const ss = SpreadsheetApp.create(title);
  const sheet = ss.getSheets()[0];
  sheet.setName(SHEET_NAME);

  const header = SHEET_HEADER.concat(['접수 시각', '로그 ID']);
  const rows = [];
  let no = 1;
  logs.forEach(function (x) {
    const received = Utilities.formatDate(new Date(x.data.received_at), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
    buildRows(x.data.payload, no).forEach(function (r) {
      rows.push(r.concat([received, x.data.payload.order_id || x.data.id]));
      no++;
    });
  });
  sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
  if (rows.length) sheet.getRange(2, 1, rows.length, header.length).setValues(rows);
  sheet.setFrozenRows(1);

  // 로그 폴더 안으로 옮겨 두기
  DriveApp.getFileById(ss.getId()).moveTo(getLogFolder());
  Logger.log('주문 ' + logs.length + '건 / ' + rows.length + '행 복구 → ' + ss.getUrl());
}

/**
 * 배포 전 1회 실행: 새 권한(Drive·메일) 승인 + 로그 폴더 생성.
 * 시트에는 아무것도 쓰지 않으므로 주문 받는 중에 실행해도 안전.
 */
function setupLogging() {
  const folder = getLogFolder();
  const to = NOTIFY_EMAIL || Session.getEffectiveUser().getEmail();
  Logger.log('로그 폴더: ' + folder.getUrl());
  Logger.log('실패 알림 주소: ' + to + ' (남은 메일 할당량 ' + MailApp.getRemainingDailyQuota() + ')');
}

/** 미반영(failed / pending) 주문이 있는지 확인용. */
function checkPendingOrders() {
  const logs = listOrderLogs();
  const failed = logs.filter(function (x) { return x.status === 'failed'; });
  const pending = logs.filter(function (x) { return x.status === 'pending'; });
  Logger.log('전체 로그 ' + logs.length + '건 / failed ' + failed.length + '건 / pending ' + pending.length + '건');
  failed.forEach(function (x) { Logger.log(' ✘ failed  ' + x.file.getName() + ' : ' + x.file.getDescription()); });
  pending.forEach(function (x) { Logger.log(' ? pending ' + x.file.getName() + ' (시트에 이미 있는지 확인 필요)'); });
  if (failed.length) Logger.log('→ failed 는 restorePendingOrders 로 복구');
  if (pending.length) Logger.log('→ pending 은 시트에 없을 때만 restoreOrderLog 로 하나씩 복구');
}

/**
 * 손님이 입력한 글자를 시트에 "글자 그대로" 넣기 위한 처리.
 * =, +, -, @ (앞 공백 포함)나 탭·줄바꿈으로 시작하면 시트가 수식으로 실행하거나
 * CSV로 내보낼 때 수식이 될 수 있어서, 앞에 ' 를 붙여 텍스트로 고정한다.
 * (' 는 시트 화면에는 보이지 않음)
 */
function safeText(v) {
  const s = String(v == null ? '' : v);
  return /^[\s]*[=+\-@]|^[\t\r\n]/.test(s) ? "'" + s : s;
}

function isValidOrderId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(id);
}

function joinAddr(addr, detail) {
  const a = String(addr || '').trim();
  const b = String(detail || '').trim();
  if (a && b) return a + ' ' + b;
  return a || b;
}

function formatWon(n) {
  const v = Number(n) || 0;
  return '₩' + v.toLocaleString('en-US');
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  return jsonOut({ ok: true, message: 'MandarinOrder webhook — POST JSON only' });
}

/**
 * 처음 설치할 때 편집기에서 직접 실행해 동작 확인용.
 * ⚠️ 실제 주문 시트에 "테스트" 행을 추가하고 주문 번호도 하나 씀.
 *    주문을 받고 있는 중이면 실행하지 말고 setupLogging 으로 권한만 승인할 것.
 */
function testAppend() {
  const sample = {
    postData: {
      contents: JSON.stringify({
        variant: 'a',
        lines: [
          { product: '10KG', qty: 1, unit_price: 33000, subtotal: 33000 },
        ],
        orderer_name: '테스트',
        orderer_phone: '010-0000-0000',
        orderer_addr: '서울특별시 중구 세종대로 110',
        orderer_detail: '101호',
        self_receive: true,
        depositor: '테스트',
      }),
    },
  };
  const res = doPost(sample);
  Logger.log(res.getContent());
}
