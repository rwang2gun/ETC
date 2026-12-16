/* shared hooks + utilities + components */
const { useState, useEffect, useRef, useCallback, useMemo } = React;

// ---------- utilities ----------
const PRODUCTS = {
  kg10: { id: 'kg10', name: '10kg 일반', shortName: '10kg', price: 35000,
    desc: '일반용 · 150~190개 · 과실 작고 단맛 진해요', size: '10kg · 150~190과' },
  kg5:  { id: 'kg5',  name: '5kg 선물용', shortName: '5kg',  price: 25000,
    desc: '선물용 · 30~35개 · 균일 사이즈 · 스티로폼 박스', size: '5kg · 30~35과' },
};

// 전화번호 숫자만 뽑기. 폰 자동완성이 넣는 형태를 국내 번호로 되돌린다.
//  +82 10-1234-5678 → 01012345678  /  10-1234-5678 (앞 0 빠짐) → 01012345678
function phoneDigits(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (/^(00)?82\d/.test(d)) d = '0' + d.replace(/^(00)?82/, '').replace(/^0+/, '');
  if (/^10/.test(d)) d = '0' + d;
  return d.slice(0, d.startsWith('02') ? 10 : 11);
}

// 전화번호 표시: 010-1234-5678 / 064-123-4567 / 02-1234-5678
function formatPhone(raw) {
  const d = phoneDigits(raw);
  const head = d.startsWith('02') ? 2 : 3;   // 지역번호 길이 (서울만 2자리)
  if (d.length <= head) return d;
  // 가운데가 3자리인 번호: 02-123-4567(9자리), 064-123-4567·011-123-4567(10자리). 010은 항상 4자리
  const shortMid = d.length === head + 7 && !d.startsWith('010');
  const mid = head + (shortMid ? 3 : 4);
  if (d.length <= mid) return `${d.slice(0, head)}-${d.slice(head)}`;
  return `${d.slice(0, head)}-${d.slice(head, mid)}-${d.slice(mid)}`;
}

// 받을 수 있는 전화번호인지: 휴대폰 + 지역번호로 시작하는 집·가게 전화 + 070
function isValidPhone(v) {
  const d = phoneDigits(v);
  if (d.startsWith('010')) return d.length === 11;          // 010은 전부 11자리
  return /^01[16789]\d{7,8}$/.test(d)                       // 예전 휴대폰
    || /^02\d{7,8}$/.test(d)                                // 서울
    || /^0(3[1-3]|4[1-4]|5[1-5]|6[1-4])\d{7,8}$/.test(d)    // 그 외 지역
    || /^070\d{8}$/.test(d);                                // 인터넷전화
}

// 번호가 틀렸을 때 안내 문구. 비어 있거나 맞는 번호면 빈 문자열
function phoneProblem(v) {
  const d = phoneDigits(v);
  if (!d || isValidPhone(v)) return '';
  if (d.startsWith('010')) return `010 번호는 11자리예요. 지금 ${d.length}자리라서 ${11 - d.length}자리가 더 필요해요.`;
  return '번호를 다시 확인해 주세요. 집 전화는 지역번호부터 넣어 주세요. (예: 064-123-4567)';
}

function formatWon(n) {
  return (n || 0).toLocaleString('ko-KR');
}

// Count-up hook
function useCountUp(target, duration = 420) {
  const [val, setVal] = useState(target);
  const prev = useRef(target);
  const rafRef = useRef();
  useEffect(() => {
    if (target === prev.current) return;
    cancelAnimationFrame(rafRef.current);
    const from = prev.current;
    const to = target;
    const start = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const curr = Math.round(from + (to - from) * eased);
      setVal(curr);
      if (p < 1) rafRef.current = requestAnimationFrame(step);
      else prev.current = to;
    };
    rafRef.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafRef.current);
  }, [target, duration]);
  return val;
}

