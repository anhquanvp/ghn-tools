// ==UserScript==
// @name         GHN KTC - Nhả mã & Thất lạc kiện (+ Camera)
// @author       Phan Văn Quân - TNT
// @namespace    ghn.tnt.phanvanquan
// @version      4.7.0
// @description  [v4: tự tạo ĐÁNH DẤU camera đóng/xuất kiện & điền link đánh dấu vào phiếu] Quét kiện: (1) Kiện KẾT THÚC còn đơn chưa rã => NHẢ MÃ; (2) Kiện xuất ≥ N ngày chưa nhận/chưa rã => THẤT LẠC KIỆN. Giao diện kính mờ đồng bộ với "Backlog LC & quá hạn", gắn vào menu trái của nhanh.ghn.vn. Mỗi kiện 1 thẻ: thời gian đóng/xuất kiện + nút mở camera (thời điểm - 30s).
// @match        https://nhanh.ghn.vn/*
// @match        https://noibo.ghn.vn/ghn-ticket/*
// @run-at       document-start
// @grant        none
// @homepageURL  https://github.com/anhquanvp/ghn-tools
// @updateURL    https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-nha-ma-that-lac.user.js
// @downloadURL  https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-nha-ma-that-lac.user.js
// ==/UserScript==

(function () {
  'use strict';
  // Chống chạy 2 lần trên cùng trang (VD: cài trùng script trong Tampermonkey)
  if (window.__tmnmLoaded) return;
  // Phiên bản đang chạy: ưu tiên GM_info (Tampermonkey luôn cung cấp), dự phòng hằng số
  const VERSION = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '4.7.0';
  window.__tmnmLoaded = VERSION;

  /* =====================================================================
   * 1. CẤU HÌNH
   * ===================================================================== */
  const CFG = {
    KTC_BASE: '/ktc-van-tai/',
    // Module service của chính app KTC => dùng lại phiên đăng nhập sẵn có,
    // script KHÔNG tự đọc hay xử lý token.
    SERVICE_PATH: '/ktc-van-tai/static/js/service/package.js',
    OPEN_HASH: '#tmnm',            // mở thẳng giao diện khi URL có hash này
    PAGE_SIZE: 50,                 // số kiện mỗi lần gọi search
    CONCURRENCY: 5,                // số kiện lấy danh sách đơn song song
    LOST_DAYS_DEFAULT: 3,          // ngưỡng thất lạc (ngày kể từ lúc xuất)
    CAM_OFFSET_SEC: 30,            // camera bắt đầu sớm hơn sự kiện 30s
    CAM_WINDOW_MIN_DEFAULT: 10,    // độ dài playback (phút)
    CAM_STORE_KEY: 'tm_ghn_cam_cfg_v1',
    PREF_KEY: 'tm_ghn_nm_pref_v2',
    CAM_DEFAULT: { // kho khác: nhập trong ⚙️ Camera, lưu theo mã kho
      '22392000': { vrId: '68d100c9dd42e38c34502fda', camPack: '2', camShip: '2' },
    },
    MENU_LABEL: 'Nhả mã & Thất lạc kiện', // chữ thuần như menu gốc (không icon/màu riêng)
    // Bộ nhớ đệm chi tiết kiện (đơn trong kiện + lịch sử chuyến):
    // chỉ gọi lại API khi lastUpdatedTime của kiện thay đổi.
    CACHE_KEY: 'tm_ghn_nm_cache_v2', // v2: kèm chi tiết tài xế (bản v1 thiếu => tải lại 1 lần)
    CACHE_TTL_OPEN_H: 6,           // kiện CHƯA kết thúc: tối đa 6h làm mới 1 lần dù không đổi
    CACHE_KEEP_DAYS: 45,           // xoá bản ghi cũ hơn 45 ngày
    // Phiếu "Kiện hàng bị thiếu đơn" trên noibo.ghn.vn
    TICKET_URL: 'https://noibo.ghn.vn/ghn-ticket/create-ticket?type=kien_thieu_don',
    TICKET_BASE: 'https://noibo.ghn.vn/ghn-ticket/create-ticket?type=', // + kien_thieu_don | kien_that_lac
    TICKET_ORIGIN: 'https://noibo.ghn.vn',
    KTC_ORIGIN: 'https://nhanh.ghn.vn',
    TICKET_DEADLINE_H: 24,         // hạn phản hồi đề xuất trong nội dung phiếu
  };

  const PKG_STATUS = {
    CREATED: 'Khởi tạo', TRANSPORTING: 'Đang vận chuyển', RECEIVED: 'Đã nhận',
    UNPACKING: 'Đang rã', COMPLETED: 'Kết thúc', DELETED: 'Đã xoá',
  };
  const ITEM_NOT_UNPACKED = 'PACKED'; // trạng thái đơn trong kiện: PACKED = chưa rã
  const TYPE = {
    THAT_LAC: { label: 'Thất lạc kiện', color: '#ff3b30' },
    NHA_MA: { label: 'Nhả mã', color: '#ff9f0a' },
  };

  const isTicketPage = location.hostname === 'noibo.ghn.vn';
  const isCameraPage = location.hostname === 'nhanh.ghn.vn' && location.pathname.startsWith('/camera/');
  const CAMJOB_PREFIX = 'tmnm_camjob_';   // localStorage (cùng origin nhanh.ghn.vn): việc tạo đánh dấu
  const BM_STORE_KEY = 'tm_ghn_nm_bookmarks_v1'; // mã kiện -> link đánh dấu đã tạo (dùng lại 30 ngày)
  const BM_TTL_MS = 29 * 86400000;        // đánh dấu camera hết hạn sau 30 ngày (theo app camera)
  const BM_BASE = 'https://nhanh.ghn.vn/camera/bookmark/';
  // Loại mốc camera — khai báo ở đầu vì dùng chung cho trang KTC VÀ trang camera
  // (trang camera thoát sớm, khai báo phía dưới sẽ chưa khởi tạo => lỗi TDZ)
  const KINDS = { pack: 'Đóng kiện', ship: 'Xuất kiện', recv: 'Nhận kiện', unpack: 'Rã kiện', arrive: 'Xe tới', depart: 'Xe rời' };
  const KIND_ICON = { pack: '📦', ship: '🚚', recv: '📥', unpack: '🗃️', arrive: '🚛', depart: '🚚' };
  const KIND_KEYS = ['pack', 'ship', 'recv', 'unpack'];            // nhóm camera cấu hình được
  const BM_KINDS = KIND_KEYS.concat(['arrive', 'depart']);         // loại đánh dấu (Xe tới/rời dùng cam Nhận kiện)
  const isKTC = location.hostname === 'nhanh.ghn.vn' && location.pathname.startsWith(CFG.KTC_BASE);

  /* =====================================================================
   * 2. TIỆN ÍCH CHUNG
   * ===================================================================== */
  const VN_OFFSET_MS = 7 * 3600 * 1000;
  const pad = (n) => String(n).padStart(2, '0');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* bỏ qua */ } };

  /** Thành phần thời gian theo giờ VN (UTC+7), không phụ thuộc múi giờ máy */
  function vnParts(d) {
    const v = new Date(d.getTime() + VN_OFFSET_MS);
    return { Y: v.getUTCFullYear(), M: v.getUTCMonth() + 1, D: v.getUTCDate(), h: v.getUTCHours(), m: v.getUTCMinutes(), s: v.getUTCSeconds() };
  }
  /** Hiển thị dd/MM/yyyy HH:mm:ss */
  function fmtVN(iso) {
    if (!iso) return '—';
    const p = vnParts(new Date(iso));
    return `${pad(p.D)}/${pad(p.M)}/${p.Y} ${pad(p.h)}:${pad(p.m)}:${pad(p.s)}`;
  }
  /** Tham số trang camera: "HH:mm:ss MM/DD/YYYY" (đã kiểm chứng: URL là THÁNG/NGÀY) */
  function fmtCam(d) {
    const p = vnParts(d);
    return `${pad(p.h)}:${pad(p.m)}:${pad(p.s)} ${pad(p.M)}/${pad(p.D)}/${p.Y}`;
  }
  /** Dạng gọn cho ô thẻ: dd/MM HH:mm:ss */
  function fmtShort(iso) {
    if (!iso) return '—';
    const p = vnParts(new Date(iso));
    return `${pad(p.D)}/${pad(p.M)} ${pad(p.h)}:${pad(p.m)}:${pad(p.s)}`;
  }
  function toInputVN(d) {
    const p = vnParts(d);
    return `${p.Y}-${pad(p.M)}-${pad(p.D)}T${pad(p.h)}:${pad(p.m)}`;
  }
  const hoursSince = (iso) => (Date.now() - new Date(iso).getTime()) / 3600000;

  /* =====================================================================
   * 3. GẮN MENU TRÁI
   * ===================================================================== */

  /** Trang KTC: thêm mục vào nhóm "Quản lý kiện hàng" (fallback: "Xử lý kiện") */
  function injectKtcMenu() {
    if (document.querySelector('.tmnm-item')) return true;
    const groups = [...document.querySelectorAll('ul.main-menu > li.has-sub')];
    const pick = (name) => groups.find((li) => (li.querySelector(':scope > a .title') || {}).textContent?.trim() === name);
    const grp = pick('Quản lý kiện hàng') || pick('Xử lý kiện');
    const sub = grp && grp.querySelector(':scope > ul');
    if (!sub) return false;
    const li = document.createElement('li');
    li.className = 'tmnm-item';
    // Sao chép đúng kiểu thẻ <a> của mục gốc trong nhóm (không tô màu/đậm riêng)
    li.innerHTML = `<a href="${CFG.OPEN_HASH}">${CFG.MENU_LABEL}</a>`;
    li.firstChild.addEventListener('click', (e) => { e.preventDefault(); openUI(); });
    sub.appendChild(li);
    return true;
  }

  /** Trang Lastmile (menu Ant Design): thêm mục dưới "Báo cáo", bấm => mở trang KTC */
  function injectLastmileMenu() {
    if (document.querySelector('.tmnm-item')) return true;
    const ref = [...document.querySelectorAll('li.ant-menu-item')]
      .find((li) => /Tồn đọng chờ chuyển trả|Tồn đọng luân chuyển/.test(li.textContent));
    if (!ref) return false;
    const li = ref.cloneNode(true);
    li.classList.remove('ant-menu-item-selected', 'ant-menu-item-active');
    li.classList.add('tmnm-item');
    // Giữ nguyên cấu trúc gốc span.ant-menu-title-content > div (div cho phép xuống dòng, line-height 16px);
    // chỉ thay chữ ở phần tử trong cùng => hiển thị giống hệt "Tồn đọng chờ chuyển trả"
    const label = li.querySelector('.ant-menu-title-content') || li;
    let leaf = label;
    while (leaf.firstElementChild) leaf = leaf.firstElementChild;
    leaf.textContent = CFG.MENU_LABEL;
    li.removeAttribute('title');
    li.querySelectorAll('[title]').forEach((e) => e.setAttribute('title', CFG.MENU_LABEL));
    li.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      location.href = '/ktc-van-tai/package/search-to' + CFG.OPEN_HASH;
    }, true);
    ref.parentElement.appendChild(li);
    return true;
  }

  /* =====================================================================
   * 3b. TRANG PHIẾU noibo.ghn.vn: nhận dữ liệu từ tab KTC (postMessage) & điền sẵn
   *     - Chỉ nhận từ đúng tab đã mở nó (window.opener) và đúng origin nhanh.ghn.vn
   *     - KHÔNG bao giờ bấm "Tạo phiếu": người dùng tự kiểm tra rồi gửi
   * ===================================================================== */
  function initTicketPage() {
    if (!/\/ghn-ticket\/create-ticket/.test(location.pathname) || !window.opener) return;
    let got = false;
    // Báo cho tab KTC biết trang phiếu đã sẵn sàng (lặp tới khi nhận được dữ liệu, tối đa 30s)
    const iv = setInterval(() => {
      if (got || !window.opener) return clearInterval(iv);
      try { window.opener.postMessage({ type: 'tmnm-ready' }, CFG.KTC_ORIGIN); } catch (e) { clearInterval(iv); }
    }, 500);
    setTimeout(() => clearInterval(iv), 30000);
    window.addEventListener('message', (e) => {
      if (got || e.origin !== CFG.KTC_ORIGIN || e.source !== window.opener) return;
      if (!e.data || e.data.type !== 'tmnm-payload' || !e.data.payload) return;
      got = true; clearInterval(iv);
      e.source.postMessage({ type: 'tmnm-ack' }, e.origin);
      fillTicket(e.data.payload);
    });
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  /** Chờ phần tử xuất hiện (React render chậm) */
  async function waitFor(fn, timeout = 15000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { const el = fn(); if (el) return el; await sleep(250); }
    return null;
  }
  /** Gán giá trị cho input/textarea của React (qua native setter + sự kiện input) */
  function setReactValue(el, v) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const byPh = (re, tag = 'input,textarea') => [...document.querySelectorAll(tag)].find((e) => re.test(e.placeholder || ''));
  const btnByText = (t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === t);

  async function fillTicket(d) {
    const log = [];
    const ok = (m) => log.push('✓ ' + m), bad = (m) => log.push('✕ ' + m);
    const first = await waitFor(() => byPh(/mã chuyến đi\.\.\./i, 'input'));
    if (!first) { showTicketPanel(d, ['✕ Không tìm thấy form phiếu']); return; }

    // 1) Bộ phận phát hiện (Ant Select có ô tìm kiếm): gõ mã kho rồi chọn option khớp
    try {
      const sel = document.querySelector('main .ant-select') || document.querySelector('.ant-select');
      const box = sel.querySelector('.ant-select-selector') || sel.firstElementChild || sel;
      box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await sleep(300);
      const sIn = sel.querySelector('input');
      setReactValue(sIn, d.hubId);
      const opt = await waitFor(() => [...document.querySelectorAll('.ant-select-item-option')]
        .find((o) => o.textContent.trim().startsWith(d.hubId)), 6000);
      if (opt) { opt.click(); ok('Bộ phận phát hiện: ' + opt.textContent.trim()); }
      else bad('Bộ phận phát hiện: không thấy kho ' + d.hubId + ' — chọn tay');
    } catch (e) { bad('Bộ phận phát hiện: ' + e.message); }

    // 2) Các ô chữ
    const fields = [
      [/^Nhập mã chuyến đi\.\.\./i, d.trip, 'Mã chuyến đi'],
      [/mã chuyến đi của đối tác/i, d.ptrip, 'Mã chuyến đi đối tác'],
      [/số điện thoại tài xế/i, d.phone, 'SĐT tài xế'],
      [/biển kiểm soát/i, d.plate, 'Biển kiểm soát'],
      [/^Nhập mã kiện$/i, d.pkg, 'Mã kiện'],
    ];
    for (const [re, val, name] of fields) {
      const el = byPh(re, 'input');
      if (el && val) { setReactValue(el, val); ok(name + ': ' + val); }
      else if (!val) bad(name + (name === 'Mã chuyến đi' ? ': hệ thống không ghi nhận chuyến — ô BẮT BUỘC, nhập tay' : ': không có dữ liệu'));
      else bad(name + ': không thấy ô nhập');
      await sleep(80);
    }

    // 3) Đơn thiếu: bấm "Tra cứu" (ô nhập mã đơn chỉ hiện sau khi tra cứu),
    //    rồi dán danh sách mã vào ô nhập thủ công và bấm "Thêm" (đã kiểm chứng trên trang thật)
    // Phiếu "Kiện thất lạc" không có mục chọn đơn => bỏ qua bước này
    if (d.ticketType !== 'kien_that_lac' && (!d.orders || !d.orders.length)) bad('Đơn thiếu: không có đơn chưa rã (kiện treo/đã rã hết) — chọn tay nếu cần');
    if (d.ticketType !== 'kien_that_lac' && d.orders && d.orders.length) {
      const look = btnByText('Tra cứu');
      if (look) look.click();
      const ta = await waitFor(() => byPh(/mã đơn bị thiếu/i, 'textarea'), 8000);
      const add = btnByText('Thêm');
      if (ta && add) { setReactValue(ta, d.orders.join('\n')); await sleep(200); add.click(); ok(`Đơn thiếu: ${d.orders.length} đơn`); }
      else bad('Đơn thiếu: không thấy ô nhập mã đơn — dán tay');
    }

    // 4) Nội dung
    const ct = byPh(/nội dung yêu cầu/i, 'textarea');
    if (ct) { setReactValue(ct, d.content); ok('Nội dung: ' + d.content.split('\n').length + ' dòng'); }
    else bad('Nội dung: không thấy ô nhập');

    showTicketPanel(d, log);
  }

  /** Bảng nhỏ (kính) trên trang phiếu: kết quả điền + link camera để đính kèm */
  function showTicketPanel(d, log) {
    const old = document.getElementById('tmnm-tk'); if (old) old.remove();
    const el = document.createElement('div');
    el.id = 'tmnm-tk';
    el.style.cssText = 'position:fixed;right:18px;top:70px;z-index:2147483000;width:360px;max-height:70vh;overflow:auto;padding:12px 14px;border-radius:18px;'
      + 'font:12.5px/1.5 -apple-system,"Segoe UI",Roboto,sans-serif;color:#1d1d1f;background:linear-gradient(135deg,rgba(255,255,255,.97),rgba(255,255,255,.9));'
      + 'border:1px solid rgba(255,255,255,.8);box-shadow:0 18px 48px rgba(31,38,64,.22),inset 0 1px 0 #fff';
    const a = (u, t) => u ? `<a href="${esc(u)}" target="_blank" rel="noopener" style="color:#0a84ff;font-weight:600">${t}</a>` : `<span style="color:#8e8e93">${t}: chưa có</span>`;
    el.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px">
        <b style="font-size:14px">📦 Điền từ Nhả mã · ${esc(d.pkg)}</b>
        <button id="tmnm-tk-x" style="margin-left:auto;border:0;background:rgba(118,118,128,.12);border-radius:999px;width:26px;height:26px;cursor:pointer">✕</button>
      </div>
      <div style="margin-bottom:6px">${log.map((l) => `<div style="color:${l[0] === '✓' ? '#1f8a3b' : '#d70015'}">${esc(l)}</div>`).join('')}</div>
      <div style="padding:8px;border-radius:10px;background:rgba(255,159,10,.14);color:#a05a00;font-weight:600;margin-bottom:6px">
        Kiểm tra lại từng ô, đính kèm ảnh/clip camera rồi tự bấm “Tạo phiếu”.
      </div>
      <div>${(d.cams || [{ label: 'Đóng kiện', url: d.camPack }, { label: 'Xuất kiện', url: d.camShip }])
        .map((c) => `${/\/camera\/bookmark\//.test(c.url || '') ? '📌' : '🎥'} ${a(c.url, c.label)}`).join(' · ')}</div>`;
    document.body.appendChild(el);
    el.querySelector('#tmnm-tk-x').onclick = () => el.remove();
  }

  /* =====================================================================
   * 3c. TRANG CAMERA (nhanh.ghn.vn/camera): tự tạo ĐÁNH DẤU (bookmark) cho cam đóng/xuất kiện
   *  - Thao tác qua chính giao diện "Đánh dấu" của trang camera (app tự gửi request có xác thực);
   *    script KHÔNG đọc token. ID đánh dấu lấy bằng cách đọc phản hồi /bookmark/getAll của app.
   *  - Luồng: mỗi đánh dấu mở đúng trang camera -> bấm "Đánh dấu" -> điền -> Lưu
   *           -> sang /camera/bookmark lấy ID -> (tuỳ chọn) chia sẻ cho MSNV -> (tuỳ chọn) mở phiếu
   *  - Trạng thái việc lưu ở localStorage (cùng origin với trang KTC) để tab KTC đọc được.
   * ===================================================================== */
  const jobKey = (id) => CAMJOB_PREFIX + id;
  const loadJob = (id) => lsGet(jobKey(id), null);
  const saveJob = (job) => lsSet(jobKey(job.id), job);
  /** Giá trị cho ô ngày giờ của dialog đánh dấu: "dd/mm/yyyy hh:mm:ss" (giờ VN) */
  function fmtPicker(iso) {
    const p = vnParts(new Date(iso));
    return `${pad(p.D)}/${pad(p.M)}/${p.Y} ${pad(p.h)}:${pad(p.m)}:${pad(p.s)}`;
  }
  function camWatchUrl(it) {
    const qs = new URLSearchParams({ vrId: it.vrId, cameraId: it.cameraId, mode: 'playback',
      startTime: fmtCam(new Date(it.startIso)), endTime: fmtCam(new Date(it.endIso)) });
    return `https://nhanh.ghn.vn/camera/watch/${it.hubId}/detail?${qs.toString()}`;
  }

  /* ---------- Danh mục đầu ghi & camera theo kho (tự ghi lại khi mở trang camera) ----------
   * catalog[hubCode] = { hubName, t, vrs: { [vrId]: { name, cams: [1,2,...] } } }
   */
  const CAT_KEY = 'tm_ghn_cam_catalog_v1';
  const loadCatalog = () => lsGet(CAT_KEY, {});
  function catalogPut(fn) { const c = loadCatalog(); fn(c); lsSet(CAT_KEY, c); }
  const VR_HUB = {}; // vrId -> hubCode (từ phản hồi listVR)

  /**
   * Đọc phản hồi của app camera (chỉ NỘI DUNG phản hồi, không đọc header/token):
   *  /bookmark/getAll  -> danh sách đánh dấu (lấy ID)
   *  /vr/listVR        -> các đầu ghi của kho
   *  /camera/getAll    -> các camera của 1 đầu ghi (body gửi đi có vrId)
   */
  let LAST_BM_LIST = null;
  function onCamApi(url, reqBody, txt) {
    let j; try { j = JSON.parse(txt); } catch (e) { return; }
    const data = j && j.data;
    const list = Array.isArray(data) ? data : (data && Array.isArray(data.list) ? data.list : null);
    if (/\/bookmark\/getAll(\?|$)/.test(url) && data && Array.isArray(data.list)) LAST_BM_LIST = data.list;
    if (/\/vr\/listVR/.test(url) && list) {
      catalogPut((c) => list.forEach((v) => {
        const hub = String(v.hub_name || '').split(' - ')[0].trim() || String(v.hub_id || '');
        VR_HUB[v.id] = hub;
        c[hub] = c[hub] || { vrs: {} };
        c[hub].hubName = v.hub_name || hub; c[hub].t = Date.now();
        c[hub].vrs[v.id] = Object.assign(c[hub].vrs[v.id] || { cams: [] }, { name: v.vr_name || v.id });
      }));
    }
    if (/\/camera\/getAll/.test(url) && list) {
      let vrId = ''; try { vrId = JSON.parse(reqBody || '{}').vrId || ''; } catch (e) { /* bỏ qua */ }
      vrId = vrId || (list[0] && list[0].vr_id) || '';
      const hub = VR_HUB[vrId] || (location.pathname.match(/\/camera\/watch\/(\w+)/) || [])[1];
      if (!vrId || !hub) return;
      catalogPut((c) => {
        c[hub] = c[hub] || { vrs: {}, hubName: hub };
        c[hub].vrs[vrId] = c[hub].vrs[vrId] || { name: vrId, cams: [] };
        c[hub].vrs[vrId].cams = list.filter((x) => x.status !== 0).map((x) => Number(x.camera_id)).sort((a, b) => a - b);
        c[hub].t = Date.now();
      });
    }
  }
  function hookBookmarkList() {
    const WATCH = /\/bookmark\/getAll(\?|$)|\/vr\/listVR|\/camera\/getAll/;
    const oOpen = XMLHttpRequest.prototype.open, oSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__tmnmU = String(u); return oOpen.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (body) {
      const u = this.__tmnmU || '';
      if (WATCH.test(u)) this.addEventListener('load', () => onCamApi(u, typeof body === 'string' ? body : '', this.responseText));
      return oSend.apply(this, arguments);
    };
    const oFetch = window.fetch;
    window.fetch = async function (i, o) {
      const r = await oFetch.apply(this, arguments);
      try {
        const u = String((i && i.url) || i);
        if (WATCH.test(u)) r.clone().text().then((t) => onCamApi(u, o && typeof o.body === 'string' ? o.body : '', t));
      } catch (e) { /* bỏ qua */ }
      return r;
    };
  }

  /** Nút trên thẻ đánh dấu có đúng tiêu đề (dò ngược từ nút lên khung thẻ nhỏ nhất) */
  function cardButton(title, label) {
    return [...document.querySelectorAll(`button[aria-label="${label}"]`)].find((btn) => {
      for (let n = btn.parentElement, i = 0; n && i < 8; n = n.parentElement, i++) {
        if (n.querySelectorAll(`button[aria-label="${label}"]`).length > 1) return false;
        if (n.textContent.includes(title)) return true;
      }
      return false;
    }) || null;
  }
  /** Bắt nội dung app copy (navigator.clipboard.writeText hoặc sự kiện copy) trong lúc chạy fn */
  async function captureCopy(fn) {
    let got = null;
    const cb = navigator.clipboard;
    const orig = cb && cb.writeText;
    if (orig) cb.writeText = function (t) { got = String(t); return orig.call(cb, t).catch(() => {}); };
    const onCopy = () => { const t = String(window.getSelection() || ''); if (t) got = got || t; };
    document.addEventListener('copy', onCopy, true);
    try { fn(); await waitFor(() => got, 3000); }
    finally { if (orig) cb.writeText = orig; document.removeEventListener('copy', onCopy, true); }
    return got;
  }

  function camPanel(job, msg) {
    let el = document.getElementById('tmnm-cam');
    if (!el) {
      if (!document.body) return;
      el = document.createElement('div'); el.id = 'tmnm-cam';
      el.style.cssText = 'position:fixed;right:18px;top:70px;z-index:2147483000;width:380px;padding:12px 14px;border-radius:18px;'
        + 'font:12.5px/1.5 -apple-system,"Segoe UI",Roboto,sans-serif;color:#1d1d1f;background:linear-gradient(135deg,rgba(255,255,255,.97),rgba(255,255,255,.9));'
        + 'border:1px solid rgba(255,255,255,.8);box-shadow:0 18px 48px rgba(31,38,64,.22),inset 0 1px 0 #fff';
      document.body.appendChild(el);
    }
    const st = (it) => it.status === 'ok' ? (it.bmId ? `<a href="${BM_BASE}${esc(it.bmId)}" target="_blank" style="color:#0a84ff;font-weight:600">✓ đã lưu</a>` : '✓ đã lưu')
      : it.status === 'err' ? `<span style="color:#d70015">✕ ${esc(it.msg || 'lỗi')}</span>` : '<span style="color:#8e8e93">… chờ</span>';
    el.innerHTML = `<b style="font-size:14px">📌 Đánh dấu camera · ${esc(job.pkg)}</b>
      ${job.items.map((it) => `<div>${KINDS[it.kind] || it.kind} · ${esc(it.label || 'Cam ' + it.cameraId)}: ${st(it)}</div>`).join('')}
      <div style="margin-top:6px;padding:6px 8px;border-radius:10px;background:rgba(10,132,255,.1);color:#0a5bd4;font-weight:600">${esc(msg || '')}</div>`;
  }

  async function runCamJob(jobId) {
    let job = loadJob(jobId);
    if (!job || job.done) return;
    await waitFor(() => document.body, 15000);
    camPanel(job, 'Đang xử lý…');
    const pending = job.items.find((it) => it.status === 'pending');

    // ---- Pha 1: tạo từng đánh dấu trên đúng trang camera ----
    if (pending) {
      const u = new URL(location.href);
      const onRightPage = u.pathname === `/camera/watch/${pending.hubId}/detail`
        && u.searchParams.get('vrId') === pending.vrId && u.searchParams.get('cameraId') === String(pending.cameraId);
      if (!onRightPage) { location.href = camWatchUrl(pending); return; }
      camPanel(job, `Đang tạo đánh dấu ${(KINDS[pending.kind] || '').toLowerCase()}…`);
      try {
        const btn = await waitFor(() => document.querySelector('button[aria-label="Đánh dấu"]'), 25000);
        if (!btn) throw new Error('không thấy nút Đánh dấu (trang camera chưa tải xong?)');
        btn.click();
        const dlg = await waitFor(() => { const d = document.querySelector('[role=dialog]'); return d && d.querySelector('textarea[name=title]') ? d : null; }, 8000);
        if (!dlg) throw new Error('không mở được hộp Đánh dấu');
        setReactValue(dlg.querySelector('textarea[name=title]'), pending.title);
        setReactValue(dlg.querySelector('textarea[name=description]'), pending.desc);
        const [st, en] = dlg.querySelectorAll('input[type=tel]');
        for (const [el, iso] of [[st, pending.startIso], [en, pending.endIso]]) {
          el.focus(); setReactValue(el, fmtPicker(iso)); await sleep(250); el.blur(); await sleep(150);
        }
        const save = [...dlg.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Lưu');
        save.click();
        // Thành công: dialog đóng. Thất bại: dialog còn mở + dòng báo lỗi (thời lượng, thời gian...)
        const closed = await waitFor(() => !document.body.contains(dlg) || !dlg.querySelector('textarea[name=title]'), 10000);
        if (!closed) {
          const errs = [...dlg.querySelectorAll('.Mui-error, .MuiFormHelperText-root')].map((e) => e.textContent.trim()).filter(Boolean);
          const cancel = [...dlg.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Hủy');
          if (cancel) cancel.click();
          throw new Error(errs.join(' · ') || 'không lưu được');
        }
        pending.status = 'ok';
      } catch (e) { pending.status = 'err'; pending.msg = e.message; }
      saveJob(job);
      await sleep(600);
      return runCamJob(jobId); // sang đánh dấu tiếp theo
    }

    // ---- Pha 2: lấy ID đánh dấu (trang danh sách) & chia sẻ ----
    const okItems = job.items.filter((it) => it.status === 'ok' && !it.bmId);
    if (okItems.length) {
      if (location.pathname !== '/camera/bookmark') { location.href = '/camera/bookmark'; return; }
      camPanel(job, 'Đang lấy link đánh dấu…');
      for (let attempt = 0; attempt < 5; attempt++) {
        // Trang danh sách đôi khi treo "đang tải": bấm qua lại 2 tab để app gọi lại getAll
        const tabs = await waitFor(() => { const t = document.querySelectorAll('[role=tab]'); return t.length >= 2 ? t : null; }, 10000);
        if (tabs) { tabs[1].click(); await sleep(800); tabs[0].click(); }
        await waitFor(() => LAST_BM_LIST && okItems.every((it) => LAST_BM_LIST.some((b) => b.title === it.title)), 6000);
        if (LAST_BM_LIST) {
          okItems.forEach((it) => {
            const b = LAST_BM_LIST.filter((x) => x.title === it.title)
              .sort((a, c) => Math.abs(new Date(a.start_time) - new Date(it.startIso)) - Math.abs(new Date(c.start_time) - new Date(it.startIso)))[0];
            if (b) it.bmId = b.id;
          });
        }
        if (okItems.every((it) => it.bmId)) break;
      }
      // Dự phòng: bấm nút "Lấy URL" trên thẻ đánh dấu & bắt link app copy vào clipboard
      for (const it of okItems.filter((x) => !x.bmId)) {
        const btn = await waitFor(() => cardButton(it.title, 'Lấy URL'), 8000);
        if (!btn) continue;
        const url = await captureCopy(() => btn.click());
        const m = url && url.match(/\/bookmark\/([\w-]+)/);
        if (m) it.bmId = m[1];
      }
      saveJob(job);
      // Chia sẻ cho các MSNV cấu hình sẵn (người xử lý phiếu) để họ xem được đánh dấu
      if (job.share && job.share.length) {
        for (const it of job.items.filter((x) => x.bmId)) {
          camPanel(job, 'Đang chia sẻ đánh dấu…');
          try {
            await waitFor(() => [...document.querySelectorAll('button[aria-label="Chia sẻ"]')].length, 6000);
            const card = cardButton(it.title, 'Chia sẻ');
            if (!card) throw new Error('không thấy thẻ đánh dấu');
            card.click();
            const dlg = await waitFor(() => { const d = document.querySelector('[role=dialog]'); return d && /Chia sẻ đánh dấu/.test(d.textContent) ? d : null; }, 6000);
            const inp = dlg.querySelector('input');
            const added = [];
            for (const id of job.share) {
              inp.focus(); setReactValue(inp, id);
              const opt = await waitFor(() => [...document.querySelectorAll('[role=listbox] [role=option]')].find((o) => o.textContent.trim().startsWith(id + ' ')), 6000);
              if (opt) { opt.click(); added.push(id); await sleep(300); }
            }
            [...dlg.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Lưu').click();
            await waitFor(() => !document.body.contains(dlg), 6000);
            it.shared = added;
          } catch (e) { it.shareErr = e.message; }
          saveJob(job);
        }
      }
    }

    // ---- Pha 3: hoàn tất ----
    job.done = true; saveJob(job);
    window.name = ''; // xong việc: bỏ đánh dấu tab để không chạy lại
    const ok = job.items.filter((x) => x.bmId).length;
    if (job.next === 'ticket') {
      camPanel(job, `Xong ${ok}/${job.items.length} đánh dấu — đang mở phiếu…`);
      await sleep(1200);
      location.href = job.ticketUrl || CFG.TICKET_URL; // tab vẫn giữ opener = tab KTC => trang phiếu nhận dữ liệu như cũ
    } else camPanel(job, `Xong ${ok}/${job.items.length} đánh dấu. Có thể đóng tab này.`);
  }

  /**
   * Mã việc truyền qua TÊN TAB (window.name = "tmnm-cam-<id>"), vì trang camera tự xoá #hash
   * khỏi địa chỉ khi tải (đã kiểm chứng) => bản 4.0/4.1 đọc #hash nên tab camera đứng yên.
   * window.name giữ nguyên khi tab tự chuyển trang trong lúc chạy việc.
   */
  const CAM_NAME_PREFIX = 'tmnm-cam-';
  function currentJobId() {
    const n = (window.name || '').match(/^tmnm-cam-([\w-]+)$/);
    if (n) return n[1];
    const h = location.hash.match(/tmnm-cam=([\w-]+)/); // dự phòng
    return h ? h[1] : null;
  }
  function initCameraPage() {
    hookBookmarkList();                    // cần chạy sớm (document-start) để bắt phản hồi của app
    if (window.name === 'tmnm-catalog') return watchCatalogTab();
    const id = currentJobId();
    if (id) runCamJob(id);
  }
  /** Tab mở từ nút "Tải danh sách camera": báo tiến độ & tự đóng khi đủ dữ liệu */
  async function watchCatalogTab() {
    await waitFor(() => document.body, 15000);
    const hub = (location.pathname.match(/\/camera\/watch\/(\w+)/) || [])[1];
    const t0 = Date.now();
    const iv = setInterval(() => {
      const c = loadCatalog()[hub];
      const vrs = c ? Object.values(c.vrs) : [];
      const done = vrs.filter((v) => v.cams && v.cams.length);
      let el = document.getElementById('tmnm-cat');
      if (!el) {
        el = document.createElement('div'); el.id = 'tmnm-cat';
        el.style.cssText = 'position:fixed;right:18px;top:70px;z-index:2147483000;width:340px;padding:12px 14px;border-radius:18px;font:12.5px/1.5 -apple-system,"Segoe UI",Roboto,sans-serif;background:rgba(255,255,255,.97);box-shadow:0 18px 48px rgba(31,38,64,.22)';
        document.body.appendChild(el);
      }
      el.innerHTML = `<b>📷 Đang ghi danh sách camera kho ${esc(hub)}</b><div>${vrs.map((v) => `${esc(v.name)}: ${v.cams && v.cams.length ? v.cams.length + ' camera ✓' : '<i>chưa có — chọn đầu ghi này ở ô "Đầu ghi"</i>'}`).join('<br>') || 'Đang tải…'}</div>`;
      if (vrs.length && done.length === vrs.length) {
        el.innerHTML += '<div style="color:#1f8a3b;font-weight:600;margin-top:4px">✓ Đủ dữ liệu — tab sẽ tự đóng</div>';
        clearInterval(iv); window.name = '';
        setTimeout(() => window.close(), 1200);
      }
      if (Date.now() - t0 > 5 * 60000) clearInterval(iv);
    }, 700);
  }

  // Trang phiếu: rẽ nhánh SAU khi các hàm/hằng phụ trợ ở trên đã khởi tạo
  // (v3.0.0 đặt trước => lỗi "Cannot access 'byPh' before initialization", form không được điền)
  if (isTicketPage) { initTicketPage(); return; }
  if (isCameraPage) { initCameraPage(); return; }

  // Menu có thể render lại (SPA) => kiểm tra nhẹ định kỳ, chỉ chèn khi thiếu
  setInterval(() => { isKTC ? injectKtcMenu() : injectLastmileMenu(); }, 1500);

  if (!isKTC) return; // ngoài trang KTC chỉ cần gắn link menu

  /* =====================================================================
   * 4. CAMERA: cấu hình theo kho + build link
   * ===================================================================== */
  const loadCamCfg = () => Object.assign({}, CFG.CAM_DEFAULT, lsGet(CFG.CAM_STORE_KEY, {}));
  const saveCamCfg = (all) => lsSet(CFG.CAM_STORE_KEY, all);
  /**
   * Cấu hình camera 1 kho (dạng mới): { pack: [{vrId, cameraId}], ship: [{vrId, cameraId}] }
   * Tự chuyển dạng cũ { vrId, camPack, camShip } sang dạng mới.
   */
  function normCam(c) {
    const E = { pack: [], ship: [], recv: [], unpack: [] };
    if (!c) return E;
    if (['pack', 'ship', 'recv', 'unpack'].some((k) => Array.isArray(c[k]))) {
      return { pack: c.pack || [], ship: c.ship || [], recv: c.recv || [], unpack: c.unpack || [] };
    }
    const one = (id) => (c.vrId && id ? [{ vrId: c.vrId, cameraId: String(id) }] : []);
    return Object.assign(E, { pack: one(c.camPack), ship: one(c.camShip || c.camPack) });
  }
  const camsOf = (hub, kind) => normCam(loadCamCfg()[hub])[kind] || [];
  const hasCam = (hub, kinds) => { const c = normCam(loadCamCfg()[hub]); return (kinds || ['pack', 'ship', 'recv', 'unpack']).some((k) => c[k].length > 0); };
  /** Nhãn camera: "Cam 05" (+ tên đầu ghi nếu kho có nhiều đầu ghi) */
  function camLabel(hub, cam) {
    const cat = loadCatalog()[hub];
    const multiVr = cat && Object.keys(cat.vrs).length > 1;
    const vrName = cat && cat.vrs[cam.vrId] ? cat.vrs[cam.vrId].name : '';
    return `Cam ${pad(cam.cameraId)}${multiVr && vrName ? ' (' + vrName.replace(/^.*-(\d+)$/, 'ĐG $1') + ')' : ''}`;
  }

  /** start = thời điểm - 30s, end = start + windowMin. kind: 'pack' | 'ship' */
  function buildCamUrl(hubId, iso, kind, windowMin, camSel) {
    if (!iso) return '';
    const cam = camSel || camsOf(hubId, kind)[0];
    if (!cam || !cam.vrId) return '';
    const start = new Date(new Date(iso).getTime() - CFG.CAM_OFFSET_SEC * 1000);
    const end = new Date(start.getTime() + windowMin * 60000);
    const qs = new URLSearchParams({
      vrId: cam.vrId, cameraId: cam.cameraId,
      mode: 'playback', startTime: fmtCam(start), endTime: fmtCam(end),
    });
    return `https://nhanh.ghn.vn/camera/watch/${hubId}/detail?${qs.toString()}`;
  }

  /* =====================================================================
   * 5. DỮ LIỆU (qua service của app KTC)
   * ===================================================================== */
  let SVC = null;
  const svc = async () => (SVC = SVC || await import(CFG.SERVICE_PATH));
  const getHubId = () => String((window.CONF && window.CONF.WORKING_SCOPE) || '');

  /**
   * Lấy toàn bộ kiện. API chặn "total" tối đa 100 => chia theo từng ngày,
   * phân trang tới khi trang trả về < PAGE_SIZE, khử trùng theo mã kiện.
   */
  async function fetchAllPackages(q, onProgress) {
    const S = await svc();
    const map = new Map();
    const toD = (s) => new Date(s + ':00Z');
    const toS = (d) => d.toISOString().slice(0, 16);
    const end = toD(q.toCreatedTime);
    for (let cur = toD(q.fromCreatedTime); cur < end;) {
      const next = new Date(Math.min(cur.getTime() + 86400000, end.getTime()));
      const sub = Object.assign({}, q, { fromCreatedTime: toS(cur), toCreatedTime: toS(next) });
      for (let offset = 0; ; offset += CFG.PAGE_SIZE) {
        const resp = await S.searchPackages(sub, offset, CFG.PAGE_SIZE, '-created_time');
        // API trả lỗi "Not found any matched package" khi khoảng ngày không có kiện => coi là rỗng
        const notFound = resp && /not\s*found/i.test(String(resp.message || resp.code || ''));
        if (!resp || (resp.status !== 'OK' && !notFound)) throw new Error('Search kiện lỗi: ' + (resp && resp.message));
        const data = (resp.status === 'OK' && resp.data) || [];
        data.forEach((p) => map.set(p.code, p));
        onProgress(`Đang tải kiện ngày ${toS(cur).slice(0, 10)} · ${map.size} kiện`, 0);
        if (data.length < CFG.PAGE_SIZE) break;
      }
      cur = next;
    }
    return [...map.values()];
  }

  /* ---------- Bộ nhớ đệm chi tiết kiện ----------
   * Khoá: mã kiện. Hợp lệ khi lastUpdatedTime của kiện (từ API search) KHÔNG đổi.
   * Kiện chưa kết thúc: làm mới tối đa mỗi CACHE_TTL_OPEN_H giờ để an toàn.
   */
  try { localStorage.removeItem('tm_ghn_nm_cache_v1'); } catch (e) { /* bỏ qua */ }
  let CACHE = lsGet(CFG.CACHE_KEY, {});
  /**
   * Chữ ký "chuyến" của kiện: chỉ đổi khi kiện lên/xuống xe hoặc đổi kho hiện tại.
   * Không đổi => dữ liệu chuyến (mã chuyến, tài xế, BKS…) đã lưu vẫn đúng, KHÔNG gọi lại.
   */
  const tripSig = (p) => [p.putIntoTripTime || '', p.arrivalTime || '', p.currentLocationId || ''].join('|');
  /**
   * Quyết định cách làm mới 1 kiện:
   *  'hit'   : không gọi API (kiện không đổi; kiện đang mở thì tối đa CACHE_TTL_OPEN_H giờ)
   *  'items' : CHỈ gọi lại danh sách đơn trong kiện (kiểm tra đơn chưa rã) — giữ dữ liệu chuyến
   *  'full'  : chưa có dữ liệu / chuyến đã thay đổi => tải đủ (đơn + chuyến + tài xế)
   */
  function cachePlan(p) {
    const c = CACHE[p.code];
    if (!c || !c.d) return { mode: 'full' };
    if (!(c.d.legs || []).length && c.d.noTrip === undefined) return { mode: 'full' }; // bản cũ thiếu chẩn đoán
    if (c.sig !== undefined && c.sig !== tripSig(p)) return { mode: 'full' };          // chuyến đã đổi
    const fresh = p.status === 'COMPLETED' || Date.now() - c.t < CFG.CACHE_TTL_OPEN_H * 3600000;
    if (c.u === p.lastUpdatedTime && fresh) return { mode: 'hit', d: c.d };
    return { mode: 'items', d: c.d };
  }
  function cacheSet(p, d) { CACHE[p.code] = { u: p.lastUpdatedTime, sig: tripSig(p), t: Date.now(), d }; }
  function cacheFlush() {
    const lim = Date.now() - CFG.CACHE_KEEP_DAYS * 86400000;
    Object.keys(CACHE).forEach((k) => { if (CACHE[k].t < lim) delete CACHE[k]; });
    try { localStorage.setItem(CFG.CACHE_KEY, JSON.stringify(CACHE)); }
    catch (e) { // đầy bộ nhớ: bỏ một nửa bản ghi cũ nhất rồi thử lại
      const keys = Object.keys(CACHE).sort((a, b) => CACHE[a].t - CACHE[b].t);
      keys.slice(0, Math.ceil(keys.length / 2)).forEach((k) => delete CACHE[k]);
      try { localStorage.setItem(CFG.CACHE_KEY, JSON.stringify(CACHE)); } catch (e2) { /* bỏ qua */ }
    }
  }
  function cacheClear() { CACHE = {}; try { localStorage.removeItem(CFG.CACHE_KEY); } catch (e) { /* bỏ qua */ } }
  const cacheSize = () => Object.keys(CACHE).filter((k) => !k.startsWith('trip:')).length;

  /* ---------- Chi tiết chuyến (tài xế, SĐT, BKS, đơn vị vận chuyển) ----------
   * API: /tms/v1/transportation/detail?code=...&status=SEARCH&checkCurrent=false
   * Gọi qua newRequestInside của chính app KTC (dùng phiên đăng nhập sẵn có).
   * Cache theo mã chuyến: chuyến đã COMPLETED lưu luôn; chuyến đang chạy làm mới sau 2h.
   * Nhiều kiện chung 1 chuyến => chỉ gọi 1 lần (TRIP_INFLIGHT gộp request trùng).
   */
  let APP = null;
  const app = async () => (APP = APP || await import('/ktc-van-tai/static/js/app.js'));
  const TRIP_INFLIGHT = new Map();
  const TRIP_STATUS = { COMPLETED: 'Hoàn thành', IN_PROGRESS: 'Đang chạy', ON_GOING: 'Đang chạy', CREATED: 'Khởi tạo', CANCELLED: 'Đã huỷ' };
  /**
   * Chi tiết chuyến TẠI KHO ĐANG LÀM VIỆC (app tự gắn locationId = kho):
   *  - chuyến có ghé kho => locationId = kho, arrivalTime/departureTime = giờ XE TỚI / XE RỜI thực tế tại kho
   *  - chuyến không ghé kho => status INVALID nhưng vẫn có lịch trình (stops)
   */
  async function fetchTripDetail(code) {
    if (!code) return null;
    const hub = getHubId();
    const key = 'trip:' + hub + ':' + code, c = CACHE[key];
    if (c && (c.d.status === 'COMPLETED' || Date.now() - c.t < 30 * 60000)) return c.d;
    if (TRIP_INFLIGHT.has(code)) return TRIP_INFLIGHT.get(code);
    const job = (async () => {
      try {
        const A = await app();
        const r = await A.newRequestInside('/tms/v1/transportation/detail')
          .data({ code, status: 'SEARCH', checkCurrent: false }).method('GET').call();
        const x = r && r.data && (Array.isArray(r.data) ? r.data[0] : r.data);
        if (!x) return null;
        const stops = (x.stops || []).map((st) => ({ id: String(st.locationId || ''), name: st.locationName || '', skip: !!st.isSkipped }));
        const atHub = r.status === 'OK' && String(x.locationId || '') === String(hub);
        const d = {
          code: x.code || code, partner: x.partner || '', ptrip: x.partnerTransportationCode || '',
          driver: x.partnerStaffName || '', phone: x.partnerStaffPhone || '', plate: x.partnerVehicleNumber || '',
          status: x.status || '', departure: x.departureTime || '', arrival: x.arrivalTime || '',
          hub, atHub, stops, routeName: x.routeScheduleName || '',
          passesHub: atHub || stops.some((st) => st.id === String(hub)),
          hubArrival: atHub ? (x.arrivalTime || '') : '', hubDeparture: atHub ? (x.departureTime || '') : '',
          expected: atHub ? (x.expectedArrivalTime || x.requestedArrivalTime || '') : '', stopStatus: atHub ? (x.stopStatus || '') : '',
        };
        CACHE[key] = { u: '', t: Date.now(), d };
        return d;
      } catch (e) { console.warn('[tmnm] trip detail', code, e); return null; }
      finally { TRIP_INFLIGHT.delete(code); }
    })();
    TRIP_INFLIGHT.set(code, job);
    return job;
  }

  const isNotFound = (resp) => resp && resp.status !== 'OK' && /not\s*found/i.test(String(resp.message || ''));

  /**
   * Chi tiết 1 kiện = đơn trong kiện + lịch sử chuyến đi (2 request song song).
   * Trả về dạng gọn để lưu cache:
   *  items  : [{orderCode}] các đơn CHƯA rã (PACKED)
   *  legs   : các sự kiện lấy/dỡ kiện, mới nhất trước (mã chuyến, BKS, tài xế, SĐT)
   *  unpack : người & thời điểm rã (nếu có đơn đã rã)
   */
  /** Áp kết quả "đơn trong kiện" vào d (đơn chưa rã, tổng đơn, người rã) */
  function applyItems(d, ri) {
    d.error = null;
    if (ri && ri.status === 'OK') {
      const all = ri.data || [];
      d.totalItems = all.length;
      d.items = all.filter((it) => it.status === ITEM_NOT_UNPACKED).map((it) => ({ orderCode: it.orderCode }));
      const ups = all.filter((it) => it.status === 'UNPACKED' && it.unpackedTime)
        .sort((a, b) => new Date(a.unpackedTime) - new Date(b.unpackedTime));
      const u = ups[0];
      d.unpack = u ? { by: `${u.unpackedById || ''} - ${u.unpackedByName || ''}`, time: u.unpackedTime, last: ups[ups.length - 1].unpackedTime } : null;
    } else if (isNotFound(ri)) { d.totalItems = 0; d.items = []; }
    else d.error = 'Đơn trong kiện: ' + ((ri && ri.message) || 'lỗi');
    return d;
  }
  /** Chỉ kiểm tra lại đơn chưa rã (1 request), giữ nguyên dữ liệu chuyến đã lưu */
  async function refreshItems(code, old) {
    const S = await svc();
    const d = JSON.parse(JSON.stringify(old));
    return applyItems(d, await S.getPackageItems(code));
  }

  async function fetchDetail(code) {
    const S = await svc();
    const [ri, rt] = await Promise.all([S.getPackageItems(code), S.getTripHistory(code)]);
    const d = applyItems({ items: [], totalItems: null, legs: [], unpack: null, error: null }, ri);
    if (rt && rt.status === 'OK') {
      d.legs = (rt.data || []).map((e) => {
        const x = e.data || {};
        return {
          act: e.actionType, time: e.actionTime, loc: e.locationId, locName: e.locationName,
          trip: e.transportationCode, ptrip: x.partnerTransportationCode || '',
          plate: x.partnerVehicleNumber || '', driver: x.partnerStaffName || '', phone: x.partnerStaffPhone || '',
        };
      }).sort((a, b) => new Date(b.time) - new Date(a.time));
    } else if (!isNotFound(rt)) d.error = (d.error ? d.error + ' · ' : '') + 'Chuyến đi: ' + ((rt && rt.message) || 'lỗi');
    // Không có lịch sử chuyến => tra lịch sử kiện (pms-history) tìm mã chuyến dự phòng & lý do
    d.noTrip = '';
    if (!d.legs.length) {
      try {
        const h = await S.getPackageHistory(code);
        const ev = (h && h.status === 'OK' && h.data) || [];
        const withTrip = ev.filter((e) => e.data && e.data.tripCode && !/UNKNOWN/i.test(e.data.tripCode))
          .sort((a, b) => new Date(b.actionTime) - new Date(a.actionTime))[0];
        if (withTrip) {
          d.legs = [{ act: withTrip.actionType, time: withTrip.actionTime, loc: withTrip.locationId, locName: '',
            trip: withTrip.data.tripCode, ptrip: '', plate: '', driver: '', phone: '' }];
        } else {
          const imp = ev.find((e) => /IMPORT/.test(e.actionType || ''));
          d.noTrip = imp
            ? `Hệ thống không ghi nhận chuyến: kiện được nhập kho ${imp.locationId} lúc ${fmtVN(imp.actionTime)} không qua chuyến xe (${(imp.data && imp.data.tripCode) || 'UNKNOWN_TRIP'})`
            : 'Hệ thống không ghi nhận chuyến nào cho kiện này (chưa lên chuyến / chuyển nội bộ)';
        }
      } catch (e) { d.noTrip = 'Không tra được lịch sử kiện'; }
    }
    // Mã chuyến lấy từ tms-history-by-package (chặng mới nhất) => tra chi tiết tài xế
    if (d.legs[0] && d.legs[0].trip) {
      const t = await fetchTripDetail(d.legs[0].trip);
      if (t) {
        const L = d.legs[0];
        L.ptrip = t.ptrip || L.ptrip; L.driver = t.driver || L.driver; L.phone = t.phone || L.phone;
        L.plate = t.plate || L.plate; L.partner = t.partner; L.tripStatus = t.status;
        L.departure = t.departure; L.arrival = t.arrival;
      }
    }
    return d;
  }

  /**
   * Kiện ĐẾN kho bị thất lạc: dò các chuyến đã chở kiện (mới nhất trước), tìm chuyến CÓ GHÉ KHO MÌNH
   * => giờ XE TỚI / XE RỜI thực tế tại kho (để cắt cam dock, chứng minh xe tới mà không dỡ kiện).
   * Lưu vào d.hubPass[hub]; làm mới sau 2h nếu xe chưa tới.
   */
  async function hubPassOf(rec) {
    const d = rec.d, hub = String(rec.hubId);
    d.hubPass = d.hubPass || {};
    const old = d.hubPass[hub];
    if (old && (old.departure || Date.now() - old.t < 2 * 3600000)) return old;
    const trips = [...new Set((d.legs || []).map((l) => l.trip).filter(Boolean))];
    let found = null, last = null;
    for (const code of trips) {
      const t = await fetchTripDetail(code);
      if (!t) continue;
      last = last || t;
      if (t.passesHub) { found = t; break; }
    }
    const pick = found || last;
    const hp = {
      t: Date.now(), passes: !!found, trip: pick ? pick.code : '', ptrip: pick ? pick.ptrip : '', plate: pick ? pick.plate : '',
      driver: pick ? pick.driver : '', phone: pick ? pick.phone : '', partner: pick ? pick.partner : '', status: pick ? pick.status : '',
      arrival: found ? found.hubArrival : '', departure: found ? found.hubDeparture : '', expected: found ? found.expected : '',
      route: pick ? pick.stops.map((st) => st.id).join(' → ') : '', routeName: pick ? pick.routeName : '',
    };
    d.hubPass[hub] = hp;
    return hp;
  }
  const hubPass = (r) => (r.d && r.d.hubPass && r.d.hubPass[String(r.hubId)]) || null;

  /** Chuyến liên quan nhất = sự kiện mới nhất (thất lạc: chặng đang chở; nhả mã: chặng giao tới kho nhận) */
  const lastLeg = (d) => (d.legs && d.legs[0]) || null;
  /**
   * Mốc XUẤT KIỆN tại KHO ĐANG KIỂM TRA (không lấy lần lên xe mới nhất ở kho trung chuyển sau):
   *  1) sự kiện lấy kiện lên xe (PICKUP*) mới nhất tại kho đang làm việc;
   *  2) không có (VD đang xem "Kiện đến kho") => lấy lên xe tại kho gửi của kiện;
   *  3) không có lịch sử chuyến => putIntoTripTime của kiện (dự phòng).
   * Trả về { time, leg, at, src } — leg là chặng chuyến tương ứng (mã chuyến, BKS…).
   */
  function hubShip(r) {
    const legs = (r.d && r.d.legs) || []; // mới nhất trước
    const pick = (loc) => legs.find((l) => /^PICKUP/.test(l.act || '') && String(l.loc) === String(loc));
    let leg = pick(r.hubId), src = 'hub';
    if (!leg && String(r.pkg.fromLocationId) !== String(r.hubId)) { leg = pick(r.pkg.fromLocationId); src = 'from'; }
    if (leg) return { time: leg.time, leg, at: leg.loc, src };
    return { time: r.pkg.putIntoTripTime || null, leg: null, at: r.pkg.fromLocationId, src: 'pkg' };
  }

  const shipOf = (r) => r.ship || (r.ship = hubShip(r));

  /* ---------- Kiện ĐẾN kho: mốc nhận & rã tại kho đang kiểm tra ---------- */
  /** Kiện đến kho đang kiểm tra (kho nhận = kho mình, kho gửi là kho khác) */
  const isIncoming = (r) => String(r.pkg.toLocationId) === String(r.hubId) && String(r.pkg.fromLocationId) !== String(r.hubId);
  /** Mốc NHẬN kiện tại kho mình = lần dỡ kiện (DROPOFF*) mới nhất tại kho; dự phòng arrivalTime */
  function hubRecv(r) {
    const legs = (r.d && r.d.legs) || [];
    const leg = legs.find((l) => /^DROPOFF/.test(l.act || '') && String(l.loc) === String(r.hubId));
    if (leg) return { time: leg.time, leg };
    if (isIncoming(r) && r.pkg.arrivalTime && r.pkg.status !== 'TRANSPORTING') return { time: r.pkg.arrivalTime, leg: null };
    return { time: null, leg: null };
  }
  /** Mốc RÃ kiện = unpackTime của kiện; dự phòng giờ rã đơn sớm nhất; kiện kết thúc dùng completedTime */
  function hubUnpack(r) {
    const p = r.pkg, u = r.d && r.d.unpack;
    return { time: p.unpackTime || (u && u.time) || (p.status === 'COMPLETED' ? p.completedTime : null), by: u ? u.by : '' };
  }
  /** Các mốc camera theo chiều kiện: rời kho => Đóng + Xuất; đến kho => Nhận + Rã (camera của kho mình) */
  function camEvents(r) {
    if (isIncoming(r) && r.pkg.status === 'TRANSPORTING') {
      const hp = hubPass(r) || {};
      // Xe tới: từ 30s trước khi tới; Xe rời: N phút TRƯỚC khi rời (xe đang ở dock) — đều dùng camera NHẬN kiện
      return [{ kind: 'arrive', cam: 'recv', time: hp.arrival || null },
        { kind: 'depart', cam: 'recv', time: hp.departure || null, before: true }];
    }
    if (isIncoming(r)) return [{ kind: 'recv', time: hubRecv(r).time }, { kind: 'unpack', time: hubUnpack(r).time }];
    const sh = shipOf(r);
    return [{ kind: 'pack', time: r.pkg.packTime || r.pkg.createdTime }, { kind: 'ship', time: sh.src === 'hub' ? sh.time : null }];
  }
  /** Kiện đến kho quá N ngày vẫn đang luân chuyển => phiếu Kiện thất lạc; còn lại => phiếu Kiện thiếu đơn */
  const ticketTypeOf = (r) => (isIncoming(r) && r.pkg.status === 'TRANSPORTING' ? 'kien_that_lac' : 'kien_thieu_don');
  const ticketUrlOf = (r) => CFG.TICKET_BASE + ticketTypeOf(r);
  /** Mốc dùng để mở camera: sự kiện "before" (xe rời) lùi N phút để thấy đoạn xe đang đỗ ở dock */
  const evIso = (e) => (!e.time ? null : e.before
    ? new Date(new Date(e.time).getTime() - PREF.win * 60000 + CFG.CAM_OFFSET_SEC * 1000).toISOString() : e.time);
  const evCams = (r, e) => camsOf(r.hubId, e.cam || e.kind);
  const TICKET_NAME = { kien_that_lac: 'Kiện hàng bị thất lạc', kien_thieu_don: 'Kiện hàng bị thiếu đơn' };

  /** Hành trình theo thứ tự thời gian: 22392000 → 21123000 → 1121 */
  function routePath(d, pkg) {
    const seq = [pkg.fromLocationId];
    [...(d.legs || [])].reverse().forEach((l) => { if (l.loc && seq[seq.length - 1] !== l.loc) seq.push(l.loc); });
    return seq.join(' → ');
  }
  const actText = (a) => (/^PICKUP/.test(a) ? 'Lấy kiện lên xe' : /^DROPOFF/.test(a) ? 'Dỡ kiện xuống kho' : a || '');

  async function pool(list, limit, worker) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
      while (i < list.length) { const idx = i++; await worker(list[idx], idx); }
    }));
  }

  /**
   * NHẢ MÃ   : kiện COMPLETED nhưng còn đơn PACKED
   * THẤT LẠC : đã XUẤT TẠI KHO KIỂM TRA ≥ N ngày (xác nhận sau khi có lịch sử chuyến), status còn TRANSPORTING/RECEIVED/UNPACKING
   */
  function preClassify(pkg, lostDays) {
    if (pkg.status === 'COMPLETED') return 'NHA_MA';
    // Ứng viên: đã lên xe & tạo kiện ≥ N ngày (mốc xuất tại kho kiểm tra sẽ được xác định sau khi có lịch sử chuyến)
    if (pkg.putIntoTripTime && ['TRANSPORTING', 'RECEIVED', 'UNPACKING'].includes(pkg.status)
        && hoursSince(pkg.packTime || pkg.createdTime) >= lostDays * 24) return 'THAT_LAC';
    return null;
  }

  async function scan(opts, onProgress) {
    const hubId = getHubId();
    if (!hubId) throw new Error('Không xác định được kho đang làm việc.');
    const dk = opts.direction === 'to' ? 'toLocation' : 'fromLocation';
    const q = { [dk + 'Id']: hubId, [dk + 'Type']: 'GHN_HUB', fromCreatedTime: opts.from, toCreatedTime: opts.to };
    const pkgs = await fetchAllPackages(q, onProgress);
    const cands = pkgs.map((p) => ({ p, type: preClassify(p, opts.lostDays) })).filter((x) => x.type);
    const results = [];
    let done = 0, hit = 0, itemsOnly = 0, full = 0;
    await pool(cands, CFG.CONCURRENCY, async ({ p, type }) => {
      const plan = cachePlan(p);
      let d;
      if (plan.mode === 'hit') { d = plan.d; hit++; }
      else if (plan.mode === 'items') { d = await refreshItems(p.code, plan.d); itemsOnly++; if (!d.error) cacheSet(p, d); }
      else { d = await fetchDetail(p.code); full++; if (!d.error) cacheSet(p, d); }
      done++;
      onProgress(`Kiểm tra kiện ${done}/${cands.length} · lưu sẵn ${hit} · chỉ kiểm đơn ${itemsOnly} · tải đủ ${full}`, done / cands.length);
      if (type === 'NHA_MA' && !d.items.length) return;
      // Đã nhận/đang rã tại kho đích mà mọi đơn đã rã => chỉ là chưa đóng kiện, không phải thất lạc
      if (type === 'THAT_LAC' && p.status !== 'TRANSPORTING' && d.totalItems > 0 && !d.items.length) return;
      const ghost = type === 'THAT_LAC' && d.totalItems > 0 && !d.items.length; // kiện treo: đơn đã rã hết
      const rec = { type, pkg: p, d, items: d.items, totalItems: d.totalItems, error: d.error, hubId, ghost };
      rec.ship = hubShip(rec);
      // Thất lạc: tính đủ N ngày từ mốc XUẤT TẠI KHO KIỂM TRA
      if (type === 'THAT_LAC' && (!rec.ship.time || hoursSince(rec.ship.time) < opts.lostDays * 24)) return;
      // Kiện đến kho đang luân chuyển: lấy giờ xe tới/rời thực tế tại kho mình
      if (type === 'THAT_LAC' && isIncoming(rec) && p.status === 'TRANSPORTING') {
        try { await hubPassOf(rec); } catch (e) { /* bỏ qua */ }
      }
      results.push(rec);
    });
    cacheFlush();
    results.sort((a, b) => (a.type === b.type ? 0 : a.type === 'THAT_LAC' ? -1 : 1)
      || new Date((a.ship && a.ship.time) || a.pkg.createdTime) - new Date((b.ship && b.ship.time) || b.pkg.createdTime));
    return { scanned: pkgs.length, candidates: cands.length, cacheHit: hit, itemsOnly, full, results };
  }

  /* =====================================================================
   * 6. GIAO DIỆN — đồng bộ ngôn ngữ thiết kế với "Backlog LC & quá hạn" (#lcbl)
   *    Hiệu năng: KHÔNG dùng backdrop-filter (gây giật khi mở lịch/cuộn); nền gradient gần đục,
   *    lưới phân trang (tối đa 25 thẻ/trang) => mượt.
   * ===================================================================== */
  const CSS = `
  #tmnm{position:fixed;inset:0;z-index:2147483000;display:none;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,sans-serif;color:#1d1d1f}
  #tmnm.on{display:block}
  #tmnm *{box-sizing:border-box}
  #tmnm .bg{position:absolute;inset:0;background:
     radial-gradient(1200px 600px at 10% 0%,rgba(255,140,60,.35),transparent 60%),
     radial-gradient(900px 600px at 100% 100%,rgba(10,132,255,.30),transparent 60%),
     rgba(240,242,247,.97)} /* không dùng backdrop-filter: tránh vẽ lại toàn màn hình khi mở lịch */
  #tmnm .wrap{position:relative;height:100%;display:flex;flex-direction:column;padding:14px 18px;gap:10px}
  #tmnm .glass{background:linear-gradient(135deg,rgba(255,255,255,.72),rgba(255,255,255,.42));border:1px solid rgba(255,255,255,.75);border-radius:18px;
     box-shadow:0 8px 32px rgba(31,38,64,.12),inset 0 1px 0 rgba(255,255,255,.9),inset 0 -1px 0 rgba(255,255,255,.25)}
  #tmnm .bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 12px}
  #tmnm .ttl{font-weight:700;font-size:16px;margin-right:6px;letter-spacing:-.2px}
  #tmnm .ttl small{display:block;font-weight:500;font-size:11px;color:#6e6e73}
  #tmnm select,#tmnm input{height:32px;border-radius:10px;border:1px solid rgba(0,0,0,.08);background:rgba(255,255,255,.7);padding:0 10px;font-size:13px;outline:none;font-family:inherit}
  #tmnm input:focus,#tmnm select:focus{border-color:#0a84ff;box-shadow:0 0 0 3px rgba(10,132,255,.18)}
  #tmnm input[type=number]{width:62px}
  #tmnm input[type=date]{width:138px;cursor:pointer}
  #tmnm .lb{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:600;color:#3a3a3c}
  #tmnm .btn{height:32px;border-radius:999px;padding:0 14px;font-size:13px;font-weight:600;cursor:pointer;color:#1d1d1f;text-decoration:none;display:inline-flex;align-items:center;gap:4px;
     background:rgba(255,255,255,.65);border:1px solid rgba(255,255,255,.9);box-shadow:0 2px 8px rgba(0,0,0,.06),inset 0 1px 0 #fff;transition:transform .12s,box-shadow .12s;font-family:inherit}
  #tmnm .btn:hover{transform:translateY(-1px);box-shadow:0 6px 16px rgba(0,0,0,.10),inset 0 1px 0 #fff}
  #tmnm .btn:active{transform:translateY(0) scale(.97)}
  #tmnm .btn:disabled{opacity:.55;cursor:default;transform:none}
  #tmnm .btn.pri{background:linear-gradient(180deg,#ff8a3d,#f26522);color:#fff;border-color:rgba(255,255,255,.4)}
  #tmnm .btn.cam{background:linear-gradient(180deg,#3d9bff,#0a84ff);color:#fff;border-color:rgba(255,255,255,.4)}
  #tmnm .btn.cam.dis{background:rgba(142,142,147,.35);pointer-events:none}
  #tmnm .btn.sm{height:26px;padding:0 10px;font-size:12px}
  #tmnm .money.m2{grid-template-columns:1.5fr 1fr 1fr}
  #tmnm .money span{padding:3px 6px}
  #tmnm .v-ver{font-size:11px;font-weight:600;color:#6e6e73;background:rgba(118,118,128,.12);border-radius:999px;padding:1px 8px;margin-left:4px;cursor:pointer;vertical-align:middle}
  #tmnm .v-ver:hover{background:rgba(118,118,128,.22)}
  #tmnm .btn.upd{background:linear-gradient(180deg,#34c759,#1f9d45);color:#fff;border-color:rgba(255,255,255,.4);animation:tmnmPulse 1.8s infinite}
  @keyframes tmnmPulse{0%,100%{box-shadow:0 0 0 0 rgba(52,199,89,.45)}50%{box-shadow:0 0 0 7px rgba(52,199,89,0)}}
  #tmnm .btn.tk{background:linear-gradient(180deg,#ff8a3d,#f26522);color:#fff;border-color:rgba(255,255,255,.4)}
  #tmnm .x{margin-left:auto;width:32px;padding:0;justify-content:center;font-size:16px}
  #tmnm .seg{display:inline-flex;background:rgba(118,118,128,.12);border-radius:999px;padding:2px}
  #tmnm .seg button{border:0;background:transparent;border-radius:999px;height:28px;padding:0 12px;font-size:12px;font-weight:600;cursor:pointer;color:#3a3a3c;font-family:inherit;transition:background .2s,box-shadow .2s}
  #tmnm .seg button.act{background:#fff;box-shadow:0 2px 6px rgba(0,0,0,.12)}
  #tmnm .seg button:hover:not(.act){background:rgba(255,255,255,.55)}
  #tmnm .stats{display:flex;gap:8px;flex-wrap:wrap}
  #tmnm .stat{padding:8px 14px;min-width:110px;transition:transform .2s cubic-bezier(.2,.8,.2,1)}
  #tmnm .stat:hover{transform:translateY(-3px)}
  #tmnm .stat b{display:block;font-size:20px;letter-spacing:-.4px}
  #tmnm .stat span{font-size:11px;color:#6e6e73;text-transform:uppercase;letter-spacing:.3px}
  #tmnm .stat.red b{color:#ff3b30} #tmnm .stat.blue b{color:#0a84ff} #tmnm .stat.org b{color:#ff6a00}
  #tmnm .msg{font-size:12px;color:#6e6e73;padding:0 4px;display:flex;align-items:center;gap:8px;min-height:16px}
  #tmnm .pb{width:120px;height:6px;border-radius:9px;background:rgba(0,0,0,.08);overflow:hidden;display:none}
  #tmnm .pb.on{display:block} #tmnm .pb i{display:block;height:100%;width:0;background:linear-gradient(90deg,#ff8a3d,#f26522);transition:width .2s}
  #tmnm .grid{flex:1;min-height:0;display:grid;gap:12px;padding:4px}
  #tmnm .card{display:flex;flex-direction:column;min-height:0;overflow:hidden;padding:10px 12px;border-radius:16px;position:relative;
     transition:transform .22s cubic-bezier(.2,.8,.2,1),box-shadow .22s;z-index:0}
  #tmnm .card::before{content:"";position:absolute;left:0;top:10px;bottom:10px;width:4px;border-radius:0 4px 4px 0;background:var(--c);transition:width .22s}
  #tmnm .card:hover{transform:translateY(-4px);z-index:2;background:linear-gradient(135deg,rgba(255,255,255,.92),rgba(255,255,255,.66));box-shadow:0 18px 40px rgba(31,38,64,.20),inset 0 1px 0 #fff}
  #tmnm .card:hover::before{width:6px}
  #tmnm .card.lost{box-shadow:0 8px 32px rgba(255,59,48,.18),inset 0 0 0 1.5px rgba(255,59,48,.35),inset 0 1px 0 #fff}
  #tmnm .ch{display:flex;align-items:center;gap:6px;min-width:0;flex:none}
  #tmnm .ch .tag{flex:none} #tmnm .ch .tag.s{flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
  #tmnm .code{font-weight:700;font-size:14px;letter-spacing:.2px;color:#1d1d1f;text-decoration:none;white-space:nowrap}
  #tmnm .code:hover{color:#f26522}
  #tmnm .tag{font-size:10.5px;font-weight:700;border-radius:999px;padding:2px 8px;color:#fff;background:var(--c)}
  #tmnm .tag.s{background:#8e8e93}
  #tmnm .ch .cp1{margin-left:auto;flex:none;width:26px;height:26px;padding:0;justify-content:center;font-size:13px}
  #tmnm .cb{flex:1;min-height:0;overflow:auto;margin-top:4px;font-size:12px;line-height:1.45;scrollbar-width:thin}
  #tmnm .cb .r{display:flex;gap:6px;margin:1px 0} #tmnm .cb .k{color:#8e8e93;min-width:74px;flex:none} #tmnm .cb .v{word-break:break-word}
  #tmnm .cb .v b{font-weight:600}
  #tmnm .od{margin-top:5px;padding:5px 8px;border-radius:10px;background:rgba(255,255,255,.6);font-family:"SF Mono",Consolas,monospace;font-size:11.5px;word-break:break-all}
  #tmnm .money{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;margin-top:6px;flex:none}
  #tmnm .money b{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #tmnm .money span{background:rgba(255,255,255,.55);border-radius:10px;padding:4px 6px;display:flex;flex-direction:column}
  #tmnm .money i{font-style:normal;font-size:10px;color:#8e8e93;text-transform:uppercase}
  #tmnm .money b{font-size:12.5px} #tmnm .money b.red{color:#ff3b30}
  #tmnm .acts{display:flex;gap:6px;margin-top:6px;flex:none}
  #tmnm .acts .btn{flex:1;justify-content:center}
  #tmnm .g5 .card{padding:8px 10px} #tmnm .g5 .cb{font-size:11px} #tmnm .g5 .code{font-size:12.5px} #tmnm .g5 .cb .k{min-width:62px}
  #tmnm .g5 .money b{font-size:10.5px} #tmnm .g5 .money i{font-size:9px} #tmnm .g5 .acts .btn{font-size:11px;padding:0 6px}
  #tmnm .pager{display:flex;align-items:center;justify-content:center;gap:8px;padding:6px;font-size:12px;font-weight:600}
  #tmnm .empty{grid-column:1/-1;grid-row:1/-1;align-self:center;text-align:center;color:#6e6e73;font-size:14px}
  #tmnm .pop{display:none;position:absolute;top:70px;right:18px;width:440px;max-width:calc(100% - 36px);z-index:10;padding:12px 14px;transform-origin:top right}
  #tmnm .pop.on{display:block;background:linear-gradient(135deg,rgba(255,255,255,.96),rgba(255,255,255,.88));box-shadow:0 18px 48px rgba(31,38,64,.22),inset 0 1px 0 #fff;animation:tmnmPop .2s cubic-bezier(.2,.8,.2,1) both}
  #tmnm .pop h4{margin:0 0 8px;font-size:14px}
  #tmnm .pop{max-height:calc(100% - 90px);overflow:auto}
  #tmnm .camhd{display:flex;align-items:baseline;gap:8px;margin:6px 0 4px;font-size:12.5px}
  #tmnm .camhd span{font-size:11px;color:#8e8e93}
  #tmnm .camlist{display:flex;flex-wrap:wrap;gap:5px;min-height:28px;padding:6px;border-radius:12px;background:rgba(118,118,128,.08)}
  #tmnm .camvr{width:100%;font-size:10.5px;color:#6e6e73;font-weight:600;margin-top:2px}
  #tmnm .camchip{display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 4px 0 10px;border-radius:999px;border:1px solid rgba(0,0,0,.08);background:#fff;font-size:12px;font-weight:600;cursor:pointer;user-select:none}
  #tmnm .camchip.on{background:linear-gradient(180deg,#ff8a3d,#f26522);color:#fff;border-color:transparent}
  #tmnm .camchip a{display:inline-flex;width:20px;height:20px;align-items:center;justify-content:center;border-radius:50%;text-decoration:none;font-size:11px;background:rgba(0,0,0,.06);color:inherit}
  #tmnm .camchip.on a{background:rgba(255,255,255,.25)}
  #tmnm .caminfo{font-size:11px;color:#6e6e73;margin-top:4px}
  #tmnm .pop label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:#6e6e73;margin-bottom:8px}
  #tmnm .pop input{width:100%}
  #tmnm .pop .row{display:flex;gap:8px} #tmnm .pop .row label{flex:1}
  #tmnm .toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);padding:10px 16px;border-radius:999px;font-size:13px;font-weight:600;opacity:0;transition:opacity .2s;pointer-events:none;
     background:rgba(29,29,31,.88);color:#fff}
  #tmnm .toast.on{opacity:1}
  #tmnm.on .wrap{animation:tmnmWrap .28s cubic-bezier(.2,.8,.2,1) both}
  #tmnm.on .bg{animation:tmnmFade .25s ease both}
  #tmnm .grid.enter .card{animation:tmnmIn .38s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i) * 22ms)}
  @keyframes tmnmWrap{from{opacity:0;transform:scale(.985)}to{opacity:1;transform:none}}
  @keyframes tmnmFade{from{opacity:0}to{opacity:1}}
  @keyframes tmnmIn{from{opacity:0;transform:translateY(10px) scale(.97)}to{opacity:1;transform:none}}
  @keyframes tmnmPop{from{opacity:0;transform:translateY(-6px) scale(.97)}to{opacity:1;transform:none}}
  @media (prefers-reduced-motion:reduce){#tmnm *{animation:none!important;transition:none!important}}
  `;

  const PREF = Object.assign({ range: 7, grid: 4, days: CFG.LOST_DAYS_DEFAULT, win: CFG.CAM_WINDOW_MIN_DEFAULT, dir: 'from' }, lsGet(CFG.PREF_KEY, {}));
  const ST = { results: [], filter: 'ALL', q: '', page: 0, scanning: false, scanned: 0 };
  const $ = (sel) => document.querySelector('#tmnm ' + sel);

  function mountUI() {
    if (document.getElementById('tmnm')) return;
    const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
    const root = document.createElement('div');
    root.id = 'tmnm';
    root.innerHTML = `
      <div class="bg"></div>
      <div class="wrap">
        <div class="glass bar">
          <div class="ttl">Nhả mã & Thất lạc kiện <span class="v-ver" title="Bấm để kiểm tra phiên bản mới">v${esc(VERSION)}</span><small>Kho <span class="hub"></span> · Kết thúc còn đơn chưa rã · Xuất ≥ N ngày chưa nhận/rã</small></div>
          <div class="seg s-range" title="Chọn nhanh khoảng ngày tạo kiện">
            <button data-d="1">Hôm nay</button><button data-d="3">3N</button><button data-d="7">7N</button><button data-d="14">14N</button><button data-d="30">30N</button>
          </div>
          <input type="date" class="f-from" title="Tạo kiện từ ngày">
          <span class="lb">→</span>
          <input type="date" class="f-to" title="Đến ngày">
          <select class="f-dir">
            <option value="from" ${PREF.dir === 'from' ? 'selected' : ''}>Kiện rời kho</option>
            <option value="to" ${PREF.dir === 'to' ? 'selected' : ''}>Kiện đến kho</option>
          </select>
          <span class="lb">Thất lạc ≥<input type="number" class="f-days" min="1" value="${PREF.days}">ngày</span>
          <button class="btn pri b-run">⟳ Quét dữ liệu</button>
          <div class="seg s-filter">
            <button data-f="ALL" class="act">Tất cả</button>
            <button data-f="THAT_LAC">Thất lạc</button>
            <button data-f="NHA_MA">Nhả mã</button>
          </div>
          <input class="f-q" placeholder="🔍 Mã kiện / mã đơn / kho" style="width:190px">
          <div class="seg s-grid">
            <button data-g="3">3×3</button><button data-g="4">4×4</button><button data-g="5">5×5</button>
          </div>
          <button class="btn b-csv">⬇ CSV</button>
          <button class="btn b-copy">⧉ Copy mã đơn</button>
          <button class="btn b-cfg" title="Cấu hình camera & playback">⚙︎ Camera</button>
          <button class="btn upd b-upd" style="display:none" title="Mở trang cập nhật của Tampermonkey"></button>
          <button class="btn x b-x" title="Đóng (Esc)">✕</button>
        </div>
        <div class="glass pop p-cfg">
          <h4>⚙︎ Camera kho <span class="hub"></span></h4>
          <div class="camsec">
            <div class="camhd"><b>📦 Camera ĐÓNG kiện</b><span>chọn 1 hoặc nhiều</span></div>
            <div class="camlist c-list" data-kind="pack"></div>
            <div class="camhd"><b>🚚 Camera XUẤT kiện</b><span>chọn 1 hoặc nhiều</span></div>
            <div class="camlist c-list" data-kind="ship"></div>
            <div class="camhd"><b>📥 Camera NHẬN kiện</b><span>kiện đến kho · chọn 1 hoặc nhiều</span></div>
            <div class="camlist c-list" data-kind="recv"></div>
            <div class="camhd"><b>🗃️ Camera RÃ kiện</b><span>kiện đến kho · chọn 1 hoặc nhiều</span></div>
            <div class="camlist c-list" data-kind="unpack"></div>
            <div class="caminfo c-catinfo"></div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 8px">
              <button class="btn sm b-cat" type="button" title="Mở trang camera của kho để script ghi lại danh sách đầu ghi & camera">⟳ Tải danh sách camera của kho</button>
            </div>
            <label>Hoặc thêm tay: dán link 1 camera (…/detail?vrId=…&cameraId=…)
              <span style="display:flex;gap:6px"><input class="c-link" style="flex:1"><button class="btn sm b-addp" type="button">+ Đóng</button><button class="btn sm b-adds" type="button">+ Xuất</button><button class="btn sm b-addr" type="button">+ Nhận</button><button class="btn sm b-addu" type="button">+ Rã</button></span></label>
          </div>
          <div class="row">
            <label>Độ dài playback (phút)<input type="number" class="c-win" min="1" value="${PREF.win}"></label>
            <label>Bắt đầu trước sự kiện<input value="${CFG.CAM_OFFSET_SEC} giây" disabled></label>
          </div>
          <label>Chia sẻ đánh dấu camera cho MSNV (người xử lý phiếu; cách nhau dấu phẩy, để trống = không chia sẻ)<input class="c-share" placeholder="VD: 3149564, 3161932"></label>
          <label style="flex-direction:row;align-items:center;gap:6px;color:#3a3a3c;font-weight:600"><input type="checkbox" class="c-autobm" style="width:auto;height:auto"> Khi bấm 📝 Báo phiếu: tự tạo đánh dấu cam đóng/xuất kiện & điền link đánh dấu vào phiếu</label>
          <div style="display:flex;gap:8px;justify-content:flex-end;align-items:center">
            <button class="btn sm b-cache" style="margin-right:auto" title="Xoá dữ liệu đã lưu để lần quét sau tải lại toàn bộ">🗑 Xoá bộ nhớ đệm (<span class="c-n">0</span> kiện)</button>
            <button class="btn sm b-cfg-close">Huỷ</button><button class="btn sm pri b-cfg-save">Lưu</button>
          </div>
        </div>
        <div class="stats">
          <div class="glass stat"><b class="v-scan">0</b><span>Kiện đã quét</span></div>
          <div class="glass stat red"><b class="v-lost">0</b><span>Thất lạc kiện</span></div>
          <div class="glass stat org"><b class="v-nm">0</b><span>Kiện nhả mã</span></div>
          <div class="glass stat blue"><b class="v-od">0</b><span>Đơn chưa rã</span></div>
          <div class="glass stat"><b class="v-old">—</b><span>Xuất lâu nhất</span></div>
        </div>
        <div class="msg"><span class="m-txt">Chọn khoảng thời gian rồi bấm “Quét dữ liệu”.</span><span class="pb"><i></i></span></div>
        <div class="grid"></div>
        <div class="glass pager">
          <button class="btn sm b-prev">‹ Trước</button><span class="p-info">Trang 1/1</span><button class="btn sm b-next">Sau ›</button>
        </div>
      </div>
      <div class="toast"></div>`;
    document.body.appendChild(root);
    bindUI(root);
    setRange(PREF.range);
    syncSeg();
  }

  function bindUI(root) {
    $('.b-x').onclick = closeUI;
    $('.b-upd').onclick = doUpdate;
    $('.v-ver').onclick = () => refreshUpdateUI(true);
    $('.b-run').onclick = runScan;
    $('.b-csv').onclick = exportCSV;
    $('.b-copy').onclick = copyAllOrders;
    $('.b-cfg').onclick = openCfg;
    $('.b-cfg-close').onclick = () => $('.p-cfg').classList.remove('on');
    $('.b-cfg-save').onclick = saveCfg;
    $('.b-cache').onclick = () => { cacheClear(); $('.c-n').textContent = '0'; toast('✓ Đã xoá bộ nhớ đệm'); };
    // Bật/tắt camera bằng cách bấm chip (uỷ quyền sự kiện)
    root.querySelectorAll('.c-list').forEach((box) => box.addEventListener('click', (e) => {
      if (e.target.closest('a')) return; // nút 👁 xem thử camera
      const chip = e.target.closest('.camchip'); if (!chip) return;
      const kind = box.dataset.kind, key = chip.dataset.vr + '|' + chip.dataset.cam;
      const arr = CAM_EDIT[kind];
      const i = arr.findIndex((c) => c.vrId + '|' + c.cameraId === key);
      if (i >= 0) arr.splice(i, 1); else arr.push({ vrId: chip.dataset.vr, cameraId: chip.dataset.cam });
      renderCamLists();
    }));
    const addFromLink = (kind) => {
      try {
        const u = new URL($('.c-link').value.trim());
        const vrId = u.searchParams.get('vrId'), cameraId = u.searchParams.get('cameraId');
        if (!vrId || !cameraId) throw new Error();
        if (!CAM_EDIT[kind].some((c) => c.vrId === vrId && String(c.cameraId) === cameraId)) CAM_EDIT[kind].push({ vrId, cameraId });
        $('.c-link').value = ''; renderCamLists();
      } catch (err) { toast('⚠️ Link chưa đúng — cần có vrId & cameraId'); }
    };
    $('.b-addp').onclick = () => addFromLink('pack');
    $('.b-adds').onclick = () => addFromLink('ship');
    $('.b-addr').onclick = () => addFromLink('recv');
    $('.b-addu').onclick = () => addFromLink('unpack');
    $('.b-cat').onclick = () => {
      const w = window.open(`/camera/watch/${getHubId()}`, 'tmnm-catalog');
      if (!w) return toast('✕ Trình duyệt chặn mở tab — cho phép popup với nhanh.ghn.vn');
      toast('Đang mở trang camera để ghi danh sách…');
    };
    // Tab camera ghi danh mục vào localStorage (cùng origin) => cập nhật danh sách ngay
    window.addEventListener('storage', (e) => { if (e.key === CAT_KEY && $('.p-cfg').classList.contains('on')) { renderCamLists(); toast('✓ Đã cập nhật danh sách camera'); } });
    $('.s-range').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setRange(+b.dataset.d); });
    // Chọn ngày thủ công => bỏ đánh dấu nút khoảng nhanh
    ['.f-from', '.f-to'].forEach((k) => $(k).addEventListener('change', () => { PREF.range = 0; syncRange(); }));
    $('.f-dir').onchange = (e) => { PREF.dir = e.target.value; lsSet(CFG.PREF_KEY, PREF); };
    $('.f-days').onchange = (e) => { PREF.days = Math.max(1, +e.target.value || CFG.LOST_DAYS_DEFAULT); lsSet(CFG.PREF_KEY, PREF); };
    $('.s-filter').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      ST.filter = b.dataset.f; ST.page = 0; syncSeg(); render(true);
    });
    $('.s-grid').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      PREF.grid = +b.dataset.g; lsSet(CFG.PREF_KEY, PREF); ST.page = 0; syncSeg(); render(true);
    });
    let qt;
    $('.f-q').addEventListener('input', (e) => { clearTimeout(qt); qt = setTimeout(() => { ST.q = e.target.value.trim().toUpperCase(); ST.page = 0; render(true); }, 200); });
    $('.b-prev').onclick = () => go(-1);
    $('.b-next').onclick = () => go(1);
    // Uỷ quyền sự kiện cho toàn bộ lưới thẻ
    $('.grid').addEventListener('click', (e) => {
      const tk = e.target.closest('[data-ticket]');
      if (tk) { const r = ST.results.find((x) => x.pkg.code === tk.dataset.ticket); if (r) openTicket(r); return; }
      const bmA = e.target.closest('[data-bm]');
      if (bmA) { e.preventDefault(); const r = ST.results.find((x) => x.pkg.code === bmA.dataset.bm); if (r) startBookmarkJob(r, 'none'); return; }
      const c = e.target.closest('[data-copy]');
      if (c) copyText(c.dataset.copy, c.dataset.msg || 'Đã copy');
    });
    let rz;
    window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (root.classList.contains('on')) render(false); }, 200); });
    document.addEventListener('keydown', (e) => {
      if (!root.classList.contains('on')) return;
      if (e.key === 'Escape') { if ($('.p-cfg').classList.contains('on')) $('.p-cfg').classList.remove('on'); else closeUI(); }
      if (e.target.matches('input,select')) return;
      if (e.key === 'ArrowLeft') go(-1);
      if (e.key === 'ArrowRight') go(1);
    });
  }

  /** Khoảng nhanh: N ngày gần nhất tính cả hôm nay (giờ VN) */
  function setRange(nDays) {
    const today = toInputVN(new Date()).slice(0, 10);
    const from = toInputVN(new Date(Date.now() - (nDays - 1) * 86400000)).slice(0, 10);
    $('.f-from').value = from; $('.f-to').value = today;
    PREF.range = nDays; lsSet(CFG.PREF_KEY, PREF);
    syncRange();
  }
  function syncRange() {
    document.querySelectorAll('#tmnm .s-range button').forEach((b) => b.classList.toggle('act', +b.dataset.d === PREF.range));
  }

  function syncSeg() {
    document.querySelectorAll('#tmnm .s-filter button').forEach((b) => b.classList.toggle('act', b.dataset.f === ST.filter));
    document.querySelectorAll('#tmnm .s-grid button').forEach((b) => b.classList.toggle('act', +b.dataset.g === PREF.grid));
  }

  /**
   * Chống giật: một script khác (bảng COD/UA/TTS…) ghi lại các ô "ghn-token-badge*"
   * mỗi 800ms, mỗi lần chặn luồng chính ~150ms (đã đo: gỡ ô token => 0ms long task).
   * Khi Nhả mã đang mở (che toàn màn hình) => tạm đổi id các ô đó để vòng lặp kia bỏ qua;
   * đóng Nhả mã => trả lại id như cũ. Không sửa/xoá gì của script kia.
   */
  const HOLD = 'tmnm-hold-';
  function holdForeignBadges(on) {
    if (on) document.querySelectorAll('[id^="ghn-token-badge"]').forEach((e) => { e.id = HOLD + e.id; });
    else document.querySelectorAll(`[id^="${HOLD}"]`).forEach((e) => { e.id = e.id.slice(HOLD.length); });
  }

  function openUI() {
    mountUI();
    holdForeignBadges(true);
    document.querySelectorAll('#tmnm .hub').forEach((h) => (h.textContent = getHubId() || '?'));
    document.getElementById('tmnm').classList.add('on');
    document.documentElement.style.overflow = 'hidden';
    render(false);
    refreshUpdateUI(false); // kiểm tra bản mới (lưu 3 giờ)
  }
  function closeUI() {
    const r = document.getElementById('tmnm');
    if (r) r.classList.remove('on');
    holdForeignBadges(false);
    document.documentElement.style.overflow = '';
    if (location.hash === CFG.OPEN_HASH) history.replaceState(null, '', location.pathname + location.search);
  }

  /* ---------- Cập nhật phiên bản (GitHub) ----------
   * Đọc @version của file trên GitHub (raw.githubusercontent.com cho phép đọc chéo trang),
   * lưu kết quả 3 giờ để không gọi liên tục. Có bản mới => hiện nút "⬆ Cập nhật vX" trên thanh công cụ.
   * Bấm nút => mở link .user.js => Tampermonkey hiện trang Cập nhật (người dùng bấm "Cập nhật").
   */
  const UPDATE_URL = 'https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-nha-ma-that-lac.user.js';
  const UPD_KEY = 'tm_ghn_nm_update_v1';
  /** So sánh phiên bản dạng 4.10.2 > 4.9.9 */
  function newer(a, b) {
    const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0; }
    return false;
  }
  async function checkUpdate(force) {
    const c = lsGet(UPD_KEY, null);
    if (!force && c && Date.now() - c.t < 3 * 3600000) return c.latest;
    try {
      const r = await fetch(UPDATE_URL + '?t=' + Date.now(), { cache: 'no-store' });
      const m = (await r.text()).match(/@version\s+(\S+)/);
      if (!m) throw new Error('không đọc được phiên bản');
      lsSet(UPD_KEY, { t: Date.now(), latest: m[1] });
      return m[1];
    } catch (e) { console.warn('[tmnm] check update', e); return c ? c.latest : null; }
  }
  /** Cập nhật nút trên thanh công cụ theo kết quả kiểm tra */
  async function refreshUpdateUI(force) {
    const btn = $('.b-upd'), ver = $('.v-ver');
    if (!btn) return;
    if (force) ver.textContent = 'v' + VERSION + ' · đang kiểm tra…';
    const latest = await checkUpdate(force);
    const has = latest && newer(latest, VERSION);
    btn.style.display = has ? '' : 'none';
    btn.textContent = has ? `⬆ Cập nhật v${latest}` : '';
    ver.textContent = 'v' + VERSION + (has ? ` · có bản mới v${latest}` : latest ? ' · mới nhất' : '');
    if (force) toast(has ? `Có bản mới v${latest} — bấm "⬆ Cập nhật"` : latest ? `✓ Đang dùng bản mới nhất v${VERSION}` : '✕ Không kiểm tra được (mạng?)');
    // Báo 1 lần cho mỗi bản mới khi mở giao diện
    if (has && !force) { const k = 'tm_ghn_nm_upd_seen'; if (localStorage.getItem(k) !== latest) { localStorage.setItem(k, latest); toast(`🔔 Có bản mới v${latest} — bấm "⬆ Cập nhật" trên thanh công cụ`); } }
  }
  function doUpdate() {
    window.open(UPDATE_URL, '_blank');
    toast('Tampermonkey mở trang cập nhật → bấm "Cập nhật", rồi tải lại trang (F5)');
    lsSet(UPD_KEY, null);
  }

  /* ---------- Tiến độ (throttle 1 lần/khung hình) ---------- */
  let pRaf = 0, pTxt = '', pVal = 0;
  function progress(txt, val) {
    pTxt = txt; pVal = val;
    if (pRaf) return;
    pRaf = requestAnimationFrame(() => {
      pRaf = 0;
      $('.m-txt').textContent = pTxt;
      const pb = $('.pb');
      pb.classList.toggle('on', ST.scanning);
      pb.firstElementChild.style.width = Math.round((pVal || 0) * 100) + '%';
    });
  }
  let tt;
  function toast(t) {
    const el = $('.toast'); el.textContent = t; el.classList.add('on');
    clearTimeout(tt); tt = setTimeout(() => el.classList.remove('on'), 1600);
  }

  async function runScan() {
    const opts = {
      from: $('.f-from').value && $('.f-from').value + 'T00:00', to: $('.f-to').value && $('.f-to').value + 'T23:59', direction: $('.f-dir').value,
      lostDays: Math.max(1, +$('.f-days').value || CFG.LOST_DAYS_DEFAULT),
    };
    if (!opts.from || !opts.to || opts.from >= opts.to) return toast('⚠️ Ngày bắt đầu phải ≤ ngày kết thúc');
    ST.scanning = true; $('.b-run').disabled = true; $('.b-run').textContent = '⏳ Đang quét…';
    ST.results = []; ST.page = 0; render(false);
    try {
      const t0 = Date.now();
      const r = await scan(opts, progress);
      ST.results = r.results; ST.scanned = r.scanned; ST.filter = 'ALL'; syncSeg();
      ST.scanning = false;
      // Request chi tiết: tải đủ ≈ 3 (đơn + chuyến + tài xế), chỉ kiểm đơn = 1, lưu sẵn = 0
      const used = r.full * 3 + r.itemsOnly, saved = r.cacheHit * 3 + r.itemsOnly * 2;
      progress(`✓ Quét ${r.scanned} kiện · ${r.candidates} cần kiểm: lưu sẵn ${r.cacheHit} · chỉ kiểm đơn ${r.itemsOnly} · tải đủ ${r.full} → ~${used} request (bớt ~${saved}) · ${((Date.now() - t0) / 1000).toFixed(1)}s · ${new Date().toLocaleTimeString('vi-VN')}`, 1);
      render(true);
    } catch (e) {
      console.error('[tmnm]', e);
      ST.scanning = false;
      progress('✕ ' + e.message, 0);
    } finally {
      $('.b-run').disabled = false; $('.b-run').textContent = '⟳ Quét dữ liệu';
    }
  }

  function filtered() {
    let R = ST.filter === 'ALL' ? ST.results : ST.results.filter((r) => r.type === ST.filter);
    if (ST.q) {
      R = R.filter((r) => r.pkg.code.includes(ST.q)
        || r.items.some((i) => String(i.orderCode).toUpperCase().includes(ST.q))
        || `${r.pkg.toLocationId} ${r.pkg.toLocationName} ${r.pkg.fromLocationName}`.toUpperCase().includes(ST.q));
    }
    return R;
  }
  function go(d) {
    const pages = Math.max(1, Math.ceil(filtered().length / (ST.per || PREF.grid * PREF.grid)));
    const np = Math.min(pages - 1, Math.max(0, ST.page + d));
    if (np !== ST.page) { ST.page = np; render(true); }
  }

  /** Vẽ KPI + 1 trang lưới (tối đa grid×grid thẻ) */
  function render(animate) {
    const R = ST.results;
    const lost = R.filter((r) => r.type === 'THAT_LAC');
    const nm = R.filter((r) => r.type === 'NHA_MA');
    $('.v-scan').textContent = ST.scanned.toLocaleString('vi-VN');
    $('.v-lost').textContent = lost.length;
    $('.v-nm').textContent = nm.length;
    $('.v-od').textContent = R.reduce((s, r) => s + r.items.length, 0).toLocaleString('vi-VN');
    const oldest = lost.length ? Math.max(...lost.map((r) => hoursSince(shipOf(r).time))) : 0;
    $('.v-old').textContent = oldest ? (oldest / 24).toFixed(1) + ' ngày' : '—';

    const n = PREF.grid;
    const grid = $('.grid');
    // Số hàng/trang tự co theo chiều cao màn hình để thẻ không bị cắt (thẻ cần ~176px, lưới 5 cột ~164px)
    const minH = n === 5 ? 164 : 176, gh = grid.clientHeight;
    const rows = gh ? Math.max(1, Math.min(n, Math.floor((gh + 12) / (minH + 12)))) : n;
    const per = n * rows;
    ST.per = per;
    const F = filtered();
    const pages = Math.max(1, Math.ceil(F.length / per));
    ST.page = Math.min(ST.page, pages - 1);
    grid.className = 'grid' + (n === 5 ? ' g5' : '') + (animate ? ' enter' : '');
    grid.style.gridTemplateColumns = `repeat(${n},minmax(0,1fr))`;
    grid.style.gridTemplateRows = `repeat(${rows},minmax(0,1fr))`;
    const slice = F.slice(ST.page * per, ST.page * per + per);
    grid.innerHTML = slice.length
      ? slice.map(cardHTML).join('')
      : `<div class="empty">${ST.scanning ? 'Đang quét dữ liệu…' : R.length ? 'Không có kiện khớp bộ lọc' : 'Chưa có dữ liệu — bấm “⟳ Quét dữ liệu”'}</div>`;
    $('.p-info').textContent = `Trang ${ST.page + 1}/${pages} · ${F.length} kiện`;
    $('.b-prev').disabled = ST.page === 0;
    $('.b-next').disabled = ST.page >= pages - 1;
  }

  function cardHTML(r, i) {
    const p = r.pkg, t = TYPE[r.type];
    const SH = shipOf(r), packIso = p.packTime || p.createdTime, shipIso = SH.time;
    const inc = isIncoming(r), RV = hubRecv(r), UN = hubUnpack(r), EV = camEvents(r);
    const tType = ticketTypeOf(r);
    const days = shipIso ? (hoursSince(shipIso) / 24) : null;
    const codes = r.items.map((x) => x.orderCode);
    const L = lastLeg(r.d || {}) || {};
    const noTrip = !L.trip && r.d && r.d.noTrip;
    const tile = (lbl, val, copyMsg) => `<span ${val ? `data-copy="${esc(val)}" data-msg="${copyMsg}" title="Bấm để copy: ${esc(val)}" style="cursor:copy"` : noTrip ? `title="${esc(r.d.noTrip)}"` : ''}><i>${lbl}</i><b ${noTrip ? 'style="color:#a05a00"' : ''}>${esc(val || (noTrip ? 'Không ghi nhận' : '—'))}</b></span>`;
    const camBtn = (url, txt) => `<a class="btn sm cam ${url ? '' : 'dis'}" href="${esc(url || '#')}" target="_blank" rel="noopener" title="${url ? 'Mở playback từ thời điểm − 30s' : 'Chưa cấu hình camera cho kho (⚙︎ Camera) hoặc thiếu thời gian'}">${txt}</a>`;
    return `
      <div class="glass card ${r.type === 'THAT_LAC' ? 'lost' : ''}" style="--c:${t.color};--i:${i}">
        <div class="ch">
          <a class="code" href="/ktc-van-tai/package/detail?packageCode=${esc(p.code)}" target="_blank" rel="noopener">${esc(p.code)}</a>
          <span class="tag">${t.label}</span>
          <span class="tag s">${esc(PKG_STATUS[p.status] || p.status)}</span>
          ${r.ghost ? '<span class="tag s" title="Mọi đơn đã rã nhưng kiện chưa được nhận/kết thúc">Kiện treo</span>' : ''}
          ${inc ? '<span class="tag s" style="background:#0a84ff" title="Kiện đến kho đang kiểm tra">Kiện đến</span>' : ''}
          <button class="btn cp1" data-copy="${esc(p.code)}" data-msg="Đã copy mã kiện" title="Copy mã kiện">⧉</button>
        </div>
        <div class="cb">
          ${inc
            ? `<div class="r"><span class="k">Kho gửi</span><span class="v"><b>${esc(p.fromLocationId)}</b> ${esc(p.fromLocationName)}${p.routeCode ? ' · tuyến ' + esc(p.routeCode) : ''}</span></div>
          <div class="r"><span class="k">Đóng kiện</span><span class="v">${fmtVN(packIso)}</span></div>
          <div class="r"><span class="k">Xuất kiện</span><span class="v">${fmtVN(shipIso)} tại ${esc(SH.at || p.fromLocationId)}${SH.leg && SH.leg.trip ? ' · ' + esc(SH.leg.trip) : ''}</span></div>
          ${p.status === 'TRANSPORTING' ? (() => { const hp = hubPass(r); if (!hp) return ''; return hp.passes
            ? `<div class="r"><span class="k">Chuyến qua kho</span><span class="v" style="color:#d70015;font-weight:600">${esc(hp.trip)} · ${esc(hp.plate || '')} · xe tới ${fmtVN(hp.arrival)} · rời ${fmtVN(hp.departure)} — kiện KHÔNG được dỡ</span></div>`
            : `<div class="r"><span class="k">Chuyến cuối</span><span class="v" style="color:#a05a00;font-weight:600">⚠ ${esc(hp.trip || '—')} không ghé kho ${esc(r.hubId)} (lịch trình: ${esc(hp.route || '—')})</span></div>`; })() : ''}
          <div class="r"><span class="k">Nhận kiện</span><span class="v"><b>${fmtVN(RV.time)}</b>${RV.leg && RV.leg.trip ? ' · chuyến ' + esc(RV.leg.trip) + (RV.leg.plate ? ' · ' + esc(RV.leg.plate) : '') : ''}</span></div>`
            : `<div class="r"><span class="k">Kho nhận</span><span class="v"><b>${esc(p.toLocationId)}</b> ${esc(p.toLocationName)}${p.routeCode ? ' · tuyến ' + esc(p.routeCode) : ''}</span></div>`}
          ${p.completedTime ? `<div class="r"><span class="k">Kết thúc</span><span class="v">${fmtVN(p.completedTime)}</span></div>` : ''}
          <div class="r"><span class="k">Người đóng</span><span class="v">${esc(p.createdById)} - ${esc(p.createdByName)}</span></div>
          ${L.trip ? `<div class="r"><span class="k">Tài xế</span><span class="v">${esc(L.driver)}${L.partner ? ' · ' + esc(L.partner) : ''}</span></div>
          ${L.tripStatus ? `<div class="r"><span class="k">Chuyến</span><span class="v">${esc(TRIP_STATUS[L.tripStatus] || L.tripStatus)}${L.departure ? ' · rời ' + fmtVN(L.departure) : ''}${L.arrival ? ' · đến ' + fmtVN(L.arrival) : ''}</span></div>` : ''}
          <div class="r"><span class="k">Mã CĐ đối tác</span><span class="v">${esc(L.ptrip)}</span></div>
          <div class="r"><span class="k">Sự kiện cuối</span><span class="v">${actText(L.act)} · ${esc(L.loc)} ${esc(L.locName)} · ${fmtVN(L.time)}</span></div>
          <div class="r"><span class="k">Hành trình</span><span class="v">${esc(routePath(r.d, p))}</span></div>` : ''}
          ${!L.trip && r.d && r.d.noTrip ? `<div class="r"><span class="k">Chuyến</span><span class="v" style="color:#a05a00;font-weight:600">⚠ ${esc(r.d.noTrip)}</span></div>` : ''}
          ${(() => { const bm = getBookmarks(p.code); const names = EV.map((e) => KINDS[e.kind].replace(' kiện', '').toLowerCase()).join('/');
            if (!bm) return `<div class="r"><span class="k">Đánh dấu</span><span class="v"><a href="#" data-bm="${esc(p.code)}" style="color:#0a84ff;font-weight:600">📌 Tạo đánh dấu cam ${names}</a></span></div>`;
            const a = (k) => { const t = KINDS[k].replace(' kiện', ''); return bm[k].length ? `${t}: ` + bm[k].map((x) => `<a href="${esc(x.url)}" target="_blank" rel="noopener" style="color:#0a84ff;font-weight:600">${esc(x.label || 'xem')} ✓</a>`).join(', ') : `<span style="color:#8e8e93">${t} ✕</span>`; };
            return `<div class="r"><span class="k">Đánh dấu</span><span class="v">📌 ${EV.map((e) => (bm[e.kind] ? a(e.kind) : '')).filter(Boolean).join(' · ')}</span></div>`; })()}
          ${r.d && r.d.unpack ? `<div class="r"><span class="k">Người rã</span><span class="v">${esc(r.d.unpack.by)} · ${fmtVN(r.d.unpack.time)}</span></div>` : ''}
          ${r.ghost ? `<div class="r"><span class="k">Lưu ý</span><span class="v" style="color:#a05a00;font-weight:600">⚠ Toàn bộ ${r.totalItems} đơn đã rã, kiện vẫn "${esc(PKG_STATUS[p.status] || p.status)}" — kiện treo trạng thái, cần kho nhận xác nhận & kết thúc kiện</span></div>` : ''}
          ${codes.length ? `<div class="od" data-copy="${esc(codes.join('\n'))}" data-msg="Đã copy ${codes.length} mã đơn" title="Bấm để copy">${codes.map(esc).join(', ')}</div>` : ''}
          ${r.error ? `<div class="r"><span class="k">Lỗi</span><span class="v" style="color:#ff3b30">${esc(r.error)}</span></div>` : ''}
        </div>
        <div class="money">
          ${inc && p.status === 'TRANSPORTING'
            ? (() => { const hp = hubPass(r) || {}; return `<span title="Xe chuyến ${esc(hp.trip || '')} tới kho ${esc(r.hubId)}: ${fmtVN(hp.arrival)}${hp.expected ? ' (dự kiến ' + fmtVN(hp.expected) + ')' : ''}"><i>Xe tới kho</i><b class="${hp.arrival ? 'red' : ''}">${hp.arrival ? fmtShort(hp.arrival) : (hp.trip && !hp.passes ? 'Không ghé' : 'Chưa tới')}</b></span>
          <span title="Xe rời kho ${esc(r.hubId)}: ${fmtVN(hp.departure)}"><i>Xe rời kho</i><b>${hp.departure ? fmtShort(hp.departure) : '—'}</b></span>`; })()
            : inc
            ? `<span title="Nhận tại kho ${esc(r.hubId)}: ${fmtVN(RV.time)}"><i>Nhận kiện</i><b>${RV.time ? fmtShort(RV.time) : (p.status === 'TRANSPORTING' ? 'Chưa nhận' : '—')}</b></span>
          <span title="Rã kiện: ${fmtVN(UN.time)}${UN.by ? ' · ' + esc(UN.by) : ''}"><i>Rã kiện</i><b>${UN.time ? fmtShort(UN.time) : 'Chưa rã'}</b></span>`
            : `<span title="${fmtVN(packIso)}"><i>Đóng kiện</i><b>${fmtShort(packIso)}</b></span>
          <span title="Xuất tại kho ${esc(SH.at || '')}: ${fmtVN(shipIso)}${SH.src === 'pkg' ? ' (chưa có lịch sử chuyến — dùng mốc lên chuyến của kiện)' : ''}"><i>Xuất kiện${SH.src === 'hub' ? '' : ' · ' + esc(SH.at || '')}</i><b>${fmtShort(shipIso)}</b></span>`}
          <span><i>Chưa rã · xuất</i><b class="${codes.length || days >= PREF.days ? 'red' : ''}">${codes.length}/${r.totalItems ?? '?'} · ${days == null ? '—' : days.toFixed(1) + 'n'}</b></span>
        </div>
        <div class="money m2">
          ${tile('Mã chuyến đi', L.trip, 'Đã copy mã chuyến')}
          ${tile('Biển số', L.plate, 'Đã copy biển số')}
          ${tile('SĐT tài xế', L.phone, 'Đã copy SĐT tài xế')}
        </div>
        <div class="acts">${EV.map((e) => camBtn(buildCamUrl(r.hubId, evIso(e), e.cam || e.kind, PREF.win), '▶ Cam ' + KINDS[e.kind].replace(' kiện', '').toLowerCase())).join('')}<button class="btn sm tk" data-ticket="${esc(p.code)}" title="Tạo đánh dấu camera (nếu bật) rồi mở phiếu ${TICKET_NAME[tType]} & điền sẵn">📝 ${tType === 'kien_that_lac' ? 'Thất lạc' : 'Báo phiếu'}</button></div>
      </div>`;
  }

  /* ---------- Phiếu "Kiện hàng bị thiếu đơn" ---------- */

  /**
   * Soạn nội dung phiếu: rõ ràng, đủ dữ kiện để bên nhận phiếu đối chiếu ngay.
   * Cấu trúc: Tiêu đề → 1. Kiện → 2. Chuyến đi → 3. Đơn thiếu → 4. Bằng chứng → 5. Đề nghị.
   */
  function buildTicketContent(r) {
    const p = r.pkg, d = r.d || {}, L = lastLeg(d) || {};
    const lost = r.type === 'THAT_LAC', inc = isIncoming(r), tType = ticketTypeOf(r);
    const SH = shipOf(r), RV = hubRecv(r), UN = hubUnpack(r), EV = camEvents(r);
    const packIso = p.packTime || p.createdTime, shipIso = SH.time;
    const days = shipIso ? (hoursSince(shipIso) / 24).toFixed(1) : '—';
    const codes = r.items.map((x) => x.orderCode);
    const deadline = fmtVN(new Date(Date.now() + CFG.TICKET_DEADLINE_H * 3600000).toISOString()).slice(0, 16);
    const out = [];
    // ----- Tiêu đề -----
    if (tType === 'kien_that_lac') {
      out.push(`[BÁO KIỆN THẤT LẠC] Kiện ${p.code} xuất từ kho ${SH.at || p.fromLocationId} lúc ${fmtVN(shipIso)}, đã ${days} ngày vẫn đang luân chuyển, CHƯA ĐẾN kho ${r.hubId}.`);
    } else if (inc) {
      out.push(lost
        ? `[BÁO KIỆN CHƯA RÃ] Kiện ${p.code} đến kho ${r.hubId}${RV.time ? ' (nhận ' + fmtVN(RV.time) + ')' : ''} đã ${days} ngày nhưng còn ${codes.length}/${r.totalItems ?? '?'} đơn chưa rã.`
        : `[BÁO KIỆN THIẾU ĐƠN – NHẢ MÃ] Kiện ${p.code} nhận tại kho ${r.hubId}${RV.time ? ' lúc ' + fmtVN(RV.time) : ''}, đã KẾT THÚC nhưng còn ${codes.length}/${r.totalItems ?? '?'} đơn chưa rã.`);
    } else {
      out.push(lost
        ? `[BÁO THẤT LẠC KIỆN] Kiện ${p.code} đã xuất ${days} ngày nhưng chưa được nhận/rã tại kho đích.`
        : `[BÁO KIỆN THIẾU ĐƠN – NHẢ MÃ] Kiện ${p.code} đã KẾT THÚC nhưng còn ${codes.length}/${r.totalItems ?? '?'} đơn chưa rã.`);
    }
    out.push('');
    // ----- 1. Thông tin kiện -----
    out.push('1. THÔNG TIN KIỆN');
    out.push(`- Mã kiện: ${p.code} | Trạng thái: ${PKG_STATUS[p.status] || p.status}`);
    out.push(`- Kho gửi: ${p.fromLocationId} - ${p.fromLocationName}`);
    out.push(`- Kho nhận: ${p.toLocationId} - ${p.toLocationName}${p.routeCode ? ' (tuyến ' + p.routeCode + ')' : ''}`);
    out.push(`- Đóng kiện: ${fmtVN(packIso)} - NV ${p.createdById} ${p.createdByName}`);
    out.push(`- Xuất kiện tại kho ${SH.at || p.fromLocationId}: ${fmtVN(shipIso)}${SH.leg && SH.leg.trip ? ` - chuyến ${SH.leg.trip}${SH.leg.plate ? ' · BKS ' + SH.leg.plate : ''}` : ''}${lost ? ` - đã ${days} ngày, vượt ngưỡng ${PREF.days} ngày` : ''}`);
    if (inc) {
      out.push(`- Nhận kiện tại kho ${r.hubId}: ${RV.time ? fmtVN(RV.time) + (RV.leg && RV.leg.trip ? ` - chuyến ${RV.leg.trip}${RV.leg.plate ? ' · BKS ' + RV.leg.plate : ''}` : '') : 'CHƯA NHẬN'}`);
      out.push(`- Rã kiện: ${UN.time ? fmtVN(UN.time) + (UN.by ? ' - người rã: ' + UN.by : '') : 'CHƯA RÃ'}`);
    }
    if (p.completedTime) out.push(`- Kết thúc kiện: ${fmtVN(p.completedTime)}${!inc && d.unpack ? ' - người rã: ' + d.unpack.by : ''}`);
    out.push('');
    // ----- 2. Chuyến đi -----
    const recvLeg = inc && RV.leg ? RV.leg : null;
    const HP = tType === 'kien_that_lac' ? hubPass(r) : null;
    out.push(tType === 'kien_that_lac' || lost ? '2. CHUYẾN ĐI GHI NHẬN CUỐI CÙNG' : '2. CHUYẾN ĐI GIAO KIỆN TỚI KHO NHẬN');
    const T = recvLeg && recvLeg.trip && recvLeg.trip !== L.trip ? recvLeg : L;
    if (T.trip) {
      out.push(`- Mã chuyến đi: ${T.trip}${T.ptrip && T.ptrip !== T.trip ? ' | Mã chuyến đối tác: ' + T.ptrip : ''}`);
      out.push(`- Tài xế: ${T.driver || '—'} | SĐT: ${T.phone || '—'} | BKS: ${T.plate || '—'}${T.partner ? ' | Đơn vị VC: ' + T.partner : ''}`);
      if (T.tripStatus) out.push(`- Trạng thái chuyến: ${TRIP_STATUS[T.tripStatus] || T.tripStatus}${T.departure ? ' | Rời kho: ' + fmtVN(T.departure) : ''}${T.arrival ? ' | Đến kho: ' + fmtVN(T.arrival) : ''}`);
      out.push(`- Sự kiện cuối: ${actText(L.act)} tại ${L.loc} - ${L.locName || ''} lúc ${fmtVN(L.time)}`);
      out.push(`- Hành trình kiện: ${routePath(d, p)}`);
    } else {
      out.push(`- ${d.noTrip || 'Chưa có lịch sử chuyến đi trên hệ thống.'}`);
      out.push('- Đề nghị kho liên quan xác nhận phương tiện/người đã vận chuyển kiện.');
    }
    if (HP) {
      if (HP.passes) {
        out.push(`- Chuyến ${HP.trip} (BKS ${HP.plate || '—'}, TX ${HP.driver || '—'} ${HP.phone || ''}) ĐÃ TỚI kho ${r.hubId} lúc ${fmtVN(HP.arrival)}${HP.expected ? ' (dự kiến ' + fmtVN(HP.expected) + ')' : ''} và RỜI lúc ${fmtVN(HP.departure)} nhưng KHÔNG dỡ kiện ${p.code} xuống kho.`);
      } else if (HP.trip) {
        out.push(`- Chuyến cuối chở kiện (${HP.trip}${HP.routeName ? ' · ' + HP.routeName : ''}) KHÔNG ghé kho ${r.hubId}. Lịch trình: ${HP.route || '—'} → kiện có thể bị xếp nhầm chuyến.`);
      }
    }
    out.push('');
    // ----- 3. Đơn -----
    if (tType === 'kien_that_lac') out.push(`3. ĐƠN TRONG KIỆN: ${codes.length}/${r.totalItems ?? '?'} đơn chưa rã`);
    else out.push(`3. ĐƠN ${lost ? 'TRONG KIỆN (chưa rã)' : 'THIẾU (chưa rã khi kết thúc kiện)'}: ${codes.length}/${r.totalItems ?? '?'} đơn`);
    if (codes.length) out.push(codes.join(', '));
    else if (r.ghost) out.push(`(không có) — Toàn bộ ${r.totalItems} đơn đã được rã nhưng kiện vẫn ở trạng thái "${PKG_STATUS[p.status] || p.status}": kiện treo trạng thái, đề nghị kho nhận xác nhận đã nhận kiện và kết thúc kiện trên hệ thống.`);
    else out.push('(không có)');
    out.push('');
    // ----- 4. Camera (theo các mốc của chiều kiện) -----
    const bm = getBookmarks(p.code);
    const win = (iso, before) => !iso ? 'không có thời điểm' : before
      ? `${fmtVN(new Date(new Date(iso).getTime() - PREF.win * 60000).toISOString()).slice(11)} → ${fmtVN(iso).slice(11)}`
      : `${fmtVN(new Date(new Date(iso).getTime() - CFG.CAM_OFFSET_SEC * 1000).toISOString()).slice(11)} → +${PREF.win} phút`;
    const evOk = EV.filter((e) => e.time);
    if (!evOk.length) {
      out.push('4. BẰNG CHỨNG CAMERA');
      out.push(tType === 'kien_that_lac' ? `- Chưa ghi nhận xe của các chuyến chở kiện tới kho ${r.hubId}: không có mốc xe tới/rời để trích camera. Đề nghị kho gửi ${p.fromLocationId} cung cấp camera xuất kiện.` : '- Không có mốc thời gian để trích camera.');
    } else if (bm) {
      out.push('4. BẰNG CHỨNG CAMERA (đánh dấu trên Trung tâm Camera GHN, hiệu lực 30 ngày)');
      EV.forEach((e) => {
        out.push(`- Cam ${KINDS[e.kind].toUpperCase()} tại kho ${r.hubId} (${win(e.time, e.before)}):`);
        out.push(...((bm[e.kind] || []).length ? bm[e.kind].map((x) => `  + ${x.label || 'Đánh dấu'}: ${x.url}`) : [e.time ? '  + chưa tạo được' : '  + không có thời điểm']));
      });
    } else {
      out.push('4. BẰNG CHỨNG CAMERA (link phát lại - cần quyền xem camera kho)');
      EV.forEach((e) => {
        const raw = evCams(r, e).map((c) => `  + ${camLabel(r.hubId, c)}: ${buildCamUrl(r.hubId, evIso(e), e.cam || e.kind, PREF.win, c) || '—'}`);
        out.push(`- Cam ${KINDS[e.kind].toLowerCase()}:`, ...(raw.length ? raw : ['  + chưa cấu hình']));
      });
    }
    out.push('');
    // ----- 5. Đề nghị -----
    out.push('5. ĐỀ NGHỊ');
    if (tType === 'kien_that_lac') {
      if (HP && HP.passes) out.push(`- Tài xế/đơn vị vận chuyển chuyến ${HP.trip} giải trình vì sao xe tới kho ${r.hubId} (${fmtVN(HP.arrival)}) nhưng không dỡ kiện ${p.code}; xác nhận kiện hiện ở đâu (camera xe tới/rời tại mục 4).`);
      out.push(`- Đơn vị vận chuyển/tài xế chuyến ${L.trip || '—'} xác nhận vị trí kiện, đã bàn giao cho kho nào, lúc nào.`);
      out.push(`- Kho gửi ${p.fromLocationId} xác nhận đã xuất kiện, cung cấp camera xuất kiện; kho ${L.loc || '—'} (sự kiện cuối) kiểm tra tồn kho.`);
    } else if (inc) {
      out.push(`- Kho ${r.hubId} (kho nhận) đã trích camera NHẬN & RÃ kiện (mục 4) để đối chiếu tình trạng kiện khi nhận và các đơn khi rã.`);
      out.push(`- Đề nghị kho gửi ${p.fromLocationId} đối chiếu camera đóng kiện, xác nhận các đơn trên đã được cho vào kiện.`);
    } else if (lost) {
      out.push(`- Đơn vị vận chuyển/tài xế chuyến ${L.trip || '—'} xác nhận vị trí kiện, đã bàn giao cho kho nào, lúc nào.`);
      out.push(`- Kho ${L.loc || p.toLocationId} kiểm tra tồn kho & camera khu nhận/dỡ hàng thời điểm trên.`);
    } else {
      out.push(`- Kho nhận ${p.toLocationId} kiểm tra camera khu rã kiện lúc kết thúc kiện, xác nhận các đơn trên còn hay mất.`);
      out.push(`- Kho gửi ${p.fromLocationId} đối chiếu camera đóng kiện để xác nhận đơn đã được cho vào kiện.`);
    }
    out.push(`- Phản hồi & giải trình trước ${deadline}. Quá hạn không phản hồi, đề nghị xử lý theo quy trình thất lạc.`);
    return out.join('\n');
  }

  /* ---------- Đánh dấu camera: lưu link theo mã kiện ---------- */
  /** Link đánh dấu của kiện: { pack: [{label,url}], ship: [{label,url}] } (tự chuyển dạng cũ 1 link/loại) */
  function getBookmarks(code) {
    const all = lsGet(BM_STORE_KEY, {}), b = all[code];
    if (!b || Date.now() - b.t >= BM_TTL_MS) return null;
    const arr = (v) => (Array.isArray(v) ? v : v ? [{ label: '', url: v }] : []);
    const out = { t: b.t };
    BM_KINDS.forEach((k) => { out[k] = arr(b[k]); });
    return BM_KINDS.some((k) => out[k].length) ? out : null;
  }
  function saveBookmarks(code, links) {
    const all = lsGet(BM_STORE_KEY, {});
    Object.keys(all).forEach((k) => { if (Date.now() - all[k].t > BM_TTL_MS) delete all[k]; });
    all[code] = Object.assign({ t: Date.now() }, links);
    lsSet(BM_STORE_KEY, all);
  }

  /**
   * Tạo việc đánh dấu camera (đóng kiện + xuất kiện) & mở tab camera để chạy.
   * next = 'ticket' => xong sẽ tự chuyển tab đó sang trang phiếu (dữ liệu phiếu gửi lúc phiếu sẵn sàng)
   * Ràng buộc của app camera: thời lượng 30 giây–60 phút, không vượt quá hiện tại.
   */
  function startBookmarkJob(r, next) {
    const p = r.pkg, L = lastLeg(r.d || {}) || {};
    if (!hasCam(r.hubId)) { toast('⚠️ Chưa chọn camera cho kho ' + r.hubId + ' (⚙︎ Camera)'); return null; }
    const tag = r.type === 'THAT_LAC' ? 'THẤT LẠC' : 'NHẢ MÃ';
    const codes = r.items.map((x) => x.orderCode);
    const mk = (kind, iso, cam) => {
      if (!iso || !cam) return null;
      let start = new Date(iso).getTime() - CFG.CAM_OFFSET_SEC * 1000;
      let end = Math.min(start + Math.min(60, PREF.win) * 60000, Date.now() - 10000);
      if (end - start < 30000) start = end - 30000;
      const what = KINDS[kind];
      const label = camLabel(r.hubId, cam);
      return {
        kind, label, status: 'pending', hubId: r.hubId, vrId: cam.vrId, cameraId: String(cam.cameraId),
        startIso: new Date(start).toISOString(), endIso: new Date(end).toISOString(),
        title: `[${tag}] ${p.code} - ${what} ${label} ${fmtShort(iso)}`,
        desc: [`Kiện ${p.code} (${PKG_STATUS[p.status] || p.status}) ${p.fromLocationId} → ${p.toLocationId}`,
          `${what}: ${fmtVN(iso)}${kind === 'ship' && shipOf(r).leg ? ` · Chuyến ${shipOf(r).leg.trip} · BKS ${shipOf(r).leg.plate || '—'}` : ''}${kind === 'recv' && hubRecv(r).leg ? ` · Chuyến ${hubRecv(r).leg.trip} · BKS ${hubRecv(r).leg.plate || '—'}` : ''}${(kind === 'arrive' || kind === 'depart') && hubPass(r) ? ` · Chuyến ${hubPass(r).trip} · BKS ${hubPass(r).plate || '—'} · xe ${kind === 'arrive' ? 'tới' : 'rời'} ${fmtVN(kind === 'arrive' ? hubPass(r).arrival : hubPass(r).departure)}` : ''}`,
          `Đơn chưa rã (${codes.length}): ${codes.slice(0, 20).join(', ')}${codes.length > 20 ? '…' : ''}`].join('\n'),
      };
    };
    // Rời kho: Đóng + Xuất; Đến kho: Nhận + Rã (1 đánh dấu / camera đã chọn cho loại đó)
    const items = camEvents(r).flatMap((e) => evCams(r, e).map((c) => { const it = mk(e.kind, evIso(e), c); if (it && e.before) it.title = it.title.replace(fmtShort(evIso(e)), fmtShort(e.time)); return it; })).filter(Boolean);
    if (!items.length) { toast('⚠️ Không có camera/thời điểm phù hợp để đánh dấu (' + camEvents(r).map((e) => KINDS[e.kind]).join(', ') + ')'); return null; }
    const job = { id: p.code + '-' + Date.now().toString(36), pkg: p.code, items, next, ticketUrl: ticketUrlOf(r),
      share: (PREF.shareTo || '').split(/[\s,;]+/).filter(Boolean), created: Date.now() };
    saveJob(job);
    const w = window.open(camWatchUrl(items[0]), CAM_NAME_PREFIX + job.id); // mã việc nằm ở tên tab
    if (!w) { toast('✕ Trình duyệt chặn mở tab — cho phép popup với nhanh.ghn.vn'); return null; }
    toast('📌 Đang tạo đánh dấu camera ở tab mới…');
    // Theo dõi kết quả (tab camera ghi vào localStorage cùng origin)
    const iv = setInterval(() => {
      const j = loadJob(job.id);
      if (!j || !j.done) { if (Date.now() - job.created > 5 * 60000) clearInterval(iv); return; }
      clearInterval(iv);
      const links = Object.fromEntries(BM_KINDS.map((k) => [k, []]));
      j.items.forEach((it) => { if (it.bmId) links[it.kind].push({ label: it.label || '', url: BM_BASE + it.bmId }); });
      saveBookmarks(p.code, links);
      try { localStorage.removeItem(jobKey(job.id)); } catch (e) { /* bỏ qua */ }
      const n = BM_KINDS.reduce((s2, k) => s2 + links[k].length, 0);
      toast(n ? `✓ Đã tạo ${n}/${j.items.length} đánh dấu cho ${p.code}` : `✕ Không tạo được đánh dấu cho ${p.code}`);
      render(false);
    }, 1000);
    return { w, job };
  }

  /** Mở trang phiếu (tab mới) và gửi dữ liệu qua postMessage khi trang phiếu báo sẵn sàng */
  const TICKET_WINS = new Map(); // window -> { r } (payload dựng lúc phiếu sẵn sàng để lấy link đánh dấu mới nhất)
  function buildPayload(r) {
    const HP = ticketTypeOf(r) === 'kien_that_lac' && hubPass(r) && hubPass(r).passes ? hubPass(r) : null;
    const L = HP ? { trip: HP.trip, ptrip: HP.ptrip, phone: HP.phone, plate: HP.plate } : (lastLeg(r.d || {}) || {});
    const p = r.pkg, bm = getBookmarks(p.code) || {};
    return {
      hubId: r.hubId, pkg: p.code, trip: L.trip || '', ptrip: L.ptrip || '', phone: L.phone || '', plate: L.plate || '',
      orders: r.items.map((x) => x.orderCode), content: buildTicketContent(r),
      ticketType: ticketTypeOf(r),
      // Link camera cho bảng trên trang phiếu: đánh dấu (nếu có) hoặc link phát lại
      cams: camEvents(r).map((e) => ({ label: KINDS[e.kind], url: ((bm[e.kind] || [])[0] || {}).url || buildCamUrl(r.hubId, evIso(e), e.cam || e.kind, PREF.win) })),
    };
  }
  window.addEventListener('message', (e) => {
    if (e.origin !== CFG.TICKET_ORIGIN || !e.data) return;
    const ent = TICKET_WINS.get(e.source);
    if (!ent) return;
    const payload = ent.payload || (ent.payload = buildPayload(ent.r));
    if (e.data.type === 'tmnm-ready') e.source.postMessage({ type: 'tmnm-payload', payload }, CFG.TICKET_ORIGIN);
    if (e.data.type === 'tmnm-ack') {
      TICKET_WINS.delete(e.source);
      navigator.clipboard.writeText(payload.content).catch(() => {});
      toast('✓ Đã điền sẵn phiếu ' + payload.pkg + ' — kiểm tra rồi bấm Tạo phiếu');
    }
  });

  /**
   * 📝 Báo phiếu:
   *  - Đã có đánh dấu cho kiện (≤30 ngày) hoặc tắt tự đánh dấu => mở phiếu ngay.
   *  - Chưa có => mở tab camera tạo đánh dấu đóng/xuất kiện, xong tab đó tự chuyển sang phiếu.
   */
  function openTicket(r) {
    const needBm = PREF.autoBm !== false && !getBookmarks(r.pkg.code)
      && camEvents(r).some((e) => e.time && evCams(r, e).length); // có mốc + có cam cho loại đó
    let w;
    if (needBm) {
      const res = startBookmarkJob(r, 'ticket');
      if (!res) return;
      w = res.w;
      toast('📌 Đang tạo đánh dấu camera, xong sẽ tự mở phiếu ở tab đó…');
    } else {
      // Dự phòng: copy sẵn nội dung để dán tay nếu trang phiếu không tự điền được
      navigator.clipboard.writeText(buildTicketContent(r)).catch(() => {});
      w = window.open(ticketUrlOf(r), '_blank');
      if (!w) return toast('✕ Trình duyệt chặn mở tab — cho phép popup với nhanh.ghn.vn');
      toast('Đang mở phiếu… (nội dung đã copy sẵn để dự phòng)');
    }
    TICKET_WINS.set(w, { r });
    setTimeout(() => { if (TICKET_WINS.has(w)) { TICKET_WINS.delete(w); toast('⚠️ Phiếu chưa tự điền — bấm lại 📝 hoặc dán tay'); } }, 6 * 60000);
  }

  /* ---------- Cấu hình camera (popover kính) ---------- */
  let CAM_EDIT = { pack: [], ship: [], recv: [], unpack: [] }; // bản nháp khi đang mở popover
  /** Vẽ danh sách chip camera cho ĐÓNG / XUẤT từ danh mục kho + camera đã chọn (kể cả thêm tay) */
  function renderCamLists() {
    const hub = getHubId(), cat = loadCatalog()[hub];
    const vrs = cat ? Object.entries(cat.vrs) : [];
    KIND_KEYS.forEach((kind) => {
      const sel = CAM_EDIT[kind], isOn = (vr, id) => sel.some((c) => c.vrId === vr && String(c.cameraId) === String(id));
      const groups = vrs.map(([vrId, v]) => ({ vrId, name: v.name, cams: [...(v.cams || [])] }));
      sel.forEach((c) => { // camera đã chọn nhưng chưa có trong danh mục (thêm tay)
        let g = groups.find((x) => x.vrId === c.vrId);
        if (!g) { g = { vrId: c.vrId, name: 'Đầu ghi ' + c.vrId.slice(-6), cams: [] }; groups.push(g); }
        if (!g.cams.map(String).includes(String(c.cameraId))) g.cams.push(Number(c.cameraId));
      });
      const box = document.querySelector(`#tmnm .c-list[data-kind="${kind}"]`);
      box.innerHTML = groups.length ? groups.map((g) => `${groups.length > 1 ? `<div class="camvr">${esc(g.name)}</div>` : ''}${g.cams.sort((a, b) => a - b).map((id) => {
        const watch = `https://nhanh.ghn.vn/camera/watch/${hub}/detail?vrId=${encodeURIComponent(g.vrId)}&cameraId=${id}&mode=live`;
        return `<span class="camchip ${isOn(g.vrId, id) ? 'on' : ''}" data-vr="${esc(g.vrId)}" data-cam="${id}">Cam ${pad(id)}<a href="${watch}" target="_blank" rel="noopener" title="Xem trực tiếp camera này">👁</a></span>`;
      }).join('')}`).join('') : '<span style="font-size:11.5px;color:#8e8e93">Chưa có danh sách — bấm “⟳ Tải danh sách camera của kho”</span>';
    });
    $('.c-catinfo').textContent = cat
      ? `Danh mục: ${vrs.length} đầu ghi · ${vrs.reduce((n, [, v]) => n + (v.cams || []).length, 0)} camera · cập nhật ${fmtVN(new Date(cat.t).toISOString()).slice(0, 16)}`
      : '';
  }
  function openCfg() {
    CAM_EDIT = JSON.parse(JSON.stringify(normCam(loadCamCfg()[getHubId()])));
    $('.c-link').value = '';
    renderCamLists();
    $('.c-win').value = PREF.win;
    $('.c-n').textContent = cacheSize();
    $('.c-share').value = PREF.shareTo || '';
    $('.c-autobm').checked = PREF.autoBm !== false;
    $('.p-cfg').classList.toggle('on');
  }
  function saveCfg() {
    const all = loadCamCfg();
    all[getHubId()] = { pack: CAM_EDIT.pack.slice(), ship: CAM_EDIT.ship.slice(), recv: CAM_EDIT.recv.slice(), unpack: CAM_EDIT.unpack.slice() };
    saveCamCfg(all);
    PREF.win = Math.max(1, +$('.c-win').value || CFG.CAM_WINDOW_MIN_DEFAULT);
    PREF.shareTo = $('.c-share').value.split(/[\s,;]+/).filter((x) => /^\d{5,9}$/.test(x)).join(', ');
    PREF.autoBm = $('.c-autobm').checked;
    lsSet(CFG.PREF_KEY, PREF);
    $('.p-cfg').classList.remove('on');
    toast('✓ Đã lưu cấu hình camera kho ' + getHubId());
    render(false);
  }

  /* ---------- Xuất dữ liệu ---------- */
  function copyText(text, msg) {
    navigator.clipboard.writeText(text).then(() => toast('✓ ' + msg), () => toast('✕ Không copy được'));
  }
  function copyAllOrders() {
    const codes = filtered().flatMap((r) => r.items.map((i) => i.orderCode));
    if (!codes.length) return toast('Không có mã đơn để copy');
    copyText(codes.join('\n'), `Đã copy ${codes.length} mã đơn`);
  }
  /** CSV 1 dòng / đơn chưa rã (kiện thất lạc không có đơn vẫn ghi 1 dòng) */
  function exportCSV() {
    const rows = [['Loại', 'Mã kiện', 'Mã đơn chưa rã', 'Trạng thái kiện', 'Kho gửi', 'Kho nhận', 'Tuyến',
      'Thời gian đóng kiện', 'Thời gian xuất kiện', 'Thời gian kết thúc', 'Số ngày từ lúc xuất', 'Người đóng kiện',
      'Mã chuyến đi', 'Mã chuyến đi đối tác', 'Tài xế', 'SĐT tài xế', 'Biển kiểm soát', 'Đơn vị vận chuyển', 'Trạng thái chuyến', 'Sự kiện cuối', 'Hành trình',
      'Link camera đóng kiện', 'Link camera xuất kiện']];
    filtered().forEach((r) => {
      const p = r.pkg, packIso = p.packTime || p.createdTime, shipIso = shipOf(r).time;
      const base = [TYPE[r.type].label, p.code, '', PKG_STATUS[p.status] || p.status,
        `${p.fromLocationId} ${p.fromLocationName}`, `${p.toLocationId} ${p.toLocationName}`, p.routeCode || '',
        fmtVN(packIso), fmtVN(shipIso), p.completedTime ? fmtVN(p.completedTime) : '',
        shipIso ? (hoursSince(shipIso) / 24).toFixed(1) : '', `${p.createdById} - ${p.createdByName}`,
        ...(() => { const L = lastLeg(r.d || {}) || {}; return [L.trip || '', L.ptrip || '', L.driver || '', L.phone || '', L.plate || '', L.partner || '', TRIP_STATUS[L.tripStatus] || L.tripStatus || '',
          L.act ? `${actText(L.act)} · ${L.loc} ${L.locName} · ${fmtVN(L.time)}` : '', routePath(r.d || {}, p)]; })(),
        buildCamUrl(r.hubId, packIso, 'pack', PREF.win), buildCamUrl(r.hubId, shipIso, 'ship', PREF.win)];
      if (!r.items.length) rows.push(base);
      r.items.forEach((it) => { const row = base.slice(); row[2] = it.orderCode; rows.push(row); });
    });
    if (rows.length === 1) return toast('Không có dữ liệu để xuất');
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    const p = vnParts(new Date());
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })); // BOM cho Excel
    a.download = `NhaMa_ThatLac_${getHubId()}_${p.Y}${pad(p.M)}${pad(p.D)}_${pad(p.h)}${pad(p.m)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`✓ Đã xuất ${rows.length - 1} dòng`);
  }

  /* =====================================================================
   * 7. KHỞI ĐỘNG: chờ app KTC sẵn sàng (window.CONF), mở nếu URL có #tmnm
   * ===================================================================== */
  const boot = setInterval(() => {
    if (!document.body || !window.CONF) return;
    clearInterval(boot);
    try { // dọn việc đánh dấu bị treo (tab camera đã đóng/lỗi) quá 10 phút
      Object.keys(localStorage).filter((k) => k.startsWith(CAMJOB_PREFIX)).forEach((k) => {
        const j = lsGet(k, null); if (!j || Date.now() - (j.created || 0) > 10 * 60000) localStorage.removeItem(k);
      });
    } catch (e) { /* bỏ qua */ }
    injectKtcMenu();
    if (location.hash === CFG.OPEN_HASH) openUI();
  }, 600);
  window.addEventListener('hashchange', () => { if (location.hash === CFG.OPEN_HASH) openUI(); });
})();
