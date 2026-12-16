/* Variant A — 따뜻한 자연주의 표준 */
const { useState: useStateA, useEffect: useEffectA, useRef: useRefA } = React;

// 주문 페이지 맨 아래에 작게 표시되는 버전 = 배포 날짜. 배포할 때마다 바꾼다.
// 같은 날 여러 번 배포하면 뒤에 -2, -3 을 붙인다.
const APP_VERSION = '2026.12.17-2';

// 페이지 하단 연락처 (기업 홈페이지 푸터처럼 작게)
function SiteFooterA({ showVersion = false }) {
  return (
    <footer className="site-footer">
      <div>제주 성전 농장</div>
      <div>문의 010-7315-0756</div>
      {showVersion && <div className="site-version">v{APP_VERSION}</div>}
    </footer>
  );
}

// 전화번호 입력칸. 번호가 틀리면 칸 바로 아래에 이유를 계속 보여준다
// (화면 아래 토스트는 잠깐 떴다 사라지고 키보드에 가려져서 놓치기 쉬움).
// 입력 도중에는 조용히 있고, 칸을 한 번 벗어난 뒤부터 표시.
function PhoneFieldA({ field, value, onChange }) {
  const [left, setLeft] = useStateA(false);
  const problem = left ? window.phoneProblem(value) : '';
  return (
    <>
      <input data-field={field} className={`input ${problem ? 'has-error' : ''}`} type="tel" inputMode="tel"
        placeholder="010-0000-0000" value={value} aria-invalid={!!problem}
        onChange={e => onChange(formatPhone(e.target.value))} onBlur={() => setLeft(true)} />
      {problem && <div className="field-error" role="alert">{problem}</div>}
    </>
  );
}

// 송금 앱(토스 등)이 클립보드에서 은행·계좌를 알아보도록 은행명과 금액을 같이 복사
// 실제로 복사됐을 때만 '복사했어요' (실패하면 예전 클립보드 내용이 송금 앱에 들어갈 수 있어서)
async function copyAccountA(total, showToast) {
  const text = total > 0
    ? `농협 352-1850-9917-13 ${formatWon(total)}원`
    : '농협 352-1850-9917-13';
  const ok = await window.copyText(text);
  if (!ok) { showToast('복사가 안 됐어요. 계좌번호를 직접 적어 주세요'); return; }
  showToast(total > 0 ? '계좌번호와 금액을 복사했어요' : '계좌번호가 복사됐어요');
}