// Order state hook — shared by all variants
function useOrderState() {
  const [qty, setQty] = useState({ kg10: 0, kg5: 0 });
  const [orderer, setOrderer] = useState({ name: '', phone: '', zip: '', addr: '', detail: '' });
  const [selfReceive, setSelfReceive] = useState(false);  // '본인이 받아요' 기본 꺼짐
  const [receiver, setReceiver] = useState({ name: '', zip: '', addr: '', detail: '', phone: '' });
  const [depositor, setDepositor] = useState('');
  const [agreed, setAgreed] = useState(false);

  const total = qty.kg10 * PRODUCTS.kg10.price + qty.kg5 * PRODUCTS.kg5.price;
  const totalCount = qty.kg10 + qty.kg5;

  const breakdown = useMemo(() => {
    const parts = [];
    if (qty.kg5 > 0) parts.push(`5kg ${qty.kg5}박스`);
    if (qty.kg10 > 0) parts.push(`10kg ${qty.kg10}박스`);
    return parts.join(' + ');
  }, [qty]);

  const isValid = totalCount > 0
    && orderer.name.trim().length >= 2
    && isValidPhone(orderer.phone)
    // 주소는 받는 곳에서만 받는다 (본인 수령이어도 receiver.zip/addr/detail 사용)
    // 상세 주소는 비어도 되지만, 비어 있으면 제출 시 확인 팝업을 띄운다 (variantA)
    && receiver.zip.length > 0
    && (selfReceive || (
      receiver.name.trim().length >= 2 &&
      isValidPhone(receiver.phone)
    ))
    && depositor.trim().length >= 2
    && agreed;

  const bump = (id, delta) => setQty(q => ({ ...q, [id]: Math.max(0, Math.min(99, q[id] + delta)) }));

  return {
    qty, setQty, bump, orderer, setOrderer, selfReceive, setSelfReceive,
    receiver, setReceiver, depositor, setDepositor, agreed, setAgreed,
    total, totalCount, breakdown, isValid,
  };
}