function VariantA() {
  const s = window.useOrderState();
  const [addrOpen, setAddrOpen] = useStateA(false);
  const [addrTarget, setAddrTarget] = useStateA('orderer');
  const [toastMsg, setToastMsg] = useStateA('');
  const [toastShow, setToastShow] = useStateA(false);
  const [success, setSuccess] = useStateA(false);
  const [submitting, setSubmitting] = useStateA(false);
  const orderRef = useRefA({ id: null, sig: '' });   // 재시도 때 같은 주문 ID를 쓰기 위한 기억
  const [successSnap, setSuccessSnap] = useStateA(null);  // 접수된 주문 내용 (완료 화면용)
  // 가상 키보드가 떠 있는 동안 하단 버튼을 숨겨 입력칸을 가리지 않게.
  // 아이폰은 키보드를 내려도 포커스가 남는 경우가 있어서 포커스만으로 판단하지 않고
  // visualViewport 높이로 키보드가 실제로 떠 있는지 함께 본다.
  const [focused, setFocused] = useStateA(false);
  const [kbOpen, setKbOpen] = useStateA(false);
  const isTextField = (el) => el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && !el.readOnly;
  const onFieldFocus = (e) => { if (isTextField(e.target)) setFocused(true); };
  const onFieldBlur = (e) => {
    if (!isTextField(e.target)) return;
    setFocused(false);
    // 다른 입력칸으로 옮겨간 게 아니면, 키보드가 밀어 올린 화면을 원위치
    setTimeout(() => { if (!isTextField(document.activeElement)) window.scrollTo(0, 0); }, 100);
  };
  useEffectA(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let maxH = vv.height;
    const onResize = () => {
      maxH = Math.max(maxH, vv.height);
      const open = vv.height < maxH - 120;   // 키보드는 보통 200px 이상
      setKbOpen(open);
      if (!open) window.scrollTo(0, 0);      // 키보드가 내려가면 밀려 올라간 화면 복구
    };
    const onRotate = () => { maxH = 0; setTimeout(onResize, 300); };
    vv.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onRotate);
    return () => {
      vv.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onRotate);
    };
  }, []);
  // visualViewport가 없는 오래된 브라우저는 포커스만으로 판단
  const typing = focused && (window.visualViewport ? kbOpen : true);
  const toastT = useRefA();

  const showToast = (m) => {
    setToastMsg(m); setToastShow(true);
    clearTimeout(toastT.current);
    toastT.current = setTimeout(() => setToastShow(false), 1800);
  };

  const onCopyAccount = () => copyAccountA(s.total, showToast);

  const onPickAddr = (a) => {
    if (addrTarget === 'orderer') {
      s.setOrderer(o => ({ ...o, zip: a.zip, addr: a.main }));
    } else {
      s.setReceiver(r => ({ ...r, zip: a.zip, addr: a.main, extra: a.extra || '', isRoad: a.isRoad }));
    }
    setAddrOpen(false);
  };
  const openAddr = (target) => { setAddrTarget(target); setAddrOpen(true); };

  // 상품 사진 크게 보기 { src, alt }
  const [zoom, setZoom] = useStateA(null);
  // '성전귤?' 설명 창
  const [aboutOpen, setAboutOpen] = useStateA(false);

  // 상세 주소가 비어 있으면 바로 보내지 않고 확인 팝업
  const [confirmNoDetail, setConfirmNoDetail] = useStateA(false);
  const detailRef = useRefA();

  // 화면 안 특정 요소로 이동 (부드러운 스크롤은 키보드가 올라올 때 어긋날 수 있어 즉시 이동)
  //  - at: 'third' 화면 위 1/3 지점 / 'top' 화면 맨 위
  const scrollToEl = (el, { at = 'third', focus = false } = {}) => {
    if (!el) return;
    const body = el.closest('.screen-body');
    if (body) {
      const prev = body.style.scrollBehavior;
      body.style.scrollBehavior = 'auto';
      const top = el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
      body.scrollTop = Math.max(0, at === 'top' ? top - 8 : top - body.clientHeight / 3);
      body.style.scrollBehavior = prev;
    }
    if (focus) el.focus({ preventScroll: true });
    else {
      // 입력칸이 아닌 곳(주소 검색 버튼·동의)으로 갈 땐 이전 칸 커서를 빼서 키보드를 내리고
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      // 어디로 왔는지 보이게 주황 테두리를 잠깐 깜빡임
      if (at !== 'top') {
        el.classList.remove('jump-highlight');
        void el.offsetWidth;  // 연달아 눌러도 애니메이션이 다시 시작되도록
        el.classList.add('jump-highlight');
        clearTimeout(el._jumpT);
        el._jumpT = setTimeout(() => el.classList.remove('jump-highlight'), 2400);
      }
    }
  };
  const fieldEl = (name) => document.querySelector(`.v-a [data-field="${name}"]`);

  // 비어 있는 칸 중 화면에서 가장 위에 있는 것 (페이지 순서대로 검사)
  const phoneMsg = (who, v) => v.trim()
    ? `${who} 연락처를 확인해 주세요`
    : `${who} 연락처를 입력해 주세요`;
  const firstMissing = () => {
    if (s.orderer.name.trim().length < 2) return { field: 'orderer-name', focus: true, msg: '주문하시는 분 이름을 입력해 주세요' };
    if (!window.isValidPhone(s.orderer.phone)) return { field: 'orderer-phone', focus: true, msg: phoneMsg('주문하시는 분', s.orderer.phone) };
    if (!s.receiver.zip) return { field: 'addr-search', focus: false, msg: '주소 검색 버튼을 눌러 주소를 찾아 주세요' };
    if (!s.selfReceive) {
      if (s.receiver.name.trim().length < 2) return { field: 'receiver-name', focus: true, msg: '받는 분 이름을 입력해 주세요' };
      if (!window.isValidPhone(s.receiver.phone)) return { field: 'receiver-phone', focus: true, msg: phoneMsg('받는 분', s.receiver.phone) };
    }
    if (s.depositor.trim().length < 2) return { field: 'depositor', focus: true, msg: '입금자명을 입력해 주세요' };
    if (!s.agreed) return { field: 'consent', focus: false, msg: '개인정보 수집 · 이용에 동의해 주세요' };
    return null;
  };

  const onSubmit = () => {
    if (submitting) return;
    // 상품을 안 골랐으면 '주문 정보' 제목이 맨 위에 오게
    if (s.totalCount === 0) {
      scrollToEl(document.querySelector('.v-a .form-head'), { at: 'top' });
      return;
    }
    // 빠진 정보가 있으면 그 칸으로
    if (!s.isValid) {
      const miss = firstMissing();
      if (miss) {
        scrollToEl(fieldEl(miss.field), { focus: miss.focus });
        showToast(miss.msg);
      }
      return;
    }
    if (!s.receiver.detail.trim()) { setConfirmNoDetail(true); return; }
    doSubmit();
  };

  const onGoEditDetail = () => {
    setConfirmNoDetail(false);
    scrollToEl(detailRef.current, { focus: true });
  };

  const onConfirmSubmit = () => { setConfirmNoDetail(false); doSubmit(); };

  const doSubmit = async () => {
    if (submitting) return;
    // 누른 순간의 주문 내용을 고정 (보내는 사이 입력이 바뀌어도 시트·완료 화면이 같은 내용)
    const snap = {
      qty: { ...s.qty }, total: s.total, totalCount: s.totalCount,
      orderer: { ...s.orderer }, receiver: { ...s.receiver },
      selfReceive: s.selfReceive, depositor: s.depositor,
    };
    // 같은 내용으로 다시 누르면 같은 주문 ID (서버가 중복 저장을 막음),
    // 내용을 고쳐서 누르면 새 주문 ID (고친 내용이 '이미 저장됨'으로 묻히지 않게)
    const sig = JSON.stringify(snap);
    if (!orderRef.current.id || orderRef.current.sig !== sig) {
      orderRef.current = { id: window.newOrderId(), sig };
    }
    setSubmitting(true);
    const r = await window.submitOrderToSheet({ ...snap, orderId: orderRef.current.id }, 'A');
    setSubmitting(false);
    if (r.ok) { setSuccessSnap(snap); setSuccess(true); }
    else showToast('주문 접수를 확인하지 못했어요. 다시 눌러 주세요 (두 번 접수되지 않아요)');
  };

  // 추가 주문: 주문하신 분·입금자명·동의는 그대로 두고 상품과 받는 곳은 비움.
  // 추가 주문은 보통 다른 곳으로 보내는 경우라 '본인이 받아요'도 해제.
  const onAddOrder = () => {
    orderRef.current = { id: null, sig: '' };   // 새 주문 ID
    setSuccessSnap(null);
    s.setQty({ kg10: 0, kg5: 0 });
    s.setSelfReceive(false);
    s.setReceiver({ name: '', zip: '', addr: '', extra: '', detail: '', phone: '' });
    setSuccess(false);
    // 완료 직전엔 맨 아래(주문 버튼)에 있으니 상품 고르는 곳으로 올림
    setTimeout(() => {
      scrollToEl(document.querySelector('.v-a .form-head'), { at: 'top' });
      showToast('주문자 정보를 채워 두었어요. 상품과 받는 분을 입력해 주세요');
    }, 50);
  };

  return (
    <div className="v-a" style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}>
      <window.StatusBar />

      <div className="screen-body" onFocus={onFieldFocus} onBlur={onFieldBlur}>
        {/* HERO */}
        <section className="hero-a">
          <span className="leaf-chip">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M17 8C8 10 5.9 16.17 3.82 21.34l1.89.66C8 15 14 13 17 13h2V8h-2z"/></svg>
            제주 성전 농장
          </span>
          <h1>2026 제주 성전 <span className="orange">귤</span> 주문</h1>
          <p className="sub"><b>첫 발송</b> 2026.12.14</p>
          <div className="hero-photo">
            <img className="hero-photo-img" src="img/farm.jpg" alt="제주 성전 농장 귤밭" />
            <span className="cap">제주 성전 농장</span>
          </div>
          <div className="hero-actions">
            <button type="button" className="share-page-btn" onClick={() => setAboutOpen(true)}>
              🍊 성전귤?
            </button>
            <button className="share-page-btn" aria-label="주문 페이지 공유하기" onClick={() => window.sharePageWithToast(showToast)}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>
              공유하기
            </button>
            <button type="button" className="share-page-btn font-btn"
              onClick={() => window.dispatchEvent(new Event('toggle-bigfont'))}>
              <span className="dot" />큰 글씨
            </button>
          </div>
        </section>

        {/* 주문 입력 영역 제목 */}
        <div className="form-head">
          <h2>주문 정보</h2>
        </div>

        {/* 상품 선택 */}
        <section className="section-a section-first">
          <div className="num"><span className="num-dot">1</span>상품 종류 및 수량</div>
          <h2>상품을 선택해 주세요</h2>
          <p className="section-desc">버튼을 눌러 수량을 정해주세요. 여러 박스를 같이 주문할 수 있어요.</p>

          <div className={`prod ${s.qty.kg5 > 0 ? 'has' : ''}`} onClick={() => s.qty.kg5 === 0 && s.bump('kg5', 1)}>
            <div className="prod-top">
              <button type="button" className="prod-img b5 zoomable" aria-label="5kg 선물용 사진 크게 보기"
                onClick={(e) => { e.stopPropagation(); setZoom({ src: 'img/5kg-large.jpg', alt: '5kg 선물용 귤 상자' }); }}>
                <img src="img/5kg.jpg" alt="5kg 선물용 귤 상자" />
              </button>
              <div className="prod-meta">
                <div className="prod-title">
                  <strong>5kg 선물용</strong>
                  <span className="chip">선물 추천</span>
                </div>
                <p className="prod-desc">30~35개 · 균일 사이즈<br/>안전한 스티로폼 포장</p>
                <div className="prod-price">25,000<span className="won">원</span></div>
              </div>
            </div>
            <Stepper count={s.qty.kg5} onDec={() => s.bump('kg5', -1)} onInc={() => s.bump('kg5', 1)} />
          </div>

          <div className={`prod ${s.qty.kg10 > 0 ? 'has' : ''}`} onClick={() => s.qty.kg10 === 0 && s.bump('kg10', 1)}>
            <div className="prod-top">
              <button type="button" className="prod-img zoomable" aria-label="10kg 일반 사진 크게 보기"
                onClick={(e) => { e.stopPropagation(); setZoom({ src: 'img/10kg-large.jpg', alt: '10kg 일반 귤 상자' }); }}>
                <img src="img/10kg.jpg" alt="10kg 일반 귤 상자" />
              </button>
              <div className="prod-meta">
                <div className="prod-title">
                  <strong>10kg 일반</strong>
                  <span className="chip" style={{ background: 'rgba(245,146,62,.14)', color: 'var(--orange-deep)' }}>실속형</span>
                </div>
                <p className="prod-desc">150~190개<br/>박스 가득 달콤함이 가득</p>
                <div className="prod-price">{formatWon(PRODUCTS.kg10.price)}<span className="won">원</span></div>
              </div>
            </div>
            <Stepper count={s.qty.kg10} onDec={() => s.bump('kg10', -1)} onInc={() => s.bump('kg10', 1)} />
          </div>
        </section>

        {/* 실시간 총액 (sticky) */}
        <div className="section-a" style={{ paddingTop: 12 }}>
          <div className="total-sticky">
            <div className={`total-box ${s.totalCount === 0 ? 'empty' : ''}`}>
              {s.totalCount === 0 ? (
                <div className="total-breakdown empty">상품을 선택해 주세요</div>
              ) : (
                <div className="total-breakdown">
                  <div style={{ fontSize: 11, color: 'var(--leaf-deep)', fontWeight: 700, marginBottom: 2 }}>실시간 총액</div>
                  <b>{s.breakdown}</b>
                </div>
              )}
              {s.totalCount === 0 ? (
                <div className="total-sum" style={{ color: '#B8B0A0' }}>0<span className="won">원</span></div>
              ) : (
                <AnimatedWon value={s.total} className="total-sum" />
              )}
            </div>
          </div>
        </div>

        {/* 주문자 정보 */}
        <section className="section-a">
          <div className="num"><span className="num-dot">2</span>주문자 정보</div>
          <h2>누가 주문하시나요?</h2>
          <div style={{ marginBottom: 14 }}>
            <label className="field-label">이름 <span className="req">*</span></label>
            <input data-field="orderer-name" className="input" placeholder="홍길동" value={s.orderer.name}
              onChange={e => s.setOrderer(o => ({ ...o, name: e.target.value }))} />
          </div>
          <div>
            <label className="field-label">연락처 <span className="req">*</span></label>
            <PhoneFieldA field="orderer-phone" value={s.orderer.phone}
              onChange={phone => s.setOrderer(o => ({ ...o, phone }))} />
          </div>
        </section>

        {/* 받는 사람 */}
        <section className="section-a">
          <div className="num"><span className="num-dot">3</span>받는 사람</div>
          <h2>어디로 보내드릴까요?</h2>
          <div className="toggle-row">
            <div>
              <div className="label">본인이 받아요</div>
              <div className="sub">주문자와 이름·연락처 동일</div>
            </div>
            <div className={`switch ${s.selfReceive ? 'on' : ''}`} onClick={() => s.setSelfReceive(v => !v)} role="switch" aria-checked={s.selfReceive} />
          </div>

          <div style={{ display: 'grid', gap: 14 }}>
            <div>
              <label className="field-label">우편번호 <span className="req">*</span></label>
              <div className="row-2">
                <button data-field="addr-search" className="addr-btn" onClick={() => openAddr('receiver')}>
                  <IconSearch /> 검색
                </button>
                <input className="input" placeholder="00000" readOnly value={s.receiver.zip} />
              </div>
            </div>
            <div>
              <label className="field-label">기본 주소</label>
              <input className="input" placeholder="주소 검색 후 자동 입력돼요" readOnly value={(s.receiver.addr || '') + (s.receiver.extra || '')} />
            </div>
            <div>
              <label className="field-label">상세 주소</label>
              <input ref={detailRef} className="input" placeholder="동/호수 등" value={s.receiver.detail}
                onChange={e => s.setReceiver(r => ({ ...r, detail: e.target.value }))} />
            </div>
            {!s.selfReceive && (
              <div style={{ animation: 'fadeIn .2s ease' }}>
                <label className="field-label">받는 분 이름 <span className="req">*</span></label>
                <input data-field="receiver-name" className="input" placeholder="김제주" value={s.receiver.name}
                  onChange={e => s.setReceiver(r => ({ ...r, name: e.target.value }))} />
              </div>
            )}
            {!s.selfReceive && (
              <div style={{ animation: 'fadeIn .2s ease' }}>
                <label className="field-label">받는 분 연락처 <span className="req">*</span></label>
                <PhoneFieldA field="receiver-phone" value={s.receiver.phone}
                  onChange={phone => s.setReceiver(r => ({ ...r, phone }))} />
              </div>
            )}
          </div>
        </section>

        {/* 입금 안내 */}
        <section className="section-a">
          <div className="num"><span className="num-dot">4</span>입금 안내</div>
          <h2>아래 계좌로 입금해 주세요</h2>
          <div className="bank-card">
            <div className="lbl">농협은행</div>
            <div className="num">352-1850-9917-13</div>
            <div className="owner">예금주 김용호 · 제주 성전 농장</div>
            <button className="copy-btn" onClick={onCopyAccount} aria-label="계좌번호 복사">
              <IconCopy />
            </button>
          </div>
          <div style={{ marginTop: 16 }}>
            <label className="field-label">입금자명 <span className="req">*</span></label>
            <input data-field="depositor" className="input" placeholder="입금 시 표시될 이름" value={s.depositor}
              onChange={e => s.setDepositor(e.target.value)} />
            <p style={{ fontSize: 12, color: '#8B8578', margin: '8px 0 0', lineHeight: 1.6 }}>
              · 주문자명과 다를 경우 확인이 어려워요.<br/>
              · 입금 확인 후 발송됩니다.
            </p>
          </div>
        </section>

        {/* 동의 */}
        <section className="section-a" style={{ paddingBottom: 120 }}>
          <div data-field="consent" className={`consent ${s.agreed ? 'on' : ''}`} onClick={() => s.setAgreed(v => !v)}>
            <div className="check">
              {s.agreed && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3"><path d="M20 6L9 17l-5-5"/></svg>}
            </div>
            <div className="txt">
              <b>개인정보 수집 · 이용에 동의합니다.</b>
              <ul className="consent-list">
                <li>배송, 환불, 기타 문의 응대와 다음 출하 안내를 위해 주문자와 받는 분의 이름, 연락처, 주소를 수집합니다.</li>
                <li>동의 후 3년이 지나면 파기합니다.</li>
              </ul>
            </div>
          </div>
          <SiteFooterA showVersion />
        </section>
      </div>

      {/* 하단 고정 CTA */}
      <div className="cta-dock" style={typing ? { display: 'none' } : undefined}>
        {/* 미완성 상태에서도 눌러서 빠진 칸으로 이동하도록 disabled 대신 회색 모양만 */}
        <button className={`cta ${!s.isValid ? 'is-incomplete' : ''}`} disabled={submitting} onClick={onSubmit}>
          {submitting ? '주문을 보내는 중…'
            : s.totalCount === 0 ? '상품을 선택해 주세요'
            : !s.isValid ? '정보를 모두 입력해 주세요'
            : `${formatWon(s.total)}원 · 주문 완료하기`}
        </button>
      </div>

      <window.AddressModal open={addrOpen} onClose={() => setAddrOpen(false)} onPick={onPickAddr} />
      <Toast message={toastMsg} show={toastShow} />

      {/* 주문 보내는 동안 화면 잠금 (입력·수량 변경 막기) */}
      {submitting && (
        <div className="submit-lock" role="status" aria-live="polite">
          <div className="submit-lock-box">
            <div className="submit-spinner" />
            주문을 보내는 중이에요…
          </div>
        </div>
      )}

      {aboutOpen && (
        <div className="confirm-scrim" role="dialog" aria-modal="true" aria-label="성전귤이란?" onClick={() => setAboutOpen(false)}>
          <div className="confirm-box about-box" onClick={e => e.stopPropagation()}>
            <h3>🍊 성전귤이란?</h3>
            <p className="about-lead">늦게 익어 더욱 특별한 제주 감귤!</p>
            <p>성전귤은 일반 조생귤보다 늦게 익는 보통온주 계열의 감귤 품종입니다.</p>
            <h4>성전귤만의 특별한 매력</h4>
            <ul className="about-list">
              <li><b>풍부한 달콤함</b>신맛은 비교적 적고 단맛이 돋보이는 귤</li>
              <li><b>얇고 부드러운 껍질</b>껍질을 벗기기 편하고 과육이 부드러운 귤</li>
              <li><b>흔하지 않은 품종</b>익숙한 조생귤과는 또 다른 매력을 지닌 귤</li>
            </ul>
            <button type="button" className="cta" onClick={() => setAboutOpen(false)}>닫기</button>
          </div>
        </div>
      )}

      {zoom && (
        <div className="zoom-scrim" role="dialog" aria-modal="true" aria-label={zoom.alt} onClick={() => setZoom(null)}>
          <img src={zoom.src} alt={zoom.alt} />
          <button type="button" className="zoom-close" aria-label="닫기" onClick={() => setZoom(null)}>×</button>
        </div>
      )}

      {confirmNoDetail && (
        <div className="confirm-scrim" role="dialog" aria-modal="true">
          <div className="confirm-box">
            <h3>상세 주소가 비어 있어요</h3>
            <p>아래 주소로 보내드려도 될지 확인해 주세요.</p>
            <div className="confirm-addr">[{s.receiver.zip}] {window.fullAddress(s.receiver)}</div>
            <div className="confirm-actions">
              <button className="cta" onClick={onConfirmSubmit}>주문 완료하기</button>
              <button className="secondary-btn" onClick={onGoEditDetail}>수정하러 가기</button>
            </div>
          </div>
        </div>
      )}

      {success && (
        <SuccessScreenA state={successSnap || s} onAddOrder={onAddOrder} showToast={showToast} />
      )}
    </div>
  );
}

function SuccessScreenA({ state: s, onAddOrder, showToast }) {
  const onCopy = () => copyAccountA(s.total, showToast);
  const cardRef = useRefA();
  const [saving, setSaving] = useStateA(false);
  const [pressSaveUrl, setPressSaveUrl] = useStateA('');  // 다운로드가 막힌 환경: 길게 눌러 저장

  // 이미지를 만들어 바로 저장 (아이폰은 공유창의 "이미지 저장")
  const onSave = async () => {
    if (saving) return;
    setSaving(true);
    const img = await window.makeOrderCardImage(cardRef.current);
    if (!img) {
      setSaving(false);
      showToast('이미지를 만들지 못했어요. 화면을 캡처해 주세요');
      return;
    }
    const r = await window.saveCardImage(img);
    setSaving(false);
    if (r === 'downloaded') showToast('주문내역 이미지를 저장했어요');
    else if (r === 'press') setPressSaveUrl(img.url);
  };

  return (
    <div className="success-screen show">
      <window.StatusBar />
      <div className="success-inner">
       {/* 이 영역이 그대로 저장 이미지가 됨 (data-html2canvas-ignore 요소는 제외) */}
       <div ref={cardRef} className="order-card">
        <div className="check-circle"><IconCheck /></div>
        <h2>주문이 접수됐어요</h2>
        <p className="sub">입금 확인 후<br/>주문하신 주소로 발송해드립니다.</p>

        <div className="summary">
          <h4>주문 내역</h4>
          {s.qty.kg5 > 0 && <div className="row"><span className="k">5kg 선물용</span><span className="v">{s.qty.kg5}박스 · {formatWon(s.qty.kg5 * 25000)}원</span></div>}
          {s.qty.kg10 > 0 && <div className="row"><span className="k">10kg 일반</span><span className="v">{s.qty.kg10}박스 · {formatWon(s.qty.kg10 * PRODUCTS.kg10.price)}원</span></div>}
          <div className="row total"><span className="k">총 결제금액</span><span className="v">{formatWon(s.total)}원</span></div>
        </div>

        <div className="summary">
          <h4>받는 곳</h4>
          <div className="row"><span className="k">받는 분</span><span className="v">{s.selfReceive ? s.orderer.name : s.receiver.name}</span></div>
          <div className="row"><span className="k">연락처</span><span className="v">{s.selfReceive ? s.orderer.phone : s.receiver.phone}</span></div>
          <div className="row"><span className="k">주소</span><span className="v" style={{ maxWidth: '60%' }}>{`[${s.receiver.zip}] ${window.fullAddress(s.receiver)}`}</span></div>
        </div>

        <div className="summary" style={{ background: 'rgba(245,146,62,.08)', borderColor: 'rgba(245,146,62,.3)' }}>
          <h4 style={{ color: 'var(--orange-deep)' }}>입금 계좌</h4>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--ink)', marginBottom: 2 }}>농협 352-1850-9917-13</div>
          <div style={{ fontSize: 13, color: '#6B6355', marginBottom: 10 }}>예금주 김용호 · 입금자명 <b>{s.depositor}</b></div>
          <button className="cta" style={{ height: 52 }} onClick={onCopy} data-html2canvas-ignore="true">
            <IconCopy style={{ width: 18, height: 18, stroke: 'white' }} /> 계좌번호 복사하기
          </button>
        </div>
        <SiteFooterA />
       </div>

        <div className="cta-row">
          <button className="secondary-btn" onClick={onAddOrder}>추가 주문하기</button>
          <button className="cta" onClick={onSave} disabled={saving}>{saving ? '저장 중…' : '주문내역 저장하기'}</button>
        </div>
      </div>

      {pressSaveUrl && (
        <div className="press-save" onClick={() => setPressSaveUrl('')}>
          <p>이미지를 <b>길게 눌러</b> 저장해 주세요.</p>
          <img src={pressSaveUrl} alt="주문내역" onClick={e => e.stopPropagation()} />
          <button className="press-save-close" onClick={() => setPressSaveUrl('')}>닫기</button>
        </div>
      )}
    </div>
  );
}

window.VariantA = VariantA;