// ---------- Address search modal (Kakao Postcode embed) ----------
// 도로명 주소 참고항목: " (영덕동, 광교레이크스위첸)" — 카카오 우편번호 공식 가이드 예시 규칙
//  - 법정동명이 '동/로/가'로 끝나면 추가 (법정리는 제외)
//  - 공동주택(아파트 등)이면 건물명 추가
function roadExtra(data) {
  const parts = [];
  if (data.bname && /[동로가]$/.test(data.bname)) parts.push(data.bname);
  if (data.buildingName && data.apartment === 'Y') {
    // 건물명 끝의 영문 표기 "(GWANGGYO LAKE SWITZEN)"는 배송 주소에 불필요해서 뗌
    parts.push(data.buildingName.replace(/\s*\([A-Za-z0-9 .,'&-]+\)\s*$/, ''));
  }
  return parts.length ? ` (${parts.join(', ')})` : '';
}

// 배송 주소 한 줄로: 도로명 주소 표기 규칙 "도로명주소, 상세주소 (참고항목)"
//  예) 경기 용인시 기흥구 흥덕2로117번길 14, 602동 1001호 (영덕동, 광교레이크스위첸)
//  지번 주소는 "지번주소 상세주소"
function fullAddress(r) {
  const base = (r.addr || '').trim();
  const detail = (r.detail || '').trim();
  if (!base) return detail;
  if (r.isRoad === false) return detail ? `${base} ${detail}` : base;
  return base + (detail ? `, ${detail}` : '') + (r.extra || '');
}

// onPick: { zip, main, extra, isRoad }
function AddressModal({ open, onClose, onPick, theme = 'a' }) {
  const containerRef = useRef();

  useEffect(() => {
    if (!open || !containerRef.current) return;
    const el = containerRef.current;
    el.replaceChildren();

    if (typeof kakao === 'undefined' || !kakao.Postcode) {
      const msg = document.createElement('div');
      msg.style.cssText = 'padding:30px;text-align:center;color:#8B8578;font-size:13px';
      msg.textContent = '주소 검색을 불러오는 중입니다…';
      el.appendChild(msg);
      return;
    }

    new kakao.Postcode({
      oncomplete: (data) => {
        // 참고항목(괄호)은 따로 보관 → 상세 주소 뒤에 붙이기 위해 (fullAddress)
        onPick({
          zip: data.zonecode,
          main: data.roadAddress || data.jibunAddress,
          extra: data.roadAddress ? roadExtra(data) : '',
          isRoad: !!data.roadAddress,
        });
      },
      width: '100%',
      height: '100%',
    }).embed(el);
  }, [open]);

  return (
    <div className={`modal-scrim ${open ? 'show' : ''}`} onClick={onClose}>
      <div className="modal-sheet" onClick={e => e.stopPropagation()} style={{ position: 'relative' }}>
        <div className="handle" />
        <button className="close-x" onClick={onClose}>×</button>
        <h3>우편번호 검색</h3>
        <div ref={containerRef} style={{ flex: 1, minHeight: 0, marginTop: 8, overflow: 'hidden' }} />
      </div>
    </div>
  );
}

// ---------- Toast ----------
function Toast({ message, show }) {
  return (
    <div className="toast-wrap">
      <div className={`toast ${show ? 'show' : ''}`}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
          <path d="M20 6L9 17l-5-5"/>
        </svg>
        {message}
      </div>
    </div>
  );
}

// ---------- Status bar (no-op — was 9:41 fake mobile chrome) ----------
function StatusBar() {
  return null;
}

// ---------- App shell ----------
// 모바일: 풀스크린, 데스크탑: max-width 480px 중앙정렬 (CSS로 분기)
// 컴포넌트 이름은 PhoneFrame 그대로 유지 — app.jsx 호환성
function PhoneFrame({ children }) {
  return <div className="app-shell">{children}</div>;
}

// ---------- Stepper ----------
function Stepper({ count, onDec, onInc, label }) {
  return (
    <div className="stepper" onClick={e => e.stopPropagation()}>
      <span className="lbl">{label || '수량'}</span>
      <div className="ctrl">
        <button onClick={onDec} disabled={count === 0} aria-label="감소">−</button>
        <span className="count">{count}</span>
        <button onClick={onInc} aria-label="증가">+</button>
      </div>
    </div>
  );
}

// ---------- Animated total number ----------
function AnimatedWon({ value, className }) {
  const v = useCountUp(value);
  return <span className={className}><span className="num">{formatWon(v)}</span><span className="won">원</span></span>;
}

// ---------- Copy button icon ----------
const IconCopy = (props) => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <rect x="9" y="9" width="13" height="13" rx="2"/>
    <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>
  </svg>
);
const IconSearch = (props) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" {...props}>
    <circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>
  </svg>
);
const IconCheck = (props) => (
  <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M20 6L9 17l-5-5"/>
  </svg>
);

// ---------- 주문 전송 (Google Sheet via Apps Script) ----------
// window.SHEET_ENDPOINT 가 비어 있으면 콘솔에 페이로드만 출력 (데모 모드).
// 주문 완료 화면 "카톡 공유": 휴대폰 공유창(Web Share)으로 카톡 선택,
// 공유창이 없는 환경(카톡 인앱 브라우저·PC 등)은 클립보드 복사로 대체.
// 연락처·주소는 넣지 않는다 (공유 대상이 제3자일 수 있음).
function buildShareText(s) {
  const lines = ['🍊 제주 성전 귤 주문 내역'];
  if (s.qty.kg10 > 0) lines.push(`· 10kg 일반 ${s.qty.kg10}박스 ${formatWon(s.qty.kg10 * PRODUCTS.kg10.price)}원`);
  if (s.qty.kg5 > 0) lines.push(`· 5kg 선물용 ${s.qty.kg5}박스 ${formatWon(s.qty.kg5 * PRODUCTS.kg5.price)}원`);
  lines.push(`총 ${formatWon(s.total)}원`);
  lines.push('');
  lines.push('입금 계좌: 농협 352-1850-9917-13 (김용호)');
  if (s.depositor) lines.push(`입금자명: ${s.depositor}`);
  lines.push('문의: 010-7315-0756');
  return lines.join('\n');
}

const PAGE_URL = () => location.origin + location.pathname;

// 공유창(Web Share) → 실패/미지원이면 copyText를 클립보드에 복사
// 클립보드 복사. 실제로 복사됐으면 true (clipboard API가 막힌 인앱 브라우저는 예전 방식으로 재시도)
async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { /* 아래 방식으로 재시도 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return !!ok;
  } catch (e) {
    return false;
  }
}

async function shareOrCopy(data, textToCopy) {
  if (navigator.share) {
    try {
      await navigator.share(data);
      return 'shared';
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled';
      // 그 외 실패는 복사로 대체
    }
  }
  return (await copyText(textToCopy)) ? 'copied' : 'failed';
}

async function shareOrderWithToast(s, showToast) {
  const text = buildShareText(s);
  const url = PAGE_URL();
  const r = await shareOrCopy({ title: '제주 성전 귤 주문', text, url }, text + '\n\n주문 페이지: ' + url);
  if (r === 'copied') showToast('주문 내용을 복사했어요. 카톡에 붙여넣어 주세요');
  else if (r === 'failed') showToast('공유를 지원하지 않는 환경이에요');
}

// 첫 화면 "주문 페이지 공유": 주문 링크만 공유
async function sharePageWithToast(showToast) {
  const url = PAGE_URL();
  const text = '🍊 제주 성전 귤 주문 페이지예요.';
  const r = await shareOrCopy({ title: '제주 성전 귤 주문', text, url }, text + '\n' + url);
  if (r === 'copied') showToast('주문 링크를 복사했어요. 카톡에 붙여넣어 주세요');
  else if (r === 'failed') showToast('공유를 지원하지 않는 환경이에요');
}

// ---------- 주문내역 이미지 저장 ----------
// html2canvas는 저장 버튼을 누를 때만 불러온다.
let html2canvasP = null;
function loadHtml2canvas() {
  if (window.html2canvas) return Promise.resolve(window.html2canvas);
  if (!html2canvasP) {
    html2canvasP = new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
      sc.integrity = 'sha384-ZZ1pncU3bQe8y31yfZdMFdSpttDoPmOZg2wguVK9almUodir1PghgT0eY7Mrty8H';
      sc.crossOrigin = 'anonymous';
      sc.onload = () => resolve(window.html2canvas);
      sc.onerror = () => { html2canvasP = null; reject(new Error('html2canvas load failed')); };
      document.head.appendChild(sc);
    });
  }
  return html2canvasP;
}

const isKakaoInApp = () => /KAKAOTALK/i.test(navigator.userAgent);

// iPadOS 사파리는 맥으로 표시되므로 터치 지원 여부로 구분
const isIOS = () =>
  /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

// 주문 카드 → 이미지. 반환 { url, file } 또는 null
async function makeOrderCardImage(el) {
  let canvas;
  try {
    const h2c = await loadHtml2canvas();
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    canvas = await h2c(el, {
      backgroundColor: '#FAF6EF', scale: 2, useCORS: true, logging: false,
      windowWidth: el.scrollWidth, windowHeight: el.scrollHeight,
    });
  } catch (e) {
    console.error('[MandarinOrder] 이미지 생성 실패', e);
    return null;
  }
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  const name = `귤주문_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.png`;
  const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
  return {
    url: canvas.toDataURL('image/png'),
    file: blob ? new File([blob], name, { type: 'image/png' }) : null,
    name,
  };
}

const canShareFile = (file) => !!(file && navigator.canShare && navigator.canShare({ files: [file] }));

async function shareFile(file) {
  try {
    await navigator.share({ files: [file], title: '귤 주문내역' });
    return 'shared';
  } catch (e) {
    return (e && e.name === 'AbortError') ? 'cancelled' : 'failed';
  }
}

// 저장. 반환 'downloaded' | 'shared' | 'cancelled' | 'press'
//  - 카톡 인앱: 다운로드가 막혀 있어 길게 눌러 저장 안내(press)
//  - 아이폰: 사진 앱 저장은 공유창의 "이미지 저장"으로만 가능
//  - 그 외(안드로이드·PC): 파일 다운로드
async function saveCardImage(img) {
  if (isKakaoInApp()) return 'press';
  if (isIOS() && canShareFile(img.file)) {
    const r = await shareFile(img.file);
    return r === 'failed' ? 'press' : r;
  }
  try {
    const a = document.createElement('a');
    a.href = img.url; a.download = img.name;
    document.body.appendChild(a); a.click(); a.remove();
    return 'downloaded';
  } catch (e) {
    return 'press';
  }
}

// 주문 1건마다 한 번 만들어 재시도 때도 같은 값을 보낸다 → 서버가 중복 저장을 막음
function newOrderId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  const r = () => Math.random().toString(16).slice(2, 10);
  return `${Date.now().toString(16)}-${r()}-${r()}`;
}

// state.orderId 를 함께 받는다 (없으면 중복 방지 없이 전송 — 옛 Apps Script와도 호환)
async function submitOrderToSheet(state, variant) {
  const endpoint = window.SHEET_ENDPOINT;
  const lines = [];
  if (state.qty.kg10 > 0) {
    lines.push({
      product: '10KG', qty: state.qty.kg10,
      unit_price: PRODUCTS.kg10.price,
      subtotal: state.qty.kg10 * PRODUCTS.kg10.price,
    });
  }
  if (state.qty.kg5 > 0) {
    lines.push({
      product: '5KG', qty: state.qty.kg5,
      unit_price: PRODUCTS.kg5.price,
      subtotal: state.qty.kg5 * PRODUCTS.kg5.price,
    });
  }
  const payload = {
    variant,
    order_id: state.orderId || undefined,
    timestamp: new Date().toISOString(),
    lines,
    qty_5kg: state.qty.kg5,
    qty_10kg: state.qty.kg10,
    total_amount: state.total,
    orderer_name: state.orderer.name,
    orderer_phone: state.orderer.phone,
    // 주문자 주소는 더 이상 받지 않는다. 배포된 Code.gs가 본인 수령일 때
    // orderer_addr를 배송지로 쓰므로, 그 경우에만 받는 곳 주소를 같이 넣어 호환 유지.
    // 주소는 "도로명, 상세 (참고항목)" 한 줄로 완성해서 addr에 넣고 detail은 비움.
    // 배포된 Code.gs가 addr + ' ' + detail 로 합치기 때문 (재배포 없이 순서 유지)
    orderer_zip: state.selfReceive ? state.receiver.zip : '',
    orderer_addr: state.selfReceive ? fullAddress(state.receiver) : '',
    orderer_detail: '',
    self_receive: state.selfReceive,
    receiver_name: state.selfReceive ? state.orderer.name : state.receiver.name,
    receiver_phone: state.selfReceive ? state.orderer.phone : state.receiver.phone,
    receiver_zip: state.receiver.zip,
    receiver_addr: fullAddress(state.receiver),
    receiver_detail: '',
    depositor: state.depositor,
  };
  if (!endpoint) {
    console.log('[MandarinOrder] SHEET_ENDPOINT 미설정 — 데모 모드 (페이로드만 출력)', payload);
    return { ok: true, demo: true };
  }
  try {
    // text/plain 으로 보내 CORS preflight 회피 (Apps Script 표준 패턴)
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    // 서버가 저장을 확인해 준 경우({ok:true} JSON)만 성공. 그 외(빈 응답·HTML 오류 페이지 등)는
    // 실패로 보고 다시 누르게 한다 — order_id 덕분에 이미 저장됐어도 중복 저장되지 않음.
    let data = null;
    try { data = await res.json(); } catch (e) { throw new Error('응답을 확인하지 못함'); }
    if (!data || data.ok !== true) return { ok: false, error: (data && data.error) || '저장 확인 실패' };
    return { ok: true, duplicate: !!data.duplicate };
  } catch (e) {
    console.error('[MandarinOrder] 주문 전송 실패', e);
    return { ok: false, error: String(e) };
  }
}

Object.assign(window, {
  PRODUCTS, formatPhone, formatWon, useCountUp, useOrderState,
  AddressModal, Toast, StatusBar, PhoneFrame, Stepper, AnimatedWon,
  IconCopy, IconSearch, IconCheck, submitOrderToSheet, newOrderId, fullAddress, copyText, isValidPhone, phoneProblem, shareOrderWithToast, sharePageWithToast, makeOrderCardImage, saveCardImage,
});
