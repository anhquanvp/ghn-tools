// ==UserScript==
// @name         GHN Ticket Dashboard + Tự gán chuyến (TNT)
// @namespace    ghn-tnt-ops
// @version      2.17.2
// @description  Dashboard phiếu GHN (lọc chéo, SLA, chi tiết, phản hồi phiếu) + tự gán chuyến Lastmile khi có phiếu CSKH mới, tự phản hồi phiếu.
// @author       Phan Văn Quân
// @match        https://noibo.ghn.vn/*
// @match        https://nhanh.ghn.vn/*
// @match        https://tracuunoibo.ghn.vn/*
// @updateURL    https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-ticket-dashboard.user.js
// @downloadURL  https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-ticket-dashboard.user.js
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @connect      fe-online-gateway.ghn.vn
// @connect      cm-gateway.ghn.vn
// @connect      script.google.com
// @connect      script.googleusercontent.com
// ==/UserScript==

/*
 * =====================================================================
 *  KIẾN TRÚC
 *  - noibo.ghn.vn  : Dashboard phiếu + bộ phát việc (poll phiếu CSKH mới) + bộ tự phản hồi phiếu.
 *  - nhanh.ghn.vn  : Worker Lastmile – ký X-Sig qua client của trang, thực hiện gán chuyến.
 *  - Hai domain trao đổi qua bộ nhớ dùng chung của Tampermonkey (GM_setValue):
 *      ghnd.jobs     (noibo ghi)  ticketId -> việc cần gán
 *      ghnd.results  (worker ghi) ticketId -> kết quả gán
 *      ghnd.replies  (noibo ghi)  ticketId -> trạng thái tự phản hồi
 *      ghnd.lm.hb    (worker ghi) nhịp tim kết nối Lastmile (nút xanh trên dashboard)
 *      ghnd.aa.cfg   (noibo ghi)  cấu hình tự gán
 *      ghnd.tl.token (tracuunoibo ghi) token tra cứu đơn – lấy lịch sử để biết NV giao/lấy cũ
 *      ghnd.tl.state (worker ghi) token tra cứu còn hạn / hết hạn
 *  - tracuunoibo.ghn.vn : chỉ lưu token tra cứu (localStorage.token) vào bộ nhớ dùng chung.
 *  LỊCH SỬ ĐƠN (fe-online-gateway.ghn.vn/order-tracking/public-api/internal/tracking-logs, header token)
 *    POST {order_code, source:"inside_system"} -> data.tracking_logs[]: {action_code, status, executor:{employee_id}, action_at}
 *    NV cũ = employee_id của dòng mới nhất thuộc hành động tài xế (START_*_TRIP, *_IN_TRIP, *_FAILED, DELIVERED...)
 *    order_info: to_address, to_area, cod_amount, weight, content, required_note, note, status_name, leadtime...
 *  NGƯỜI NHẬN (Lastmile, cần X-WarehouseId = kho của đơn): /api/lastmile/order/search/receiver-info {order_code} -> {receiver_name, receiver_phone}
 *  GTALK: qua Web App Apps Script (file DashboardAPI.gs trong dự án "Export Lastmile Góc").
 *    Userscript KHÔNG giữ OA ID / OA token – chỉ lưu URL web app (triển khai "Chỉ mình tôi", gọi bằng phiên Google).
 *    POST {action:'lookup', empCode} -> {userId, displayName, chatId}; {action:'setChat', empCode, chatId};
 *    POST {action:'send', empCode, html} -> gửi về ID chat riêng của mã NV (channelId chuỗi; mặc định = userId Gtalk). Không gửi nhóm.
 *    Mã NV người đăng nhập = user-info._id (noibo); Sheet "Dashboard Gtalk" lưu mã NV / ID chat / nhật ký
 *  Mỗi domain chỉ 1 tab "leader" chạy nền (tránh gán / phản hồi trùng khi mở nhiều tab).
 *
 *  BẢN ĐỒ API – noibo (cm-gateway.ghn.vn/ticket-connector/public-api/web/, header token = cookie token_ghn_ticket)
 *    GET  ticket/state-all | ticket/type-all | user-info
 *    POST ticket/search {search_text,from_date,to_date,page,per_page<=200,group_id,state_ids,warehouse_ops_code,priority_ids,sort_by,sort_order}
 *    POST ticket/detail {id}            GET article/list?ticket_id=
 *    POST article/create {ticket_id, body(html), internal, token_attachment, action}
 *         action = "explanation" cho phiếu sự cố con, "" cho các phiếu khác
 *    Đính kèm: GET file/gen-token-upload -> POST file/gen-upload-url {token_session,file_name,content_type}
 *              -> PUT upload_url (headers) -> POST file/register-file {token_session,file_id}
 *  BẢN ĐỒ API – Lastmile (nhanh-api.ghn.vn, gọi qua client trang để có X-Sig, ghi đè X-WarehouseId theo kho)
 *    /api/lastmile/delivery/get-delivery-info {orderCode}
 *    /api/core/oms/get-multi {orderCodes,data:[operation,location,picking]}  -> operation.action = PICK|DELIVER|RETURN
 *    /api/lastmile/trip/get-trip-list-by-hub {hub_id,status:ON_TRIP|NEW,offset,limit,reverse:1}
 *    /api/lastmile/scan/scan-item | get-scan-item {tripCode,orderCode}   (bắn kiểm đơn Giao thất bại)
 *    /api/lastmile/v2/trip/add-item-v1 {tripCode,type,orderCodes,confirmWarning:false,unpackOrderCodes:[]}
 *    /api/lastmile/v2/trip/get-trip-items {orderCode,offset,limit,TripCode}
 * =====================================================================
 */
(function () {
  'use strict';

  // ------------------------------------------------------------------
  // 0. BỘ NHỚ DÙNG CHUNG + TIỆN ÍCH CHUNG
  // ------------------------------------------------------------------
  const K = {
    JOBS: 'ghnd.jobs', RESULTS: 'ghnd.results', REPLIES: 'ghnd.replies', HB: 'ghnd.lm.hb', CFG: 'ghnd.aa.cfg',
    LEAD_LM: 'ghnd.lead.lm', LEAD_NB: 'ghnd.lead.nb', TL: 'ghnd.tl.token', TLS: 'ghnd.tl.state',
    // v2: kênh hỏi-đáp mới từ 2.10.1 -> tab nhanh còn chạy bản cũ không nhìn thấy, không trả lời chen (trước đây bản cũ trả lỗi trước)
    RPC: 'ghnd.rpc2', RPCRES: 'ghnd.rpcres2', TRIPS: 'ghnd.trips', UI: 'ghnd.ui', // TRIPS: chuyến trong ngày theo BC (cache) · UI: giao diện (sáng/tối, thu thanh loại phiếu)                                  // noibo hỏi -> worker trả (tên/SĐT người nhận)
    GTC: 'ghnd.gtalk.cfg', GTU: 'ghnd.gtalk.users', GTME: 'ghnd.gtalk.me', GTS: 'ghnd.gtalk.sent',
  };
  const store = {
    get: (k, d) => { try { const v = GM_getValue(k); return v === undefined ? d : v; } catch (e) { return d; } },
    set: (k, v) => { try { GM_setValue(k, v); } catch (e) { /* bỏ qua */ } },
    on: (k, fn) => { try { GM_addValueChangeListener(k, fn); } catch (e) { /* bỏ qua */ } },
  };
  const TAB_ID = Math.random().toString(36).slice(2);
  const SCRIPT_VER = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const FINAL = ['assigned', 'simulated', 'already', 'skipped', 'failed'];
  const TYPE_VI = { PICK: 'lấy hàng', DELIVER: 'giao hàng', RETURN: 'trả hàng' };

  const CYCLE_MS = 5 * 60e3;       // kiểm tra sức khoẻ token Lastmile: 5 phút
  const POLL_NB_MS = 60e3;         // chu kỳ nền dò phiếu / tự gán / Gtalk: 1 phút (chạy ở tab noibo HOẶC tab nhanh)
  const ALIVE_MS = 12 * 60e3;      // tab nhanh coi là còn mở nếu có nhịp tim trong 12 phút
  const AUTH_RE = /token|ch[uữ] k[yý]|signature|x-sig|unauthori|h[eế]t h[aạ]n phi[eê]n|đăng nhập l[aạ]i|login/i;
  /** Bầu 1 tab làm leader cho mỗi domain. Hạn 3 phút vì tab chạy nền bị Chrome giãn timer tới ~1 lần/phút */
  /** a mới hơn b? (so phiên bản dạng 2.6.2) */
  function verNewer(a, b) {
    const pa = String(a || '0').split('.').map(Number), pb = String(b || '0').split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    return false;
  }
  function isLeader(key) {
    const now = Date.now(); const cur = store.get(key, null);
    // Tab chạy bản script MỚI HƠN được giành quyền ngay từ tab chạy bản cũ (tab cũ chưa F5 sau khi cập nhật)
    if (!cur || cur.id === TAB_ID || now - cur.ts > 180000 || verNewer(SCRIPT_VER, cur.ver)) { store.set(key, { id: TAB_ID, ts: now, ver: SCRIPT_VER }); return true; }
    return false;
  }

  // --- Gọi API khác domain qua Tampermonkey (không bị CORS) ---
  function gmPost(url, body, headers, timeoutMs) {
    return new Promise((resolve) => {
      try {
        GM_xmlhttpRequest({
          method: 'POST', url, data: JSON.stringify(body), timeout: timeoutMs || 20000,
          headers: Object.assign({ 'Content-Type': 'application/json', Accept: 'application/json' }, headers || {}),
          onload: (r) => { let j = null; try { j = JSON.parse(r.responseText); } catch (_) { /* không phải JSON */ } resolve({ status: r.status, body: j, text: r.responseText }); },
          onerror: () => resolve({ status: 0, error: 'Lỗi mạng' }), ontimeout: () => resolve({ status: 0, error: 'Hết thời gian chờ' }),
        });
      } catch (e) { resolve({ status: 0, error: e.message }); }
    });
  }
  const parseJ = (x) => { try { return typeof x === 'string' ? JSON.parse(x) : (x || {}); } catch (_) { return {}; } };

  // --- Lịch sử đơn (token tracuunoibo) ---
  const TL_API = 'https://fe-online-gateway.ghn.vn/order-tracking/public-api/internal/tracking-logs';
  const DRIVER_ACT = /^(START_[A-Z]+_TRIP|[A-Z]+_IN_TRIP|PICK(ED)?_FAILED|PICKED|DELIVER(ED|_FAILED|Y_FAILED)|RETURN(ED|_FAILED))$/;
  const actType = (a) => (/PICK/.test(a) ? 'PICK' : /DELIVER/.test(a) ? 'DELIVER' : /RETURN/.test(a) ? 'RETURN' : '');
  /** Lấy order_info + tracking_logs của đơn; cập nhật trạng thái token tra cứu */
  async function fetchTracking(code) {
    const t = store.get(K.TL, null);
    if (!t || !t.token) return { err: 'chưa có token tra cứu – mở tracuunoibo.ghn.vn' };
    const r = await gmPost(TL_API, { order_code: String(code).toUpperCase().trim(), source: 'inside_system' }, { token: t.token }, 12000);
    const b = r.body || {};
    if (r.status === 401 || Number(b.code) === 401 || (r.status >= 400 && AUTH_RE.test(b.message || ''))) {
      store.set(K.TLS, { state: 'expired', at: Date.now(), tk: t.token.slice(-6), msg: b.message || `HTTP ${r.status}` });
      return { err: 'token tra cứu hết hạn – mở lại tracuunoibo.ghn.vn' };
    }
    if (r.status !== 200 || Number(b.code) !== 200) return { err: `tra lịch sử lỗi: ${b.message || r.error || 'HTTP ' + r.status}` };
    const st = store.get(K.TLS, null);
    if (!st || st.state !== 'ok' || st.tk !== t.token.slice(-6) || Date.now() - st.at > 60e3) store.set(K.TLS, { state: 'ok', at: Date.now(), tk: t.token.slice(-6) });
    return { orderInfo: (b.data && b.data.order_info) || {}, logs: (b.data && b.data.tracking_logs) || [] };
  }
  /**
   * Đọc cấu hình NV PTTT -> { '*': mãNV mặc định, '<mãBC>': mãNV }
   *   "3001234"                              -> áp cho mọi BC
   *   "20626000:3001234, 21143000:3005678"   -> theo từng BC (dấu phẩy / chấm phẩy / xuống dòng)
   */
  function parsePttt(txt) {
    const m = {};
    String(txt || '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean).forEach((part) => {
      const kv = part.split(/\s*[:=]\s*/);
      if (kv.length === 1 && /^\d{3,10}$/.test(kv[0])) m['*'] = kv[0];
      else if (kv.length === 2 && /^\d{3,12}$/.test(kv[0]) && /^\d{3,10}$/.test(kv[1])) m[kv[0]] = kv[1];
    });
    return m;
  }
  /** NV giao/lấy/trả mới nhất theo lịch sử; ưu tiên đúng luồng (type), không có thì tài xế mới nhất */
  /** Danh sách NV tài xế từng xử lý đơn TẠI KHO hub, từ mới nhất -> cũ nhất (không trùng, bỏ 8888) */
  /**
   * Mọi NV có trong lịch sử đơn, từ log MỚI NHẤT -> cũ nhất (không trùng, bỏ 8888 = hệ thống).
   * Không còn lọc theo loại hành động / kho của log: ai có log gần nhất mà đang có chuyến tại kho đơn thì gán.
   * (Danh sách chuyến lấy theo kho của đơn nên NV kho khác tự nhiên không khớp.) NV có log tại đúng kho được xếp trước khi cùng thời điểm.
   */
  function hubDrivers(logs, hub) {
    const out = []; const seen = new Set();
    const arr = (logs || []).map((l, i) => ({ l, i, ts: Date.parse(l.action_at || l.created_at || '') || 0 }))
      .sort((a, b) => (b.ts - a.ts) || (b.i - a.i)); // mới nhất trước; cùng giờ -> theo thứ tự log
    for (const { l } of arr) {
      const id = String(parseJ(l.executor).employee_id || '');
      if (!id || id === '0' || id === '8888' || seen.has(id)) continue;
      const wh = String(parseJ(l.location).warehouse_id || '');
      seen.add(id); out.push({ id, action: String(l.action_code || ''), at: l.action_at, wh, sameHub: !hub || !wh || wh === String(hub) });
    }
    // Log thất bại gần nhất của từng NV: lý do + lần + ngày (dùng cho tin "NV cũ đi giao")
    for (const h of out) {
      const f = arr.find(({ l }) => String(parseJ(l.executor).employee_id || '') === h.id && /FAIL/.test(String(l.action_code || '')));
      if (f) h.fail = { action: String(f.l.action_code || ''), reason: String(f.l.reason || ''), statusName: String(f.l.status_name || ''), at: f.l.action_at, redelivery: f.l.redelivery_date || '' };
      else { const last = arr.find(({ l }) => String(parseJ(l.executor).employee_id || '') === h.id); h.statusName = last ? String(last.l.status_name || '') : ''; }
    }
    return out;
  }
  /** "NV cũ đi giao: 3137778 · Giao hàng không thành công lần 1 – Người nhận hẹn lại… · ngày 28/11 16:59" (tên NV gắn thêm ở noibo) */
  function oldEmpText(h, type, name) {
    const verb = { PICK: 'đi lấy', RETURN: 'đi trả' }[type] || 'đi giao';
    const z = (n) => String(n).padStart(2, '0');
    const dt = (x) => { const d = x ? new Date(x) : null; return d && !isNaN(d) ? ` · ngày ${z(d.getDate())}/${z(d.getMonth() + 1)}/${d.getFullYear()} ${z(d.getHours())}:${z(d.getMinutes())}` : ''; };
    const who = `${h.id}${name ? ' – ' + name : ''}`;
    if (h.fail) return `NV cũ ${verb}: ${who} · ${h.fail.statusName || h.fail.action}${h.fail.reason ? ' – lý do: ' + h.fail.reason : ''}${dt(h.fail.at)}`;
    return `NV cũ ${verb}: ${who} · ${h.statusName || h.action}${dt(h.at)}`;
  }
  /**
   * Cảnh báo "đã đi chuyến hôm nay và thất bại": lấy log THẤT BẠI MỚI NHẤT của đơn,
   * chỉ trả về khi ngày của log đó trùng ngày hôm nay (giờ máy). Không có -> null.
   */
  function failToday(logs, now = new Date()) {
    let best = null;
    (logs || []).forEach((l) => {
      if (!/FAIL/.test(String(l.action_code || ''))) return;
      const ts = Date.parse(l.action_at || l.created_at || ''); if (!ts) return;
      if (!best || ts > best.ts) best = { ts, l };
    });
    if (!best || new Date(best.ts).toDateString() !== now.toDateString()) return null;
    const l = best.l; const emp = String(parseJ(l.executor).employee_id || '');
    return { at: l.action_at, reason: String(l.reason || ''), statusName: String(l.status_name || ''), action: String(l.action_code || ''), empId: emp && emp !== '8888' ? emp : '' };
  }
  /** Chuỗi ngắn cho cảnh báo thất bại hôm nay */
  function failTodayText(f) {
    if (!f) return '';
    const d = new Date(f.at); const hm = isNaN(d) ? '' : ` lúc ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return `Đã đi chuyến hôm nay và thất bại${hm}: ${f.reason || f.statusName || f.action}${f.reason && f.statusName ? ` (${f.statusName})` : ''}${f.empId ? ` · NV ${f.empId}` : ''}`;
  }
  function lastDriver(logs, type) {
    let any = null, same = null;
    for (let i = (logs || []).length - 1; i >= 0 && !(any && same); i--) {
      const a = String(logs[i].action_code || '');
      if (!DRIVER_ACT.test(a)) continue;
      const id = parseJ(logs[i].executor).employee_id;
      if (!id || Number(id) === 8888) continue; // 8888 = hệ thống
      const rec = { id: String(id), action: a, at: logs[i].action_at, statusName: String(logs[i].status_name || ''), reason: String(logs[i].reason || '') };
      if (!any) any = rec;
      if (!same && (!type || actType(a) === type)) same = rec;
    }
    return same || any || null;
  }

  function releaseLeader(key) { const cur = store.get(key, null); if (cur && cur.id === TAB_ID) store.set(key, null); }
  window.addEventListener('pagehide', () => { releaseLeader(K.LEAD_LM); releaseLeader(K.LEAD_NB); });

  if (location.host === 'nhanh.ghn.vn') { initLastmileWorker(); initNoibo(true); return; } // tab Lastmile: worker gán + chạy nền dò phiếu/Gtalk
  if (location.host === 'tracuunoibo.ghn.vn') { initTracuu(); return; }

  // ==================================================================
  // T. TRACUUNOIBO: lưu token tra cứu (mỗi lần mở / quay lại trang, 30 giây/lần)
  // ==================================================================
  function initTracuu() {
    const save = () => {
      let t = '';
      try {
        t = localStorage.getItem('token') || '';
        try { const p = JSON.parse(t); if (typeof p === 'string') t = p; else if (p && p.token) t = p.token; } catch (_) { /* token dạng chuỗi thường */ }
      } catch (_) { /* bỏ qua */ }
      if (!t) return;
      const cur = store.get(K.TL, null);
      if (cur && cur.token === t) { if (Date.now() - (cur.seenAt || 0) > 60e3) store.set(K.TL, Object.assign(cur, { seenAt: Date.now() })); return; }
      store.set(K.TL, { token: t, savedAt: Date.now(), seenAt: Date.now() }); // token mới -> worker dùng ngay
    };
    save();
    setInterval(save, 30000);
    window.addEventListener('focus', save);
  }
  if (location.host === 'noibo.ghn.vn') { initNoibo(); }

  // ==================================================================
  // A. WORKER LASTMILE (chạy trên nhanh.ghn.vn)
  // ==================================================================
  function initLastmileWorker() {
    const P = {
      DELIVERY_INFO: '/api/lastmile/delivery/get-delivery-info',
      OMS_MULTI: '/api/core/oms/get-multi',
      COMMON_INFO: '/api/lastmile/v2/order/search/common-info', // có receiverInfo, gọi được bằng kho lấy/trả
      PRINT_A5: '/api/lastmile/order/gen-a5-token',        // {order_codes:"A,B"} -> data.token
      PRINT_80: '/api/lastmile/v2/order/gen-link-80x80',   // {order_codes:"A,B"} -> data = link in
      POD_ALL: '/api/lastmile/v2/pod/get-all',             // {order_code} -> data.pods[{type,is_succeeded,file_id,fail_note,upload_at,is_fake_gps}]
      FILE_TOKEN: '/api/lastmile/master-data/generate-token-download-file', // {file_id} -> data.token
      TRIP_LIST: '/api/lastmile/trip/get-trip-list-by-hub',
      SCAN_ITEM: '/api/lastmile/scan/scan-item',
      GET_SCAN_ITEM: '/api/lastmile/scan/get-scan-item',
      ADD_ITEM: '/api/lastmile/v2/trip/add-item-v1',
      GET_ITEMS: '/api/lastmile/v2/trip/get-trip-items',
      RECEIVER: '/api/lastmile/order/search/receiver-info',
    };
    const DELIVER_OK = ['PICKED', 'FAIL_TO_DELIVER', 'STORING', 'TRANSITING'];          // giống web GHN
    const BLOCKED = ['DELIVERED', 'RETURNED', 'CANCEL', 'DELIVERING', 'RETURNING', 'PICKING', 'LOST', 'DAMAGE'];
    const WAIT_RETRY_MS = 10 * 60e3;     // không có chuyến -> thử lại sau 10 phút
    const WAIT_EXPIRE_MS = 12 * 3600e3;  // quá 12 giờ vẫn không có chuyến -> báo lỗi
    const prevHb = store.get(K.HB, {}) || {};
    // auth: 'ok' | 'expired' | 'unknown' – LƯU lại qua các lần chuyển trang / tải lại tab
    const hb = { ready: false, error: '', busy: false, lastJob: '', auth: prevHb.auth || 'unknown', authAt: prevHb.authAt || 0, authMsg: prevHb.authMsg || '' };

    // --- A1. Executor chạy trong ngữ cảnh trang: dùng client Lastmile để ký X-Sig ---
    const CH = 'c' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    document.documentElement.setAttribute('data-ghnd-ch', CH);
    const exec = document.createElement('script');
    exec.textContent = `(${function () {
      if (window.__ghndExecReady) return; window.__ghndExecReady = true;
      // Mã kênh do userscript đặt -> chỉ nhận yêu cầu có đúng mã (không so ev.source vì userscript chạy ở môi trường tách biệt)
      const CH = document.documentElement.getAttribute('data-ghnd-ch') || '';
      // Theo dõi thụ động mọi request của trang tới nhanh-api: anh bấm chuyển trang -> request thành công -> xác nhận token/chữ ký còn hạn
      const AUTH_RX = /token|ch[uữ] k[yý]|signature|x-sig|unauthori|h[eế]t h[aạ]n phi[eê]n|đăng nhập l[aạ]i|login/i;
      const XP = XMLHttpRequest.prototype; const nativeSend = XP.send;
      XP.send = function () {
        this.addEventListener('loadend', () => {
          try {
            if (this.__ghndOwn) return; // bỏ qua request do chính worker gửi
            const u = String(this.responseURL || '');
            if (!/nhanh-api\.ghn\.vn/.test(u) || !this.status) return;
            let txt = ''; try { txt = typeof this.responseText === 'string' ? this.responseText.slice(0, 400) : ''; } catch (_) {}
            const expired = this.status === 401 || ((this.status === 400 || this.status === 403) && AUTH_RX.test(txt));
            if (!expired && (this.status < 200 || this.status >= 300)) return;
            window.postMessage({ __ghnd: 'evt', ch: CH, kind: 'auth', ok: !expired, status: this.status, msg: expired ? txt.slice(0, 160) : '' }, location.origin);
          } catch (_) { /* không làm hỏng trang */ }
        });
        return nativeSend.apply(this, arguments);
      };
      let loading = null;
      function loadReq() {
        if (typeof window.__GHN_PAGE_API__ === 'function') return Promise.resolve(window.__GHN_PAGE_API__);
        if (loading) return loading;
        loading = new Promise((resolve, reject) => {
          const deadline = Date.now() + 20000;
          (function tick() {
            if (typeof window.__GHN_PAGE_API__ === 'function') return resolve(window.__GHN_PAGE_API__);
            const src = [...document.querySelectorAll('script[src]')].map((s) => s.src).find((s) => /nhanh-static\/lastmile\/[^/]+\/js\/index\.js/.test(s));
            if (src && !window.__GHN_PAGE_API_LOADING__) {
              window.__GHN_PAGE_API_LOADING__ = true;
              const el = document.createElement('script'); el.type = 'module';
              // Nhận diện hàm gọi API theo nội dung (có gắn X-WarehouseId), không theo tên export
              el.textContent = 'import * as mod from ' + JSON.stringify(src) + ';\n' +
                'window.__GHN_PAGE_API__ = Object.values(mod).find(v => typeof v === "function" && /X-WarehouseId/.test(Function.prototype.toString.call(v))) || null;\n' +
                'window.__GHN_PAGE_API_LOADING__ = false;';
              document.head.appendChild(el);
            }
            if (Date.now() > deadline) { loading = null; return reject(new Error('Không nạp được client Lastmile – mở trang DS chuyến đi (nhanh.ghn.vn/lastmile)')); }
            setTimeout(tick, 200);
          })();
        });
        return loading;
      }
      window.addEventListener('message', async (ev) => {
        const m = ev.data;
        if (ev.origin !== location.origin || !m || m.__ghnd !== 'req' || m.ch !== CH) return;
        const reply = (o) => window.postMessage(Object.assign({ __ghnd: 'res', id: m.id, ch: CH }, o), location.origin);
        let req;
        try { req = await loadReq(); } catch (e) { return reply({ ok: false, status: 0, error: e.message }); }
        if (m.op === 'ping') return reply({ ok: true, status: 200 });
        // Ghi đè X-WarehouseId tạm thời để thao tác đúng kho của đơn
        const Pr = XMLHttpRequest.prototype; const prev = Pr.setRequestHeader; let seen = '';
        const wrap = function (n, v) { this.__ghndOwn = true; if (String(n).toLowerCase() === 'x-warehouseid') { if (m.wh) v = String(m.wh); seen = String(v); } return prev.call(this, n, v); };
        Pr.setRequestHeader = wrap;
        try {
          const body = await req({ url: m.url, method: 'post', data: m.data, serviceName: 'NHANH_API' });
          reply({ ok: true, status: 200, body, wh: seen });
        } catch (e) {
          const r = e && e.response;
          reply({ ok: false, status: r ? r.status : 0, body: r ? r.data : null, error: (e && e.message) || String(e), wh: seen });
        } finally { if (Pr.setRequestHeader === wrap) Pr.setRequestHeader = prev; }
      });
    }})();`;
    (document.head || document.documentElement).appendChild(exec);

    // --- A2. Gọi executor qua postMessage (tuần tự) ---
    let seq = 0; const pending = new Map(); let chain = Promise.resolve();
    window.addEventListener('message', (ev) => {
      const m = ev.data;
      if (ev.origin !== location.origin || !m || m.ch !== CH) return;
      if (m.__ghnd === 'evt' && m.kind === 'auth') { setAuth(m.ok ? 'ok' : 'expired', m.ok ? '' : `HTTP ${m.status} ${m.msg || ''}`); return; }
      if (m.__ghnd !== 'res' || !pending.has(m.id)) return;
      pending.get(m.id)(m); pending.delete(m.id);
    });
    /*
     * Executor chỉ chạy 1 lệnh/lần (vì ghi đè X-WarehouseId tạm thời) -> dùng hàng đợi 2 làn:
     *   hi = tra cứu nhanh cho noibo (SĐT người nhận)  -> luôn chen lên trước
     *   lo = các bước gán chuyến / kiểm tra sức khoẻ
     * Trước đây dùng 1 chuỗi chung nên tra SĐT phải xếp sau cả lô gán -> quá 15s báo "không phản hồi".
     */
    const qHi = [], qLo = []; let pumping = false;
    function sendOne(msg) {
      return new Promise((resolve) => {
        const id = ++seq; pending.set(id, resolve);
        window.postMessage(Object.assign({ __ghnd: 'req', id, ch: CH }, msg), location.origin);
        setTimeout(() => { if (pending.has(id)) { pending.delete(id); resolve({ ok: false, status: 0, error: 'Hết thời gian chờ (30s)' }); } }, 30000);
      });
    }
    async function pump() {
      if (pumping) return; pumping = true;
      try {
        while (qHi.length || qLo.length) {
          // Nhường script "Sự cố" khi nó đang chạy lô (tránh đụng việc ghi đè header)
          for (let i = 0; i < 600; i++) { const st = document.getElementById('ghnb-stop'); if (!st || st.disabled) break; await sleep(1000); }
          const it = qHi.length ? qHi.shift() : qLo.shift();
          it.resolve(await sendOne(it.msg));
        }
      } finally { pumping = false; }
    }
    function rawExec(msg, hi) {
      return new Promise((resolve) => { (hi ? qHi : qLo).push({ msg, resolve }); pump(); });
    }

    // --- Lịch sử đơn -> NV giao/lấy cũ + thông tin đơn ---
    async function lastEmployee(code, type) {
      const tr = await fetchTracking(code);
      if (tr.err) return { err: tr.err };
      const d = lastDriver(tr.logs, type);
      return Object.assign(d || { err: 'lịch sử chưa có NV giao/lấy' }, { orderInfo: tr.orderInfo, logs: tr.logs });
    }
    /** Tên + SĐT người nhận (receiver-info cần đúng kho của đơn -> thử lần lượt các kho liên quan) */
    const rcvCache = new Map(); // mã đơn -> {at, val} | {p: promise đang chạy}
    function receiverOf(code, hubs, hi) {
      const c = rcvCache.get(code);
      if (c && c.val && Date.now() - c.at < 10 * 60e3) return Promise.resolve(c.val);
      if (c && c.p) return c.p;
      const p = receiverFetch(code, hubs, hi)
        .then((val) => { rcvCache.set(code, { at: Date.now(), val }); return val; })
        .catch((e) => { rcvCache.delete(code); throw e; });
      rcvCache.set(code, { p });
      if (rcvCache.size > 500) rcvCache.delete(rcvCache.keys().next().value);
      return p;
    }
    async function receiverFetch(code, hubs, hi) {
      const tried = new Set(); let lastErr;
      const tryList = async (list) => {
        for (const wh of list) {
          if (!wh || tried.has(wh)) continue; tried.add(wh);
          try {
            const r = await lm(P.RECEIVER, { order_code: code }, wh, hi);
            return { name: (r.data && r.data.receiver_name) || '', phone: (r.data && r.data.receiver_phone) || '', wh };
          } catch (e) { if (e.fatal) throw e; lastErr = e; }
        }
        return null;
      };
      // 1) kho gợi ý (kho của phiếu / tracking) 2) kho lấy từ OMS (giao, hiện tại, lấy, trả)
      let got = await tryList((hubs || []).filter(Boolean).map(String));
      if (got) return got;
      const om = await lm(P.OMS_MULTI, { orderCodes: [code], data: ['operation', 'location', 'picking'] }, '', hi);
      const loc = ((Array.isArray(om.data) ? om.data[0] : null) || {}).location || {};
      got = await tryList([loc.deliverId, loc.currentId, loc.pickId, loc.returnId].filter(Boolean).map(String));
      if (got) return got;
      // Kho giao không thuộc mình -> thử common-info bằng kho lấy / trả / hiện tại
      for (const wh of [loc.pickId, loc.returnId, loc.currentId].filter(Boolean).map(String)) {
        try {
          const r = await lm(P.COMMON_INFO, { order_code: code }, wh, hi);
          const ri = (r.data && r.data.receiverInfo) || {};
          if (ri.receiverName || ri.receiverPhone) return { name: ri.receiverName || '', phone: ri.receiverPhone || '', wh, via: 'common-info' };
        } catch (e) { if (e.fatal) throw e; lastErr = e; }
      }
      throw lastErr || new Error('Không lấy được thông tin người nhận');
    }
    /**
     * Người gửi (điểm lấy) + người nhận hàng hoàn (điểm trả) từ OMS get-multi [picking, return].
     * Dùng cho đơn hối lấy / hối trả: kho giao thường không thuộc mình nên không tra được người nhận.
     */
    const ptyCache = new Map();
    async function partiesOf(code, hi) {
      const c = ptyCache.get(code); if (c && Date.now() - c.at < 10 * 60e3) return c.val;
      const om = await lm(P.OMS_MULTI, { orderCodes: [code], data: ['operation', 'picking', 'return'] }, '', hi);
      const n = (Array.isArray(om.data) ? om.data[0] : null) || {};
      // Cân nặng: thực (OMS) + quy đổi (common-info, hệ số tuỳ dịch vụ nên lấy số của hệ thống) -> tính theo số lớn hơn
      const op = n.operation || {};
      let conv = 0; try { const ci = await lm(P.COMMON_INFO, { order_code: code }, '', hi); conv = Number((ci.data && ci.data.converted_weight) || 0); } catch (e) { if (e.fatal) throw e; }
      const real = Number(op.weight || 0);
      const weight = real || conv ? { real, conv, charge: Math.max(real, conv), l: op.length, w: op.width, h: op.height } : null;
      const addr = (x) => [x.address, x.wardName, x.districtName, x.cityName].filter(Boolean).join(', ');
      const pk = n.picking || {}; const rt = n.return || {};
      const val = {
        action: (n.operation && n.operation.action) || '', status: (n.operation && n.operation.status) || '', weight,
        sender: pk.name || pk.phone ? { name: pk.name || '', phone: pk.phone || '', address: addr(pk), shop: pk.clientName || '', clientId: pk.clientId || '' } : null,
        ret: rt.name || rt.phone ? { name: rt.name || '', phone: rt.phone || '', address: addr(rt) } : null,
      };
      ptyCache.set(code, { at: Date.now(), val }); if (ptyCache.size > 500) ptyCache.delete(ptyCache.keys().next().value);
      return val;
    }
    /** Gom thông tin đơn để hiển thị / gửi Gtalk */
    async function orderSummary(code, hub, oi) {
      const o = { address: (oi && oi.to_address) || '', area: (oi && oi.to_area) || '', cod: (oi && oi.cod_amount) || 0, content: (oi && oi.content) || '', note: (oi && oi.required_note) || '' };
      try { const pt = await partiesOf(code); o.sender = pt.sender; o.ret = pt.ret; o.action = pt.action; o.weight = pt.weight; } catch (e) { if (e.fatal) throw e; }
      try { Object.assign(o, await receiverOf(code, [hub])); } catch (e) { if (e.fatal) throw e; /* thiếu SĐT vẫn gửi phần còn lại */ }
      return o;
    }
    /** Ảnh POD của đơn: danh sách lần giao/lấy/trả + link ảnh (token tải tạo mới mỗi lần xem) */
    const FILE_HOST = 'https://online-gateway.ghn.vn/file/public-api/files/download?token=';
    async function podOf(code) {
      const r = await lm(P.POD_ALL, { order_code: String(code).toUpperCase().trim() }, '', true);
      const pods = (r.data && r.data.pods) || [];
      const out = [];
      for (const p of pods.slice(-12)) { // tối đa 12 ảnh gần nhất
        let url = p.file_url || '';
        if (!url && p.file_id) {
          try { const t = await lm(P.FILE_TOKEN, { file_id: p.file_id }, '', true); if (t.data && t.data.token) url = FILE_HOST + encodeURIComponent(t.data.token); }
          catch (e) { if (e.fatal) throw e; }
        }
        out.push({ type: p.type || '', ok: !!p.is_succeeded, note: p.fail_note || '', code: p.fail_code || '', at: p.upload_at || '', fakeGps: !!p.is_fake_gps, url });
      }
      return out;
    }
    /** Tạo link in phiếu (A5 hoặc 80x80) cho 1 hay nhiều mã đơn */
    const PRINT_HOST = 'https://online-gateway.ghn.vn/a5/public-api/';
    async function printLink(codes, size) {
      const list = (codes || []).map((c) => String(c).toUpperCase().trim()).filter(Boolean);
      if (!list.length) throw new Error('Không có mã đơn để in');
      const body = { order_codes: list.join(',') };
      if (size === '80') {
        const r = await lm(P.PRINT_80, body, '', true);
        const url = typeof r.data === 'string' ? r.data : (r.data && (r.data.url || r.data.link)) || (/^https?:/.test(String(r.message || '')) ? r.message : '');
        if (!url) throw new Error('Không nhận được link in 80x80');
        return url;
      }
      const r = await lm(P.PRINT_A5, body, '', true);
      const tk = r.data && r.data.token; if (!tk) throw new Error('Không nhận được token in A5');
      return `${PRINT_HOST}printA5?token=${encodeURIComponent(tk)}`;
    }
    // --- RPC: noibo hỏi tên/SĐT người nhận -> worker trả lời ---
    const rpcSeen = new Set();
    async function handleRpc() {
      if (!hb.ready || hb.auth === 'expired') return; // yêu cầu chỉ đọc -> tab nhanh nào sẵn sàng cũng trả lời
      const reqs = store.get(K.RPC, {}); const done = store.get(K.RPCRES, {});
      for (const [id, q] of Object.entries(reqs)) {
        if (done[id] || rpcSeen.has(id) || Date.now() - q.at > 120000) continue;
        if (q.ver && SCRIPT_VER && verNewer(q.ver, SCRIPT_VER)) continue; // tab này cũ hơn noibo -> để tab bản mới trả lời
        rpcSeen.add(id);
        (async () => {
          let out;
          if (q.op === 'print' || q.op === 'pod' || q.op === 'trips') { // in phiếu / ảnh POD / chuyến của BC
            try {
              let data;
              if (q.op === 'print') data = { url: await printLink(q.codes, q.size) };
              else if (q.op === 'pod') data = { pods: await podOf(q.orderCode) };
              else {
                const on = await onTrips(q.hub, 'ON_TRIP', true); const nw = (await onTrips(q.hub, 'NEW', true)).filter((t) => t.driverId);
                data = { trips: [...on, ...nw].map((t) => ({ tripCode: t.tripCode, status: t.status, driverId: String(t.driverId || ''), driverName: t.driverName || '', deliverCount: t.deliverCount, pickCount: t.pickCount, returnCount: t.returnCount, startTime: t.startTime || t.createdTime || '' })) };
              }
              out = { ok: true, data };
            } catch (e) { out = { ok: false, err: e.message }; }
            const all = store.get(K.RPCRES, {}); all[id] = Object.assign(out, { at: Date.now() }); store.set(K.RPCRES, all);
            return;
          }
          const code = String(q.orderCode).toUpperCase().trim();
          const [pt, rc] = await Promise.allSettled([partiesOf(code, true), receiverOf(code, q.hubs, true)]);
          if (pt.status === 'rejected' && rc.status === 'rejected') out = { ok: false, err: rc.reason.message };
          else {
            const p = pt.status === 'fulfilled' ? pt.value : {};
            out = { ok: true, data: Object.assign({ name: '', phone: '' }, rc.status === 'fulfilled' ? rc.value : { rcvErr: rc.reason.message },
              { sender: p.sender || null, ret: p.ret || null, action: p.action || '', opStatus: p.status || '', weight: p.weight || null }) };
          }
          const all = store.get(K.RPCRES, {}); all[id] = Object.assign(out, { at: Date.now() });
          Object.keys(all).forEach((k) => { if (Date.now() - all[k].at > 600000) delete all[k]; });
          store.set(K.RPCRES, all);
        })();
      }
    }

    /** Phản hồi cho thấy token / chữ ký X-Sig hết hạn? */
    function isAuthFail(r) {
      const b = r.body || {}; const txt = `${b.message || ''} ${b.code_message || ''} ${r.error || ''}`;
      return r.status === 401 || Number(b.code) === 401 || ((r.status === 400 || r.status === 403) && AUTH_RE.test(txt));
    }
    /** Cập nhật trạng thái xác thực (lưu vào nhịp tim) */
    function setAuth(state, msg) {
      const was = hb.auth; hb.auth = state; hb.authAt = Date.now(); hb.authMsg = msg || '';
      if (was !== state) beat();
      if (was === 'expired' && state === 'ok') setTimeout(() => loop().catch(() => {}), 500); // token sống lại -> chạy tiếp hàng đợi
    }
    /** Kiểm tra sức khoẻ: gọi 1 API chỉ đọc với mã đơn giả -> 2xx (dù báo không tìm thấy đơn) = token & chữ ký còn hạn */
    async function healthCheck() {
      if (hb.busy) return;
      const r = await rawExec({ op: 'call', url: P.DELIVERY_INFO, data: { orderCode: 'GHNDHEALTHCHK' }, wh: '' });
      if (!r.ok && !r.status) { hb.ready = false; hb.error = r.error || 'Chưa nạp được client Lastmile'; beat(); return; }
      hb.ready = true; hb.error = '';
      if (isAuthFail(r)) setAuth('expired', `HTTP ${r.status} ${(r.body && r.body.message) || r.error || ''}`); else setAuth('ok');
      beat();
    }

    /** Gọi API Lastmile: retry lỗi tạm thời, kiểm tra mã lỗi nghiệp vụ (giống script Sự cố) */
    async function lm(url, data, wh, hi) {
      let lastErr;
      for (let attempt = 0; attempt <= 2; attempt++) {
        const r = await rawExec({ op: 'call', url, data, wh: wh ? String(wh) : '' }, hi);
        if (r.status === 429 || r.status >= 500 || (!r.ok && !r.status)) { lastErr = new Error(r.error || `HTTP ${r.status}`); await sleep(800 * (attempt + 1)); continue; }
        if (isAuthFail(r)) { setAuth('expired', `HTTP ${r.status} ${(r.body && r.body.message) || r.error || ''}`); throw Object.assign(new Error('Token / chữ ký Lastmile hết hạn – tải lại tab nhanh.ghn.vn'), { fatal: true }); }
        if (r.ok || (r.status >= 200 && r.status < 300)) setAuth('ok');
        if (r.status === 403) throw new Error(`Tài khoản Lastmile không có quyền kho ${wh || ''}`);
        if (wh && r.wh && r.wh !== String(wh)) throw new Error(`Không ghi đè được kho (gửi ${r.wh}, cần ${wh})`);
        const j = r.body || {};
        const st = j.status !== undefined ? String(j.status).toUpperCase() : '';
        const code = j.code ?? j.status_code;
        const ok = r.ok && !/^(ERROR|FAIL|FAILED|NOT_OK)$/.test(st) && (st === 'OK' || code === undefined || [0, 200].includes(Number(code))) && j.success !== false;
        if (!ok) throw Object.assign(new Error(j.message || j.code_message || r.error || `Mã lỗi ${code}`), { raw: j });
        return j;
      }
      throw lastErr || new Error('Lỗi không xác định');
    }

    // --- A3. Nghiệp vụ gán chuyến cho 1 đơn ---
    async function onTrips(hub, status, hi) {
      const r = await lm(P.TRIP_LIST, { hub_id: String(hub), status, offset: 0, limit: 100, reverse: 1 }, hub, hi);
      return (Array.isArray(r.data) ? r.data : []).sort((a, b) => String(b.createdTime || '').localeCompare(String(a.createdTime || '')));
    }
    async function isScanned(orderCode, tripCode, hub) {
      const r = await lm(P.GET_SCAN_ITEM, { tripCode, orderCode }, hub); let hit = null;
      Object.values(r.data || {}).forEach((v) => { if (Array.isArray(v)) v.forEach((it) => { if (String(it.orderCode).toUpperCase() === orderCode) hit = hit || it; }); });
      return !!(hit && hit.isScanned);
    }

    /** NV PTTT dự phòng: "3001234" (mọi BC) hoặc "20626000:3001234, 21xxxxx:3005678" (theo BC). Trả mã NV cho kho hub */
    function ptttFor(hub) {
      const m = parsePttt((store.get(K.CFG, {}) || {}).pttt);
      return m[String(hub)] || m['*'] || '';
    }

    async function processJob(job) {
      const code = String(job.orderCode).toUpperCase().trim();
      const out = (status, msg, extra) => Object.assign({ status, msg, at: Date.now(), token: job.token, orderCode: code }, extra || {});

      const trP = fetchTracking(code).catch((e) => ({ err: e.message })); // chạy song song với các lệnh Lastmile
      const di = await lm(P.DELIVERY_INFO, { orderCode: code });
      const d = di && di.data && !Array.isArray(di.data) ? di.data : null;
      const om = await lm(P.OMS_MULTI, { orderCodes: [code], data: ['operation', 'location', 'picking'] });
      const n = (Array.isArray(om.data) ? om.data[0] : null) || {};
      const op = n.operation; const loc = n.location || {};
      if (!op || op.status === 'NOT_FOUND') return out('failed', 'Không tra được thông tin đơn (mã đơn không tồn tại?)');
      if (op.isCancel) return out('skipped', 'Đơn đã huỷ');
      const type = op.action;
      if (!TYPE_VI[type]) return out('skipped', `Đơn không ở luồng lấy/giao/trả (action ${type || '—'}, ${op.status || ''})`);
      // Đơn đang nằm trong 1 chuyến chưa có kết quả -> không gán thêm
      if (d && d.tripCode && !d.finishedAt) {
        return out('already', `Đơn đang trong chuyến ${d.tripCode} – NV ${d.driverName || ''} (${d.driverId || ''}), chưa có kết quả`,
          { tripCode: d.tripCode, driverName: d.driverName, driverId: d.driverId, type: d.type || type });
      }
      if (BLOCKED.includes(op.status)) return out('skipped', `Trạng thái đơn ${op.status} – không gán chuyến`);
      if (type === 'DELIVER' && op.status && !DELIVER_OK.includes(op.status)) return out('failed', `Trạng thái ${op.status} không hợp lệ để gán Giao`);
      const hub = String(type === 'PICK' ? (loc.pickId || '') : type === 'DELIVER' ? (loc.deliverId || '') : (loc.returnId || loc.currentId || ''));
      if (!hub) return out('failed', 'Không xác định được kho xử lý của đơn');
      if (type !== 'PICK' && loc.currentId && String(loc.currentId) !== hub) return out('failed', `Đơn đang ở kho ${loc.currentId}, chưa về kho ${hub}`);

      const dry = !!(store.get(K.CFG, {}) || {}).dryRun; // chế độ mô phỏng: không ghi gì lên hệ thống
      const needScan = type === 'DELIVER' && op.status === 'FAIL_TO_DELIVER' && d && d.tripCode && d.finishedAt && String(d.hubId || hub) === hub;
      // NV cũ của đơn TẠI KHO NÀY theo lịch sử (mới -> cũ); bổ sung tài xế chuyến gần nhất bên Lastmile
      const oldTrip = d && d.tripCode;
      const emp = await (async () => {
        const tr = await trP; if (tr.err) return { err: tr.err };
        const dd = lastDriver(tr.logs, type);
        return Object.assign(dd || { err: 'lịch sử chưa có NV giao/lấy' }, { orderInfo: tr.orderInfo, logs: tr.logs });
      })();
      const hist = hubDrivers(emp && emp.logs, hub);
      const ft = failToday(emp && emp.logs); // ⚠️ đã đi chuyến hôm nay và thất bại
      const out0 = out; const outF = (st, m, ex) => out0(st, m, Object.assign({ failToday: ft }, ex || {}));
      if (d && d.driverId && String(d.hubId || hub) === hub && !hist.some((x) => x.id === String(d.driverId))) hist.push({ id: String(d.driverId), action: 'chuyến gần nhất', at: d.finishedAt });
      const histNote = hist.length ? `NV cũ tại kho: ${hist.slice(0, 5).map((x) => x.id).join(', ')}` : `chưa có NV cũ tại kho${emp && emp.err ? ' (' + emp.err + ')' : ''}`;

      // Chuyến hiện có của bưu cục: đang chạy + chờ xuất kho đã có tài xế (bỏ chuyến cũ của đơn)
      const onTrip = (await onTrips(hub, 'ON_TRIP')).filter((t) => t.tripCode !== oldTrip);
      const newTrips = (await onTrips(hub, 'NEW')).filter((t) => t.driverId && t.tripCode !== oldTrip);
      const all = [...onTrip, ...newTrips];
      const brief = (t) => ({ tripCode: t.tripCode, status: t.status, driverId: String(t.driverId || ''), driverName: t.driverName || '', deliverCount: t.deliverCount, pickCount: t.pickCount, returnCount: t.returnCount, startTime: t.startTime || t.createdTime || '' });
      if (!all.length) {
        const first = job.firstWaitAt || Date.now();
        if (Date.now() - first > WAIT_EXPIRE_MS) return outF('failed', `Kho ${hub} không có chuyến khả dụng sau 12 giờ`);
        return outF('waiting', `Kho ${hub} chưa có chuyến nào – thử lại sau 10 phút · ${histNote}`, { nextAt: Date.now() + WAIT_RETRY_MS, firstWaitAt: first, hub });
      }

      // Xác định chuyến đích
      let target = null; let why = ''; let oldEmp = null;
      if (job.pickTrip) {
        target = all.find((t) => t.tripCode === job.pickTrip);
        if (!target) return outF('choose', `Chuyến đã chọn ${job.pickTrip} không còn khả dụng – chọn lại · ${histNote}`, { hub, type, trips: all.map(brief), hist });
        why = 'chuyến do anh chọn';
      } else if (type === 'PICK' || type === 'RETURN' || /Hối\s*(lấy|trả)/i.test(String(job.reasonKey || ''))) {
        // Phiếu hối LẤY / TRẢ: gán luôn vào chuyến ĐẦU TIÊN trong danh sách chuyến của BC
        // (cùng thứ tự ô "Chuyến của BC": đang chạy trước, chờ xuất kho sau; mới tạo trước)
        target = all[0];
        why = `hối ${type === 'RETURN' || /trả/i.test(String(job.reasonKey || '')) ? 'trả' : 'lấy'} → chuyến đầu tiên của BC`;
        oldEmp = hist[0] || null;
      } else {
        for (const h of hist) { // NV cũ mới nhất đang có chuyến CHẠY -> ưu tiên; không có thì chuyến chờ xuất kho của NV đó
          target = onTrip.find((t) => String(t.driverId) === h.id) || newTrips.find((t) => String(t.driverId) === h.id);
          if (target) { oldEmp = h; why = oldEmpText(h, type); break; }
        }
        // Đơn KHÔNG có log NV cũ tại kho -> dùng NV PTTT đã lưu (theo BC hoặc mặc định)
        let ptttNote = '';
        if (!target && !hist.length) {
          const pid = ptttFor(hub);
          if (pid) {
            target = onTrip.find((t) => String(t.driverId) === pid) || newTrips.find((t) => String(t.driverId) === pid);
            if (target) why = `không có log NV cũ → NV PTTT ${pid} đang có chuyến`;
            else ptttNote = ` · NV PTTT ${pid} chưa có chuyến tại kho ${hub}`;
          } else ptttNote = ` · chưa lưu NV PTTT cho kho ${hub}`;
        }
        if (!target) {
          return outF('choose', `${hist.length ? 'Không NV cũ nào của kho đang có chuyến' : 'Đơn chưa có log NV cũ tại kho'} – cần chọn 1 trong ${all.length} chuyến của BC · ${histNote}${ptttNote}`,
            { hub, type, trips: all.map(brief), hist, pttt: ptttFor(hub), nextAt: Date.now() + WAIT_RETRY_MS });
        }
      }

      // Đơn Giao thất bại: bắn kiểm ở chuyến cũ trước khi gán (giống web / script Sự cố)
      let scanMsg = '';
      if (needScan && !dry) {
        try { await lm(P.SCAN_ITEM, { tripCode: d.tripCode, orderCode: code }, hub); } catch (e) { if (e.fatal) throw e; }
        if (!(await isScanned(code, d.tripCode, hub))) return outF('failed', `Bắn kiểm ở chuyến cũ ${d.tripCode} chưa ghi nhận`);
        scanMsg = `đã bắn kiểm ở ${d.tripCode}; `;
      }
      const t = target;
      if (dry) {
        return outF('simulated', `[MÔ PHỎNG] ${needScan ? `Sẽ bắn kiểm ở ${d.tripCode}, ` : ''}sẽ gán vào chuyến ${TYPE_VI[type]} ${t.tripCode} – NV ${t.driverName || '?'} (${t.driverId || '?'}) – ${why} · ${histNote}`,
          { tripCode: t.tripCode, driverName: t.driverName, driverId: t.driverId, type, hub, order: await orderSummary(code, hub, emp && emp.orderInfo) });
      }
      try {
        const r = await lm(P.ADD_ITEM, { tripCode: t.tripCode, type, orderCodes: [code], confirmWarning: false, unpackOrderCodes: [] }, hub);
        const per = Array.isArray(r.data) ? r.data.find((x) => String(x.orderCode || '').toUpperCase() === code) : null;
        if (per && per.status && String(per.status).toUpperCase() !== 'OK') throw new Error(per.message || per.status);
        let verified = false;
        try {
          const it = await lm(P.GET_ITEMS, { orderCode: code, offset: 0, limit: 50, TripCode: t.tripCode }, hub);
          verified = JSON.stringify(it).toUpperCase().includes(`"${code}"`);
        } catch (_) { /* không xác nhận được -> tin kết quả add-item */ }
        return outF('assigned', `${scanMsg}Đã gán vào chuyến ${TYPE_VI[type]} ${t.tripCode} – NV ${t.driverName || '?'} (${t.driverId || '?'}) – ${why}` +
          (verified ? '' : ' · chưa thấy trong DS chuyến, kiểm tra lại'),
          { tripCode: t.tripCode, driverName: t.driverName, driverId: t.driverId, type, hub, verified, why, oldEmp, assignedAt: Date.now(), order: await orderSummary(code, hub, emp && emp.orderInfo) });
      } catch (e) {
        if (e.fatal) throw e;
        // Gán lỗi ở chuyến đã xác định -> hỏi chọn chuyến khác (không tự nhảy sang chuyến bất kỳ)
        return outF('choose', `Gán vào ${t.tripCode} lỗi: ${e.message} – chọn chuyến khác · ${histNote}`, { hub, type, trips: all.filter((x) => x.tripCode !== t.tripCode).map(brief), hist });
      }
    }

    // --- A4. Vòng lặp xử lý hàng đợi (chỉ tab leader) ---
    function eligible(job, res) {
      if (!res || res.token !== job.token) return true;
      if (res.status === 'waiting') return (res.nextAt || 0) <= Date.now();
      if (res.status === 'choose') return !!res.nextAt && res.nextAt <= Date.now();
      if (res.status === 'running') return Date.now() - res.at > 3 * 60e3; // tab chết giữa chừng
      return false;
    }
    function putResult(ticketId, r) {
      const all = store.get(K.RESULTS, {}); all[ticketId] = r;
      const keys = Object.keys(all); if (keys.length > 800) keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - 800).forEach((k) => delete all[k]);
      store.set(K.RESULTS, all);
    }
    async function loop() {
      if (hb.busy || !hb.ready || hb.auth === 'expired' || !isLeader(K.LEAD_LM)) return;
      const jobs = store.get(K.JOBS, {}); const results = store.get(K.RESULTS, {});
      const next = Object.values(jobs).filter((j) => eligible(j, results[j.ticketId])).sort((a, b) => a.enqueuedAt - b.enqueuedAt)[0];
      if (!next) return;
      hb.busy = true; hb.lastJob = `${next.orderCode} (phiếu ${next.number})`; beat();
      const prev = results[next.ticketId];
      putResult(next.ticketId, { status: 'running', msg: 'Đang xử lý…', at: Date.now(), token: next.token, orderCode: next.orderCode });
      try {
        const job = Object.assign({}, next, { firstWaitAt: prev && prev.token === next.token ? prev.firstWaitAt : undefined });
        putResult(next.ticketId, await processJob(job));
      } catch (e) {
        putResult(next.ticketId, { status: e.fatal ? 'waiting' : 'failed', msg: e.message, at: Date.now(), token: next.token, orderCode: next.orderCode, nextAt: Date.now() + 60e3 });
        if (e.fatal) hb.error = e.message;
      } finally { hb.busy = false; beat(); }
    }
    function beat() {
      if (isLeader(K.LEAD_LM)) store.set(K.HB, { ts: Date.now(), ready: hb.ready, error: hb.error, busy: hb.busy, lastJob: hb.lastJob, tab: TAB_ID,
        auth: hb.auth, authAt: hb.authAt, authMsg: hb.authMsg, ver: SCRIPT_VER });
    }

    // Khởi động: nạp client ký + kiểm tra token ngay -> sau đó 5 phút/lần; chưa nạp được client thì thử lại 30s/lần
    setTimeout(() => healthCheck().catch(() => {}), 1500);
    setInterval(() => { if (!hb.ready) healthCheck().catch(() => {}); else beat(); }, 30000);
    setInterval(() => healthCheck().then(() => loop()).catch(() => {}), CYCLE_MS);
    setInterval(() => loop().catch(() => {}), 10000);
    store.on(K.JOBS, () => setTimeout(() => loop().catch(() => {}), 500));
    store.on(K.RPC, () => setTimeout(() => handleRpc().catch(() => {}), 100));
    setInterval(() => handleRpc().catch(() => {}), 15000);
  }

  // ==================================================================
  // B. NOIBO: DASHBOARD + PHÁT VIỆC + TỰ PHẢN HỒI
  // ==================================================================
  /**
   * headless = true: chạy trên tab nhanh.ghn.vn, KHÔNG dựng giao diện; chỉ chạy chu kỳ nền 1 phút
   * (dò phiếu mới, tự gán, tự phản hồi, Gtalk) bằng token noibo đã lưu khi mở noibo lần gần nhất.
   */
  function initNoibo(headless) {
    const HEADLESS = !!headless;
    // ------------------------------------------------------------------
    // B1. CẤU HÌNH
    // ------------------------------------------------------------------
    const API = 'https://cm-gateway.ghn.vn/ticket-connector/public-api/web/';
    const DETAIL_URL = (id) => `${location.origin}/ghn-ticket/detail/${id}`;
    const LM_URL = 'https://nhanh.ghn.vn/lastmile/trip-list';
    const PER_PAGE = 200, CONCURRENCY = 4, SOON_MS = 4 * 3600e3;
    const LS_KEY = 'ghnd.filters.v1';
    const POLL_MS = POLL_NB_MS;           // chu kỳ nền: 1 phút, chạy kể cả khi chưa mở dashboard (noibo hoặc nhanh)
    const CSKH_GROUP = 3;
    const DEFAULT_TEMPLATE = 'Bưu cục đã tiếp nhận yêu cầu. Đơn {order} đã được gán vào chuyến {loai} {trip} – NV {driver} để xử lý.';
    const OLD_TEMPLATES = ['Bưu cục đã tiếp nhận yêu cầu. Đơn {order} đã được gán vào chuyến {loai} {trip} – NV {driver} để xử lý. (Phản hồi tự động)'];

    const GROUP_META = {
      1: { name: 'Khách hàng', color: '#257de0' },
      3: { name: 'CSKH', color: '#f47230' },
      4: { name: 'Phạt', color: '#00b894' },
      5: { name: 'Sự cố', color: '#f2a600' },
      6: { name: 'Yêu cầu', color: '#ee7fac' },
    };
    const PRIORITY = { 1: 'Thấp', 2: 'Trung bình', 3: 'Cao', 4: 'Khẩn cấp' };
    const SLA_META = {
      overdue: { label: 'Quá hạn', icon: '⛔', color: '#dc3c3d' },
      soon: { label: 'Sắp hạn <4h', icon: '⚠️', color: '#fbb315' },
      ok: { label: 'Còn hạn', icon: '✅', color: '#0aac23' },
      none: { label: 'Không áp SLA', icon: '○', color: '#9c9c9c' },
      closed: { label: 'Đã đóng', icon: '✔', color: '#c2c2c2' },
    };
    const AA_META = {
      queued: { label: 'Chờ gán', icon: '⏳', cls: 'aa-q' },
      running: { label: 'Đang gán', icon: '🔄', cls: 'aa-q' },
      waiting: { label: 'Chờ chuyến', icon: '🕒', cls: 'aa-w' },
      choose: { label: 'Cần chọn chuyến', icon: '🟠', cls: 'aa-c' },
      assigned: { label: 'Đã gán', icon: '✅', cls: 'aa-ok' },
      simulated: { label: 'Mô phỏng', icon: '🧪', cls: 'aa-q' },
      already: { label: 'Đã có chuyến', icon: 'ℹ️', cls: 'aa-i' },
      skipped: { label: 'Bỏ qua', icon: '➖', cls: 'aa-i' },
      failed: { label: 'Lỗi gán', icon: '❌', cls: 'aa-err' },
    };
    const REASON_FIELDS = ['ly_do_hoi_giao_lay_tra', 'ly_do_khieu_nai', 'ly_do_yeu_cau_khac', 'ly_do_thay_doi_thong_tin',
      'ly_do_tu_van', 'nguyen_nhan_khieu_nai', 'violation_detail', 'violation_details_system', 'operation_issue', 'other_issue'];

    // ------------------------------------------------------------------
    // B2. TOKEN + API
    // ------------------------------------------------------------------
    /** Token noibo: đọc cookie trên noibo và LƯU vào GM để tab nhanh dùng khi chạy nền */
    const NBTOK = 'ghnd.nb.token';
    function getToken() {
      if (HEADLESS) { const t = store.get(NBTOK, null); return (t && !t.bad && t.token) || ''; }
      const c = document.cookie.split('; ').find((x) => x.startsWith('token_ghn_ticket='));
      const tok = c ? decodeURIComponent(c.split('=').slice(1).join('=')) : '';
      if (tok) { const o = store.get(NBTOK, null); if (!o || o.token !== tok || o.bad || Date.now() - (o.at || 0) > 10 * 60e3) store.set(NBTOK, { token: tok, at: Date.now() }); }
      return tok;
    }
    class AuthError extends Error {}
    /** Gọi API noibo: trên noibo dùng fetch; trên nhanh (chạy nền) dùng GM_xmlhttpRequest vì khác tên miền */
    function nbRequest(url, method, token, body) {
      if (!HEADLESS) {
        return fetch(url, { method, headers: { 'Content-Type': 'application/json', Accept: 'application/json', token }, body: body ? JSON.stringify(body) : undefined })
          .then((res) => res.json().catch(() => ({ code: res.status, message: 'Phản hồi không hợp lệ' })));
      }
      return new Promise((resolve) => {
        GM_xmlhttpRequest({
          method, url, timeout: 30000, data: body ? JSON.stringify(body) : undefined,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', token },
          onload: (r) => { try { resolve(JSON.parse(r.responseText)); } catch (_) { resolve({ code: r.status, message: 'Phản hồi không hợp lệ' }); } },
          onerror: () => resolve({ code: 0, message: 'Lỗi mạng' }), ontimeout: () => resolve({ code: 0, message: 'Hết thời gian chờ' }),
        });
      });
    }
    async function api(path, { method = 'GET', body } = {}) {
      const token = getToken();
      if (!token) throw new AuthError(HEADLESS ? 'Chưa có token noibo – mở noibo.ghn.vn/ghn-ticket 1 lần để lưu token' : 'Chưa có token. Mở trang Quản lý phiếu (ghn-ticket) và đăng nhập trước.');
      const j = await nbRequest(API + path, method, token, body);
      if (j.code === 401 && HEADLESS) { const t = store.get(NBTOK, null); if (t) store.set(NBTOK, Object.assign(t, { bad: true })); } // đánh dấu token hỏng
      if (j.code === 401) throw new AuthError('Token hết hạn. Tải lại trang ghn-ticket (đăng nhập lại) rồi mở lại dashboard.');
      if (j.code !== 200) throw new Error(`${path.split('?')[0]}: ${j.code_message_value || j.message}`);
      return j.data;
    }

    // ------------------------------------------------------------------
    // B3. STATE
    // ------------------------------------------------------------------
    const S = {
      meta: { states: {}, types: {}, warehouses: [], user: '' },
      rows: [], loadedAt: null, loading: false, reloadPending: false,
      server: loadFilters(),
      cross: { group: new Set(), state: new Set(), type: new Set(), wh: new Set(), owner: new Set(), sla: new Set() },
      sort: { key: '_deadlineTs', dir: 1 }, page: 0, pageSize: 50, q: '', autoTimer: null, view: 'main',
      pen: { key: '', rows: null, loading: false, err: '', at: null, n: 0 }, // dữ liệu riêng cho màn Phiếu bị phạt (gồm phiếu đã đóng)
    };
    function ymd(d) { const z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; }
    function loadFilters() {
      const def = { from: ymd(new Date(Date.now() - 6 * 864e5)), to: ymd(new Date()), group: '', wh: '', priority: '', openOnly: true, search: '', maxRows: 10000 };
      try { return Object.assign(def, JSON.parse(localStorage.getItem(LS_KEY) || '{}')); } catch (e) { return def; }
    }
    function saveFilters() { try { localStorage.setItem(LS_KEY, JSON.stringify(S.server)); } catch (e) { /* bỏ qua */ } }
    const cfg = () => {
      const c = Object.assign({ enabled: false, enabledAt: 0, reply: true, dryRun: false, pttt: '', template: DEFAULT_TEMPLATE }, store.get(K.CFG, {}));
      if (OLD_TEMPLATES.includes(c.template)) c.template = DEFAULT_TEMPLATE; // mẫu cũ đã lưu -> dùng mẫu mới
      return c;
    };

    // ------------------------------------------------------------------
    // B4. TẢI DỮ LIỆU
    // ------------------------------------------------------------------
    let metaPromise = null;
    function loadMeta() {
      if (!metaPromise) {
        metaPromise = (async () => {
          const [states, types, user] = await Promise.all([api('ticket/state-all'), api('ticket/type-all'), api('user-info')]);
          states.forEach((s) => (S.meta.states[s.value] = s));
          types.forEach((t) => (S.meta.types[t.value] = t));
          S.meta.warehouses = (user && user.warehouses) || [];
          S.meta.user = (user && user.name) || '';
        })().catch((e) => { metaPromise = null; throw e; });
      }
      return metaPromise;
    }
    function openStateIds(group) {
      return Object.values(S.meta.states).filter((s) => s.state_type_id !== 5 && (!group || s.group_ids.includes(+group))).map((s) => s.value);
    }
    function searchBody(page, f = S.server) {
      return {
        search_text: (f.search || '').trim() || null, from_date: f.from, to_date: f.to, page, per_page: PER_PAGE, type_tickets: null,
        group_id: f.serverGroup ? +f.serverGroup : null, state_ids: f.openOnly ? openStateIds(f.serverGroup) : null,
        warehouse_ops_code: f.wh || null, sort_order: 'desc', sort_by: 'created_at',
        priority_ids: f.priority ? [+f.priority] : null, employee_id: null,
      };
    }
    async function loadAll() {
      if (S.loading) { S.reloadPending = true; return; } // đổi bộ lọc khi đang tải -> tải lại ngay sau
      S.loading = true; setStatus('Đang tải…');
      try {
        await loadMeta();
        const seen = new Map(); let page = 0; let done = false;
        while (!done && seen.size < S.server.maxRows) {
          const batches = await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => api('ticket/search', { method: 'POST', body: searchBody(page + i) })));
          for (const b of batches) { const arr = b || []; arr.forEach((r) => seen.set(r.id, r)); if (arr.length < PER_PAGE) done = true; }
          page += CONCURRENCY;
          setStatus(`Đang tải… ${seen.size.toLocaleString('vi-VN')} phiếu`);
          if (S.reloadPending) break;
        }
        if (!S.reloadPending) {
          S.rows = [...seen.values()].map(enrich); S.loadedAt = new Date(); S.page = 0;
          const capped = !done ? ` · ⚠️ chạm giới hạn ${S.server.maxRows.toLocaleString('vi-VN')} dòng` : '';
          setStatus(`Cập nhật ${S.loadedAt.toLocaleTimeString('vi-VN')} · ${S.rows.length.toLocaleString('vi-VN')} phiếu${capped}`);
          render();
          loadPenalty(S.view === 'penalty'); // ở màn phạt: tải lại đủ phiếu đã đóng; màn khác: chỉ tải khi đổi ngày/BC (để số ở menu trái đúng)
        }
      } catch (e) { setStatus('❌ ' + e.message, true); }
      finally {
        S.loading = false;
        if (S.reloadPending) { S.reloadPending = false; loadAll(); }
      }
    }
    function enrich(r) {
      const st = S.meta.states[r.state_id] || { name: `#${r.state_id}`, state_type_id: 0 };
      const closed = st.state_type_id === 5;
      const dl = r.close_escalation_at || r.escalation_at || r.deadline_at;
      const ts = dl ? Date.parse(dl) : null; const now = Date.now();
      const overdueState = /quá hạn/i.test(st.name || '');
      const sla = closed ? 'closed' : overdueState ? 'overdue' : !ts ? 'none' : ts < now ? 'overdue' : ts - now < SOON_MS ? 'soon' : 'ok';
      const reason = REASON_FIELDS.map((k) => r[k]).find((v) => v && String(v).trim()) || '';
      return Object.assign(r, {
        _group: r.group_id, _groupName: (GROUP_META[r.group_id] || {}).name || `Nhóm ${r.group_id}`,
        _state: st, _stateName: st.name, _closed: closed,
        _type: (S.meta.types[r.type] || {}).name || r.type || '—',
        _wh: (r.warehouse_name && (r.warehouse_name.label || r.warehouse_name.value)) || '—',
        _owner: (r.ghn_owner && r.ghn_owner.label) || 'Chưa phân công',
        _deadlineTs: ts ?? Infinity, _sla: sla, _createdTs: Date.parse(r.created_at), _reason: reason, _day: ymd(new Date(r.created_at)),
        // Mã đơn: phiếu CSKH có order_code; phiếu sự cố/phạt… nằm trong trường orders (JSON: order_code, damage_value)
        _orders: ticketOrders(r), _orderCode: r.order_code || (ticketOrders(r)[0] || {}).order_code || '',
      });
    }

    // ------------------------------------------------------------------
    // B4b. PHẠT PHIẾU HỐI GIAO/LẤY/TRẢ/LUÂN CHUYỂN (theo chính sách phạt)
    //   - SLA 2 giờ. Bắt đầu tính: tạo trước 07:00 -> 07:00; 07:00 đến trước cut-off -> lúc tạo;
    //     từ cut-off -> 07:00 ngày kế tiếp. Luân chuyển: từ lúc kho tiếp nhận (received_at).
    //   - Cut-off BC/Kho KH lớn: Lấy 16:00 · Giao 13:00 · Trả 13:00. Kho Giao Hàng Nặng: Lấy 09:00 · Giao 09:00 · Trả không áp dụng.
    //   - 20.000đ/giờ trễ (lẻ phút làm tròn lên 1 giờ), cho mỗi NV áp dụng; trần 200.000đ/NV/phiếu, 3.000.000đ/NV/tháng.
    // ------------------------------------------------------------------
    const PEN = { SLA_H: 2, PER_H: 20000, CAP_TICKET: 200000, CAP_MONTH: 3000000, START_H: 7,
      CUT: { normal: { L: 16, G: 13, T: 13 }, heavy: { L: 9, G: 9, T: null } } };
    const PEN_TYPE_VI = { G: 'Hối giao', L: 'Hối lấy', T: 'Hối trả', LC: 'Luân chuyển' };
    /** Loại phiếu GLT theo lý do hối (phiếu CSKH); null = không thuộc chính sách */
    function penType(r) {
      if (r.group_id !== 3) return null;
      const x = String(r.ly_do_hoi_giao_lay_tra || '').toLowerCase();
      if (!x) return null;
      if (/transport|luân chuyển|luan chuyen/.test(x)) return 'LC';
      if (/lấy|lay/.test(x)) return 'L';
      if (/trả|tra hang|hoàn/.test(x)) return 'T';
      if (/giao|gtbtt|gt1p/.test(x)) return 'G';
      return null;
    }
    /** Kho Giao Hàng Nặng: mã khai báo trong Cài đặt, hoặc tên kho có chữ "nặng" */
    function isHeavyWh(r) {
      const code = String((r.warehouse_name && r.warehouse_name.value) || '');
      const list = String(cfg().heavyWh || '').split(/[\s,;]+/).filter(Boolean);
      return list.includes(code) || /nặng/i.test((r.warehouse_name && r.warehouse_name.label) || '');
    }
    const atHour = (ts, h, addDays) => { const d = new Date(ts); d.setHours(h, 0, 0, 0); if (addDays) d.setDate(d.getDate() + addDays); return d.getTime(); };
    /** Tính phạt 1 phiếu -> null nếu không thuộc chính sách */
    function penaltyOf(r, now = Date.now()) {
      const t = penType(r); if (!t) return null;
      const heavy = isHeavyWh(r);
      const created = Date.parse(r.created_at);
      let start; let note = '';
      if (t === 'LC') {
        start = r.received_at ? Date.parse(r.received_at) : created;
        if (!r.received_at) note = 'chưa có giờ kho tiếp nhận – tạm tính từ lúc tạo';
      } else {
        const cut = PEN.CUT[heavy ? 'heavy' : 'normal'][t];
        if (cut == null) return { type: t, heavy, na: true, fine: 0, hours: 0, raw: 0, note: 'Hối trả tại Kho Giao Hàng Nặng: không áp dụng' };
        const d = new Date(created); const h = d.getHours() + d.getMinutes() / 60;
        start = h < PEN.START_H ? atHour(created, PEN.START_H) : h < cut ? created : atHour(created, PEN.START_H, 1);
      }
      // HẠN SLA = "Hạn xử lý" của phiếu trên hệ thống (close_escalation_at…); thiếu mới tự tính theo cut-off + 2 giờ
      const sysDl = isFinite(r._deadlineTs) ? r._deadlineTs : null;
      const deadline = sysDl || start + PEN.SLA_H * 3600e3;
      if (!sysDl) note = [note, 'phiếu không có Hạn xử lý – tự tính theo cut-off + 2 giờ'].filter(Boolean).join(' · ');
      const closeAt = r.close_at ? Date.parse(r.close_at) : null;
      const closed = !!(r._closed && closeAt);
      const month = ymd(new Date(deadline)).slice(0, 7);
      // Phiếu CHƯA ĐÓNG: chưa tính phạt; chỉ ghi nhận đang quá hạn bao nhiêu giờ để cảnh báo xử lý
      if (!closed) {
        const lateNow = Math.max(0, now - deadline);
        return { type: t, heavy, start, deadline, closeAt: null, open: true, hours: 0, raw: 0, fine: 0, pendHours: lateNow ? Math.ceil(lateNow / 3600e3) : 0, note, month };
      }
      // Phiếu ĐÃ ĐÓNG sau hạn SLA -> phạt theo số giờ trễ (lẻ phút -> 1 giờ), trần 200.000đ/phiếu
      const lateMs = Math.max(0, closeAt - deadline);
      const hours = lateMs ? Math.ceil(lateMs / 3600e3) : 0;
      const raw = hours * PEN.PER_H; const fine = Math.min(raw, PEN.CAP_TICKET);
      return { type: t, heavy, start, deadline, closeAt, open: false, hours, raw, fine, pendHours: 0, note, month };
    }
    /** Khoá dữ liệu màn phạt: đổi khoảng ngày / BC thì tải lại */
    const penKey = () => `${S.server.from}|${S.server.to}|${S.server.wh || ''}`;
    const PEN_MAX = 30000; // giới hạn an toàn số phiếu CSKH tải cho màn phạt
    /**
     * Tải RIÊNG phiếu CSKH (nhóm 3) cho màn Phiếu bị phạt: lấy CẢ phiếu đã đóng,
     * không phụ thuộc ô "Chỉ phiếu đang mở", loại phiếu, độ ưu tiên, ô tìm kiếm hay "Tối đa".
     * Chỉ giữ khoảng ngày + bưu cục của bộ lọc.
     */
    async function loadPenalty(force) {
      const key = penKey();
      if (S.pen.loading || (!force && S.pen.key === key && S.pen.rows)) return;
      S.pen.loading = true; S.pen.err = ''; S.pen.n = 0;
      if (S.view === 'penalty') render();
      try {
        await loadMeta();
        const f = { from: S.server.from, to: S.server.to, serverGroup: String(CSKH_GROUP), wh: S.server.wh || '', priority: '', openOnly: false, search: '' };
        const seen = new Map(); let page = 0; let done = false;
        while (!done && seen.size < PEN_MAX) {
          const batches = await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => api('ticket/search', { method: 'POST', body: searchBody(page + i, f) })));
          for (const b of batches) { const arr = b || []; arr.forEach((r) => seen.set(r.id, r)); if (arr.length < PER_PAGE) done = true; }
          page += CONCURRENCY; S.pen.n = seen.size;
          const el = $('ghnd-penload'); if (el) el.textContent = `Đang tải đủ phiếu CSKH (gồm đã đóng)… ${num(seen.size)}`;
        }
        // Chỉ giữ phiếu thuộc chính sách GLT cho nhẹ bộ nhớ
        S.pen.rows = [...seen.values()].filter((r) => penType(r)).map(enrich);
        S.pen.key = key; S.pen.at = new Date(); S.pen.capped = !done;
      } catch (e) { S.pen.err = e.message || String(e); }
      finally { S.pen.loading = false; if (S.view === 'penalty' || $('ghnd-side')) render(); }
    }
    /** Phiếu thuộc chính sách, sau lọc Bưu cục và ô lọc nhanh (bỏ qua lọc loại phiếu / trạng thái…) */
    function penaltyRows() {
      const q = S.q.trim().toLowerCase(); const wh = S.cross.wh; const now = Date.now();
      // Ưu tiên dữ liệu riêng (đủ phiếu đã đóng); chưa tải xong thì tạm dùng dữ liệu đang hiển thị
      const src = S.pen.rows && S.pen.key === penKey() ? S.pen.rows : S.rows;
      return src.map((r) => ({ r, p: penaltyOf(r, now) })).filter(({ r, p }) => p && (!wh.size || wh.has(String(r._wh)))
        && (!q || `${r.number} ${r.order_code} ${r._wh}`.toLowerCase().includes(q)));
    }

    // ------------------------------------------------------------------
    // B5. LỌC CHÉO
    // ------------------------------------------------------------------
    const CROSS_KEYS = { group: '_group', state: '_stateName', type: '_type', wh: '_wh', owner: '_owner', sla: '_sla' };
    // ---- Tên nhân viên theo mã (noibo employee/search-by-ids), đệm 7 ngày ----
    const EMP_KEY = 'ghnd.emp';
    const empCache = () => store.get(EMP_KEY, {}) || {};
    const empName = (id) => { const e = empCache()[String(id || '')]; return e ? e.n : ''; };
    const empLabel = (id) => { const n = empName(id); return n ? `${id} – ${n}` : String(id || ''); };
    /** Diễn giải cấu hình NV PTTT để anh kiểm tra trước khi lưu */
    function ptttInfo(txt) {
      const m = parsePttt(txt); const ks = Object.keys(m);
      if (!String(txt || '').trim()) return 'Chưa đặt – đơn không có log NV cũ sẽ chờ anh chọn chuyến';
      if (!ks.length) return '⚠️ Không đọc được – nhập mã NV hoặc mãBC:mãNV';
      return ks.map((k) => `${k === '*' ? 'Mọi BC' : 'BC ' + esc(k)} → NV ${esc(empLabel(m[k]))}`).join(' · ');
    }
    let empPending = null;
    /** Tra tên cho các mã chưa có trong bộ đệm; trả true nếu có tên mới */
    async function fetchEmpNames(ids) {
      const cache = empCache(); const now = Date.now();
      const need = [...new Set((ids || []).map((x) => String(x || '').trim()).filter((x) => /^\d{3,10}$/.test(x) && x !== '8888' && !(cache[x] && now - cache[x].t < 7 * 864e5)))];
      if (!need.length) return false;
      while (empPending) await empPending.catch(() => {});
      empPending = (async () => {
        const got = {};
        for (let i = 0; i < need.length; i += 50) {
          const d = await api('employee/search-by-ids', { method: 'POST', body: { ids: need.slice(i, i + 50).map(Number) } }).catch(() => []);
          (d || []).forEach((e) => { if (e && e.id) got[String(e.id)] = { n: e.full_name || e.name || '', t: now }; });
        }
        need.forEach((x) => { if (!got[x]) got[x] = { n: '', t: now }; }); // không tìm thấy -> khỏi tra lại
        const all = empCache(); Object.assign(all, got);
        const keys = Object.keys(all); if (keys.length > 3000) keys.sort((a, b) => all[a].t - all[b].t).slice(0, keys.length - 3000).forEach((k) => delete all[k]);
        store.set(EMP_KEY, all);
      })();
      try { await empPending; } finally { empPending = null; }
      return true;
    }
    /** Thay mã NV (6–8 số) trong 1 câu thông báo bằng "mã – tên" nếu đã có tên */
    const withNames = (text) => String(text || '').replace(/\b(\d{6,8})\b/g, (m) => (empName(m) ? `${m} (${empName(m)})` : m));
    const idsIn = (text) => (String(text || '').match(/\b\d{6,8}\b/g) || []);

    /** Danh sách đơn của phiếu: order_code (CSKH) + orders/list_orders (sự cố, phạt…) */
    function ticketOrders(r) {
      const list = [];
      if (r.order_code) list.push({ order_code: String(r.order_code).trim() });
      const extra = Array.isArray(r.list_orders) ? r.list_orders : (() => { try { const x = JSON.parse(r.orders || '[]'); return Array.isArray(x) ? x : []; } catch (_) { return []; } })();
      extra.forEach((o) => { const c = String((o && o.order_code) || '').trim(); if (c && !list.some((x) => x.order_code === c)) list.push({ order_code: c, damage_value: o.damage_value, is_arrears: o.is_arrears }); else if (c) Object.assign(list.find((x) => x.order_code === c), { damage_value: o.damage_value }); });
      return list;
    }
    const CROSS_LABEL = { group: 'Loại phiếu', state: 'Trạng thái', type: 'Loại YC', wh: 'BC', owner: 'Người xử lý', sla: 'SLA' };
    function filtered() {
      const q = S.q.trim().toLowerCase();
      return S.rows.filter((r) => {
        for (const [k, field] of Object.entries(CROSS_KEYS)) { const set = S.cross[k]; if (set.size && !set.has(String(r[field]))) return false; }
        if (q && !`${r.number} ${r.order_code} ${(r._orders || []).map((o) => o.order_code).join(' ')} ${r.title} ${r._reason} ${r.reason} ${r._owner}`.toLowerCase().includes(q)) return false;
        return true;
      });
    }
    function toggleCross(k, v) {
      const s = S.cross[k]; v = String(v); s.has(v) ? s.delete(v) : s.add(v); S.page = 0;
      if (k === 'group') { const sel = $('f-group'); if (sel) sel.value = s.size === 1 ? [...s][0] : ''; S.server.group = sel ? sel.value : ''; saveFilters(); }
      render();
    }

    // ------------------------------------------------------------------
    // B6. TIỆN ÍCH
    // ------------------------------------------------------------------
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const money = (n) => (n ? Number(n).toLocaleString('vi-VN') + ' đ' : '—');
    const fmtDT = (s) => (s ? new Date(s).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '—');
    const num = (n) => Number(n).toLocaleString('vi-VN');
    function countBy(arr, fn) { const m = new Map(); arr.forEach((r) => { const k = fn(r); m.set(k, (m.get(k) || 0) + 1); }); return m; }
    function remain(ts) {
      if (!isFinite(ts)) return '';
      const d = ts - Date.now(); const a = Math.abs(d); const h = Math.floor(a / 36e5); const m = Math.floor((a % 36e5) / 6e4);
      const t = h >= 24 ? `${Math.floor(h / 24)}n ${h % 24}g` : `${h}g ${m}p`;
      return d < 0 ? `trễ ${t}` : `còn ${t}`;
    }
    function sanitize(html) {
      const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
      doc.querySelectorAll('script,style,iframe,object,embed,link,meta,form').forEach((n) => n.remove());
      doc.querySelectorAll('*').forEach((el) => {
        [...el.attributes].forEach((a) => { if (/^on/i.test(a.name) || (/^(href|src)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name); });
        if (el.tagName === 'A') { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener'); }
      });
      return doc.body.innerHTML;
    }
    const textToHtml = (t) => '<p>' + esc(t).replace(/\r?\n/g, '<br>') + '</p>';

    // ------------------------------------------------------------------
    // B7. PHẢN HỒI PHIẾU (giống hệ thống gốc)
    // ------------------------------------------------------------------
    /** Tải tệp đính kèm theo luồng của web gốc -> trả token_session để gắn vào phản hồi */
    async function uploadFiles(files, onStep) {
      const s = await api('file/gen-token-upload');
      const tok = s && s.token_session; if (!tok) throw new Error('Không lấy được token upload');
      let i = 0;
      for (const f of files) {
        onStep && onStep(`Đang tải tệp ${++i}/${files.length}: ${f.name}`);
        const u = await api('file/gen-upload-url', { method: 'POST', body: { token_session: tok, file_name: f.name, content_type: f.type || 'application/octet-stream' } });
        const r = await fetch(u.upload_url, { method: 'PUT', body: f, headers: u.headers || {} });
        if (!r.ok) throw new Error(`Tải tệp ${f.name} thất bại (HTTP ${r.status})`);
        await api('file/register-file', { method: 'POST', body: { token_session: tok, file_id: u.file_id } });
      }
      return tok;
    }
    /** Gửi phản hồi lên 1 hoặc nhiều phiếu (phiếu sự cố cha -> gửi tới từng phiếu con BC đã chọn) */
    async function sendArticle({ ticketIds, html, internal, tokenAttachment, action }) {
      return Promise.all(ticketIds.map((id) => api('article/create', {
        method: 'POST', body: { ticket_id: id, body: html, internal: !!internal, token_attachment: tokenAttachment || undefined, action: action || '' },
      })));
    }

    // ------------------------------------------------------------------
    // B8. TỰ GÁN CHUYẾN: phát việc + tự phản hồi (chạy nền ở tab leader)
    // ------------------------------------------------------------------
    function enqueue(t, manual, pickTrip) {
      const jobs = store.get(K.JOBS, {});
      const id = String(t.id);
      if (jobs[id] && !manual) return false;
      jobs[id] = { ticketId: id, number: t.number, orderCode: String(t.order_code).toUpperCase().trim(), ticketWh: (t.warehouse_name && t.warehouse_name.value) || '',
        createdAt: t.created_at, enqueuedAt: Date.now(), manual: !!manual, token: Date.now() + Math.random(),
        // thông tin phiếu cho tin Gtalk
        title: t.title || '', groupId: t.group_id, whLabel: (t.warehouse_name && (t.warehouse_name.label || t.warehouse_name.value)) || '',
        pickTrip: pickTrip || undefined,
        reasonKey: REASON_FIELDS.map((k) => t[k]).find((v) => v && String(v).trim()) || '', reasonText: String(t.reason || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) };
      // Dọn việc cũ đã có kết quả cuối > 3 ngày
      const res = store.get(K.RESULTS, {});
      Object.values(jobs).forEach((j) => { const r = res[j.ticketId]; if (r && FINAL.includes(r.status) && Date.now() - j.enqueuedAt > 3 * 864e5) delete jobs[j.ticketId]; });
      store.set(K.JOBS, jobs);
      return true;
    }
    const validOrder = (c) => /^[A-Z0-9]{6,20}$/i.test(String(c || '').trim());

    /** Dò phiếu CSKH mới (tạo sau thời điểm bật) có mã đơn, thuộc các BC của tài khoản -> đưa vào hàng đợi */
    async function pollNewCskh() {
      const c = cfg(); if (!c.enabled || !isLeader(K.LEAD_NB)) return;
      await loadMeta();
      const from = new Date(Math.max(c.enabledAt, Date.now() - 864e5));
      const f = { from: ymd(from), to: ymd(new Date()), serverGroup: String(CSKH_GROUP), wh: '', priority: '', openOnly: true, search: '' };
      const jobs = store.get(K.JOBS, {}); let added = 0;
      for (let page = 0; page < 5; page++) {
        const arr = (await api('ticket/search', { method: 'POST', body: searchBody(page, f) })) || [];
        for (const t of arr) {
          if (jobs[t.id] || !validOrder(t.order_code)) continue;
          if (Date.parse(t.created_at) < c.enabledAt) continue;                      // chỉ phiếu "nổi" sau khi bật
          const wh = t.warehouse_name && t.warehouse_name.value;
          if (S.meta.warehouses.length && wh && !S.meta.warehouses.map(String).includes(String(wh))) continue; // ngoài phạm vi BC của tài khoản
          if (enqueue(t, false)) { added++; gtNotifyTicket(t).catch(() => {}); }
        }
        if (arr.length < PER_PAGE) break;
      }
      if (added) toast(`🤖 Phát hiện ${added} phiếu CSKH mới – đã đưa vào hàng đợi gán chuyến`);
    }

    /** Gửi phản hồi tự động cho phiếu vừa gán thành công (chỉ tab leader, khoá trước khi gửi để không gửi trùng) */
    let replying = false;
    async function autoReply() {
      const c = cfg(); if (!c.reply || replying || !isLeader(K.LEAD_NB)) return;
      replying = true;
      try {
        const res = store.get(K.RESULTS, {}); const jobs = store.get(K.JOBS, {});
        for (const [tid, r] of Object.entries(res)) {
          if (r.status !== 'assigned' || !jobs[tid] || jobs[tid].token !== r.token) continue;
          const reps = store.get(K.REPLIES, {});
          if (reps[tid] && reps[tid].token === r.token) continue;
          reps[tid] = { state: 'sending', at: Date.now(), token: r.token }; store.set(K.REPLIES, reps);
          const body = c.template.replace(/\{order\}/g, r.orderCode).replace(/\{trip\}/g, r.tripCode || '')
            .replace(/\{loai\}/g, TYPE_VI[r.type] || '').replace(/\{driver\}/g, `${r.driverName || ''} (${r.driverId || ''})`);
          let rec;
          try { await sendArticle({ ticketIds: [+tid], html: textToHtml(body), internal: false, action: '' }); rec = { state: 'sent', at: Date.now(), token: r.token }; }
          catch (e) { rec = { state: 'error', at: Date.now(), token: r.token, msg: e.message }; }
          const reps2 = store.get(K.REPLIES, {}); reps2[tid] = rec; store.set(K.REPLIES, reps2);
        }
      } finally { replying = false; }
    }

    // ------------------------------------------------------------------
    // B8b. THÔNG TIN ĐƠN (tracking-logs + receiver-info qua worker Lastmile)
    // ------------------------------------------------------------------
    /** Hỏi worker Lastmile tên/SĐT người nhận (receiver-info cần chữ ký X-Sig nên chỉ gọi được trên nhanh.ghn.vn) */
    function rpcReceiver(code, hubs) {
      return new Promise((resolve) => {
        const id = 'r' + Date.now() + Math.random().toString(36).slice(2, 6);
        const reqs = store.get(K.RPC, {});
        Object.keys(reqs).forEach((k) => { if (Date.now() - reqs[k].at > 300000) delete reqs[k]; });
        reqs[id] = { op: 'receiver', orderCode: code, hubs: hubs || [], at: Date.now(), ver: SCRIPT_VER };
        store.set(K.RPC, reqs);
        const t0 = Date.now();
        const iv = setInterval(() => {
          const r = store.get(K.RPCRES, {})[id];
          if (r) { clearInterval(iv); resolve(r); }
          // Tab nhanh đang gán đơn (busy) -> chờ tối đa 40s thay vì 15s
          else if (Date.now() - t0 > (((store.get(K.HB, {}) || {}).busy) ? 40000 : 15000)) {
            clearInterval(iv);
            const why = { ok: 'tab nhanh.ghn.vn không phản hồi (đang bận hoặc bị Chrome cho ngủ – mở tab đó lên)', expired: 'token/chữ ký Lastmile hết hạn – tải lại tab nhanh.ghn.vn', notab: 'chưa mở tab nhanh.ghn.vn', loading: 'tab nhanh.ghn.vn đang nạp chữ ký', old: 'tab nhanh.ghn.vn đang chạy bản script cũ – tải lại (F5) tab đó' }[lmState()];
            resolve({ ok: false, err: 'Không lấy được SĐT: ' + why });
          }
        }, 400);
      });
    }
    /** Gửi 1 yêu cầu tới tab nhanh và chờ kết quả (dùng cho POD) */
    function rpcCall(payload, timeoutMs) {
      return new Promise((resolve) => {
        const id = 'q' + Date.now() + Math.random().toString(36).slice(2, 6);
        const reqs = store.get(K.RPC, {}); reqs[id] = Object.assign({ at: Date.now(), ver: SCRIPT_VER }, payload); store.set(K.RPC, reqs);
        const t0 = Date.now();
        const iv = setInterval(() => {
          const r = store.get(K.RPCRES, {})[id];
          if (r) { clearInterval(iv); resolve(r); } else if (Date.now() - t0 > (timeoutMs || 30000)) { clearInterval(iv); resolve({ ok: false, err: 'tab nhanh.ghn.vn không phản hồi – mở / F5 tab đó' }); }
        }, 400);
      });
    }
    /** Hiện ảnh POD trong khung thông tin đơn */
    async function showPod(box, code) {
      let el = box.querySelector('.ghnd-pod'); if (!el) { el = document.createElement('div'); el.className = 'ghnd-pod'; box.appendChild(el); }
      el.innerHTML = '<div class="muted" style="margin-top:6px">⏳ Đang tải ảnh POD…</div>';
      const r = await rpcCall({ op: 'pod', orderCode: code }, 45000);
      if (!r.ok) { el.innerHTML = `<div class="sla-overdue" style="margin-top:6px">❌ POD: ${esc(r.err || '')}</div>`; return; }
      const pods = r.data.pods || [];
      if (!pods.length) { el.innerHTML = '<div class="muted" style="margin-top:6px">Đơn chưa có ảnh POD</div>'; return; }
      const TV = { DELIVER: 'Giao', PICK: 'Lấy', RETURN: 'Trả' };
      el.innerHTML = `<div style="margin-top:8px"><b>📷 POD (${pods.length})</b></div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px">` +
        pods.slice().reverse().map((p) => `<div style="width:150px;font-size:12px">
          ${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener"><img src="${esc(p.url)}" style="width:150px;height:200px;object-fit:cover;border-radius:6px;border:1px solid #ddd;background:#f5f5f5"></a>` : '<div class="muted">(không có ảnh)</div>'}
          <div><b>${esc(TV[p.type] || p.type)}</b> · ${p.ok ? '✅ thành công' : '❌ thất bại'}${p.fakeGps ? ' · <span class="sla-overdue">⚠️ GPS giả</span>' : ''}</div>
          ${p.note ? `<div>${esc(p.note)}</div>` : ''}<div class="muted">${fmtDT(p.at)}</div></div>`).join('') + '</div>';
    }
    /** Nhờ tab nhanh tạo link in, mở ở cửa sổ mới (mở cửa sổ trước để không bị chặn popup) */
    function printOrders(codes, size) {
      const win = window.open('', '_blank');
      if (win) win.document.write('<p style="font:14px system-ui;padding:20px">⏳ Đang tạo phiếu in ' + (size === '80' ? '80x80' : 'A5') + ' cho ' + codes.map(esc).join(', ') + '…</p>');
      const id = 'p' + Date.now() + Math.random().toString(36).slice(2, 6);
      const reqs = store.get(K.RPC, {}); reqs[id] = { op: 'print', codes, size, at: Date.now(), ver: SCRIPT_VER }; store.set(K.RPC, reqs);
      const t0 = Date.now();
      const iv = setInterval(() => {
        const r = store.get(K.RPCRES, {})[id];
        if (r || Date.now() - t0 > 30000) {
          clearInterval(iv);
          if (r && r.ok) { if (win) win.location.href = r.data.url; else window.open(r.data.url, '_blank'); toast('Đã mở phiếu in'); }
          else { if (win) win.close(); toast('❌ Không in được: ' + ((r && r.err) || 'tab nhanh.ghn.vn không phản hồi – mở tab đó lên')); }
        }
      }, 400);
    }
    /** Cache thông tin đơn 5 phút (mở lại phiếu không phải chờ) */
    const orderCache = new Map();
    /**
     * Tải thông tin đơn SONG SONG, vẽ lại từng phần ngay khi có:
     *  - tracking (địa chỉ, COD, lịch sử)  ~1 giây
     *  - người nhận (tên, SĐT) qua tab nhanh.ghn.vn
     */
    function showOrderInfo(box, code, hubHints, force) {
      const key = code; let st = orderCache.get(key);
      if (force || !st || Date.now() - st.at > 5 * 60e3 || (st.rc && !st.rc.ok) || (st.tr && st.tr.err)) {
        st = { at: Date.now(), t0: Date.now(), tr: null, rc: null, trMs: 0, rcMs: 0 };
        orderCache.set(key, st);
        fetchTracking(code).catch((e) => ({ err: e.message })).then((tr) => {
          st.tr = tr; st.trMs = Date.now() - st.t0; draw();
          const ids = (tr.logs || []).map((l) => parseJ(l.executor).employee_id);
          fetchEmpNames(ids).then((changed) => { if (changed) draw(); }).catch(() => {});
        });
        rpcReceiver(code, hubHints).then((rc) => { st.rc = rc; st.rcMs = Date.now() - st.t0; draw(); });
      }
      const draw = () => { if (!box.isConnected) return; const pe = box.querySelector('.ghnd-pod'); if (pe) st.podHtml = pe.innerHTML; renderOrderBox(box, code, st, hubHints); };
      draw();
      // đồng hồ đếm giây khi còn chờ
      const tick = setInterval(() => { if (!box.isConnected || (st.tr && st.rc)) return clearInterval(tick); draw(); }, 1000);
    }
    function renderOrderBox(box, code, st, hubHints) {
      const tr = st.tr || {}; const oi = tr.orderInfo || {}; const rc = st.rc;
      const sec = (ms) => (ms / 1000).toFixed(1) + 's';
      const wait = Math.round((Date.now() - st.t0) / 1000);
      const kv = (k, v) => (v || v === 0 ? `<div>${k}</div><div>${v}</div>` : '');
      // Chỉ hiện trạng thái khi đang tải hoặc lỗi; tải xong thì ẩn
      const notes = [];
      if (!st.tr || !rc) notes.push(`⏳ đang tải… ${wait}s`);
      if (st.tr && tr.err) notes.push(`❌ Lịch sử: ${esc(tr.err)}`);
      if (rc && !rc.ok) notes.push(`❌ ${esc(rc.err)}`);
      const tel = (p) => (p ? `<a href="tel:${esc(p)}">${esc(p)}</a> <button class="ghnd-cp" data-cp="${esc(p)}">📋</button>` : '');
      const rd = (rc && rc.ok && rc.data) || {};
      // Đơn đang ở luồng LẤY / TRẢ (hối lấy, hối trả) -> ưu tiên người gửi; người nhận chỉ để tham khảo
      const act = rd.action || '';
      const senderFirst = act === 'PICK' || act === 'RETURN' || (!rd.phone && rd.sender);
      const phone = !rc ? '<span class="muted">đang lấy…</span>'
        : rd.phone ? tel(rd.phone)
        : `<span class="muted">${rc.ok ? (rd.rcvErr ? 'không tra được (kho giao không thuộc BC)' : 'không có') : 'chưa lấy được'}</span>`;
      const sd = rd.sender; const rt = rd.ret;
      const sameRet = rt && sd && rt.name === sd.name && rt.phone === sd.phone;
      const senderRows = !rc ? kv('Người gửi', '<span class="muted">đang lấy…</span>')
        : sd ? kv('Người gửi', esc(sd.name || '—') + (sd.shop && sd.shop !== sd.name ? ` <span class="muted">· Shop ${esc(sd.shop)}</span>` : '')) + kv('SĐT người gửi', tel(sd.phone) || '—') + kv('Địa chỉ lấy', esc(sd.address || ''))
          + (act === 'RETURN' && rt && !sameRet ? kv('Trả cho', `${esc(rt.name || '—')} ${tel(rt.phone)}`) + kv('Địa chỉ trả', esc(rt.address || '')) : '')
        : '';
      const recvRows = kv('Người nhận', rc ? esc(rd.name || '—') : '<span class="muted">đang lấy…</span>') + kv('SĐT', phone);
      const actTag = act ? ` <span class="muted" style="font-size:12px">· luồng ${esc({ PICK: 'LẤY', DELIVER: 'GIAO', RETURN: 'TRẢ' }[act] || act)}</span>` : '';
      const drv = st.tr && !tr.err ? lastDriver(tr.logs || []) : null;
      const ftd = st.tr && !tr.err ? failToday(tr.logs || []) : null; // ⚠️ thất bại hôm nay
      const logs = (tr.logs || []).slice(-6).reverse().map((l) => {
        const e = parseJ(l.executor); const loc = parseJ(l.location);
        return `<tr><td>${fmtDT(l.action_at)}</td><td>${esc(l.status_name || l.status || '')}</td><td>${esc(l.action_code || '')}</td><td>${esc(empLabel(e.employee_id || ''))}</td><td>${esc(loc.warehouse_id || '')}</td></tr>`;
      }).join('');
      const failed = (st.tr && tr.err) || (rc && !rc.ok);
      box.innerHTML = `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>📦 Thông tin đơn ${esc(code)}</b>${actTag} <button class="ghnd-cp" data-cp="${esc(code)}">📋</button>
          <button class="ghnd-podbtn" title="Xem ảnh POD giao / lấy / trả">📷 POD</button><button class="ghnd-print" data-size="a5" title="In phiếu A5">🖨 In A5</button><button class="ghnd-print" data-size="80" title="In phiếu nhiệt 80x80">🖨 In 80x80</button>
          ${notes.length ? `<span class="muted" style="font-size:12px">${notes.join(' · ')}</span>` : ''}${failed ? '<button id="ghnd-oretry">↻ Thử lại</button>' : ''}</div>
        ${ftd ? `<div class="ghnd-warn" style="margin-top:6px;padding:6px 10px;border-radius:8px;background:rgba(220,38,38,.1);color:var(--red);font-weight:600">⚠️ ${esc(failTodayText(Object.assign({}, ftd, { empId: ftd.empId ? empLabel(ftd.empId) : '' })))}</div>` : ''}
        <div class="kv" style="margin-top:6px">${senderFirst ? senderRows + recvRows : recvRows + senderRows}
          ${st.tr ? kv('Địa chỉ', esc([oi.to_address, oi.to_area].filter(Boolean).join(' – ')) || '—') : kv('Địa chỉ', '<span class="muted">đang tải…</span>')}
          ${kv('Trạng thái đơn', esc([oi.status_name, oi.status_ops_name].filter(Boolean).join(' · ')))}
          ${kv('COD', oi.cod_amount ? money(oi.cod_amount) : '')}${(() => { // khối lượng tính = số lớn hơn giữa cân thực và quy đổi
            const wt = rd.weight;
            if (wt && wt.charge) return kv('Khối lượng', `<b>${num(wt.charge)} g</b> <span class="muted">(${wt.conv > wt.real ? 'theo quy đổi' : 'theo cân thực'} · thực ${num(wt.real)} g · quy đổi ${num(wt.conv)} g${wt.l ? ` · ${wt.l}×${wt.w}×${wt.h} cm` : ''})</span>`);
            return kv('Khối lượng', oi.weight ? `${num(oi.weight)} g${rc ? '' : ' <span class="muted">(đang lấy quy đổi…)</span>'}` : '');
          })()}
          ${kv('Nội dung', esc(oi.content))}${kv('Lưu ý giao', esc(oi.required_note))}${kv('Ghi chú', esc(oi.note))}
          ${kv('Leadtime', oi.leadtime ? fmtDT(oi.leadtime) : '')}${kv('Kho hiện tại', esc(oi.current_warehouse_id))}
          ${kv('NV giao/lấy gần nhất', drv ? `${esc(empLabel(drv.id))} · ${drv.reason ? `<b>${esc(drv.reason)}</b>${drv.statusName ? ` <span class="muted">(${esc(drv.statusName)})</span>` : ''}` : esc(drv.statusName || drv.action)} · ${fmtDT(drv.at)}` : '')}</div>` +
        (logs ? `<details><summary class="muted" style="cursor:pointer">Lịch sử gần nhất (6 dòng)</summary><table><thead><tr><th>Thời gian</th><th>Trạng thái</th><th>Hành động</th><th>Nhân viên</th><th>Kho</th></tr></thead><tbody>${logs}</tbody></table></details>` : '');
      box.querySelectorAll('.ghnd-cp').forEach((b) => (b.onclick = () => { navigator.clipboard && navigator.clipboard.writeText(b.dataset.cp); toast('Đã copy ' + b.dataset.cp); }));
      box.querySelectorAll('.ghnd-print').forEach((b) => (b.onclick = () => printOrders([code], b.dataset.size)));
      const pb = box.querySelector('.ghnd-podbtn'); if (pb) pb.onclick = () => showPod(box, code);
      if (st.podHtml) { const el = document.createElement('div'); el.className = 'ghnd-pod'; el.innerHTML = st.podHtml; box.appendChild(el); }
      const rtb = box.querySelector('#ghnd-oretry'); if (rtb) rtb.onclick = () => showOrderInfo(box, code, hubHints, true);
    }

    // ------------------------------------------------------------------
    // B8c. GTALK: nhận diện người đăng nhập + gửi thông báo (gán chuyến / phiếu mới)
    // ------------------------------------------------------------------
    // Web app Gtalk (2.12.1): script gắn Sheet "Dashboard Gtalk – GHN TNT" (tài khoản anhquan.94vp@gmail.com),
    // quyền "Bất kỳ ai" -> không cần mail GHN. Mỗi lệnh kèm Khoá API. OA ID/token chỉ ở Script Properties.
    const DEFAULT_WEBAPP = 'https://script.google.com/macros/s/AKfycbwvPrtsyG6PC495ZpNWYgPfZXww4v7jlCCk9CnyITr8Y9e4BOhm7l8qZVwDXUsNhwNl/exec';
    const OLD_WEBAPPS = ['https://script.google.com/a/macros/ghn.vn/s/AKfycbxmPy8wMYEORWMAa9TEsmv4nlYjV1hpol6yW6CfSlp9KhbFNb4IFTspqFWoS5jIE2UM/exec',
      'https://script.google.com/macros/s/AKfycbxxqYcn6KvK7IWWUJzMZimuW9RZHGN0mlPVGSiB2pvvDIzFu-_0WdUX0c3kNYwyQwmtqg/exec'];
    // Cấu hình chỉ gồm URL web app + mã NV nhận tin; KHÔNG lưu OA ID / OA token
    const gtCfg = () => {
      // onTicketAt: mốc bắt đầu báo phiếu mới; ticketGroups: loại phiếu cần báo ([] = mọi loại)
      const c = Object.assign({ webAppUrl: DEFAULT_WEBAPP, recipient: '', onAssign: false, onTicket: false, onTicketAt: 0, ticketGroups: [] }, store.get(K.GTC, {}));
      if (!c.webAppUrl || OLD_WEBAPPS.includes(c.webAppUrl)) { c.webAppUrl = DEFAULT_WEBAPP; store.set(K.GTC, c); } // chuyển sang web app mới
      if (c.oaToken || c.oaId || c.channelId) { delete c.oaToken; delete c.oaId; delete c.channelId; store.set(K.GTC, c); } // xoá cấu hình cũ (bản 2.3–2.5)
      if (!c.mig210) { c.onAssign = true; c.mig210 = true; store.set(K.GTC, c); } // 2.10: mặc định báo Gtalk khi gán thành công
      return c;
    };
    const gtReady = () => /^https:\/\/script\.google\.com\/(?:a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/.test(gtCfg().webAppUrl || '') && !!gtCfg().apiKey;
    /** Gọi web app Apps Script (POST JSON). Lỗi đăng nhập Google -> báo rõ */
    async function gtCall(action, payload) {
      const c = gtCfg();
      if (!c.apiKey) throw new Error('Chưa nhập Khoá API (Dashboard > Gtalk)');
      if (!gtReady()) throw new Error('Chưa nhập URL Web App (…/exec)');
      // Web app mới định tuyến lệnh "gt_*"; khoá API chặn người lạ có URL
      const r = await gmPost(c.webAppUrl, Object.assign({ action: 'gt_' + action, key: c.apiKey }, payload || {}), { 'Content-Type': 'text/plain;charset=utf-8' }, 30000);
      if (!r.body) {
        const t = String(r.text || '');
        if (/accounts\.google\.com|ServiceLogin|đăng nhập|Sign in/i.test(t)) throw new Error('Web app yêu cầu đăng nhập Google – mở script.google.com bằng đúng tài khoản sở hữu dự án');
        if (/không tìm thấy|not found|Lỗi|Error/i.test(t) || r.status >= 400) throw new Error(`Web app lỗi HTTP ${r.status} – kiểm tra URL / bản triển khai`);
        throw new Error(r.error || `Web app không trả JSON (HTTP ${r.status})`);
      }
      if (!r.body.ok) throw new Error(r.body.error || 'Web app báo lỗi');
      return r.body;
    }
    /** Tra mã NV -> {userId, displayName, chatId} (lưu Sheet phía Apps Script) */
    async function gtUser(empCode) {
      const code = String(empCode || '').trim(); if (!code) return null;
      const cached = store.get(K.GTU, {})[code];
      if (cached && cached.userId && cached.chatId && Date.now() - (cached.at || 0) < 864e5) return cached;
      const r = await gtCall('lookup', { empCode: code });
      const info = { userId: r.userId, displayName: r.displayName, chatId: r.chatId || '', sheetUrl: r.sheetUrl, at: Date.now() };
      const all = store.get(K.GTU, {}); all[code] = info; store.set(K.GTU, all);
      return info;
    }
    /** Gửi tin HTML về ID chat riêng của người nhận (mã NV cấu hình) */
    async function gtSend(html, empCode) {
      const to = String(empCode || gtCfg().recipient || '').trim();
      if (!to) throw new Error('Chưa có mã NV nhận tin');
      return gtCall('send', { empCode: to, html });
    }
    /** Khi đăng nhập noibo: mã NV nhận tin mặc định = mã NV người đăng nhập (user-info._id) */
    async function gtResolveMe() {
      if (!gtReady()) { // báo rõ thiếu gì thay vì "Không kết nối được"
        const c0 = gtCfg();
        const rec0 = { err: !c0.apiKey ? 'Chưa nhập Khoá API – dán DASHBOARD_API_KEY vào ô Khoá API rồi bấm Lưu' : 'URL Web App không đúng dạng https://script.google.com/macros/s/…/exec', at: Date.now() };
        store.set(K.GTME, rec0); updateGtChip(); return rec0;
      }
      const c = gtCfg(); let code = c.recipient;
      if (!code) { const u = await api('user-info'); code = String((u && u._id) || ''); store.set(K.GTC, Object.assign(c, { recipient: code })); }
      let rec;
      try { const info = await gtUser(code); rec = { empCode: code, userId: info.userId, displayName: info.displayName, chatId: info.chatId, sheetUrl: info.sheetUrl, at: Date.now() }; }
      catch (e) { rec = { empCode: code, err: e.message, at: Date.now() }; }
      store.set(K.GTME, rec); updateGtChip();
      return rec;
    }
    const mentionTag = (u, code) => (u ? `@${esc(u.displayName)}` : esc(code || ''));
    /** Link chi tiết phiếu trên noibo (theo id nội bộ, không phải số phiếu) */
    const ticketUrl = (id) => `https://noibo.ghn.vn/ghn-ticket/detail/${encodeURIComponent(String(id || ''))}`;
    /** Nội dung tin gán chuyến (HTML Gtalk) */
    function gtAssignMsg(job, r, drvUser) {
      const o = r.order || {};
      const when = new Date(r.assignedAt || r.at || Date.now()).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });
      const reasonTxt = String(job.reasonText || '');
      return [`🚚 <b>Đã gán chuyến ${esc(TYPE_VI[r.type] || '')}</b> · Phiếu ${esc(job.number)}${job.groupId && GROUP_META[job.groupId] ? ' (' + esc(GROUP_META[job.groupId].name) + ')' : ''}${job.manual ? ' · gán tay' : ' · tự động'}`,
        job.whLabel ? `🏤 BC: ${esc(job.whLabel)}` : '',
        job.reasonKey || job.title ? `📌 Lý do: ${esc([job.reasonKey, job.title].filter(Boolean).join(' – '))}` : '',
        reasonTxt ? `💬 ${esc(reasonTxt.slice(0, 220))}${reasonTxt.length > 220 ? '…' : ''}` : '',
        `📦 Đơn <b>${esc(r.orderCode)}</b> → chuyến <b>${esc(r.tripCode || '')}</b>`,
        o.weight && o.weight.charge ? `⚖️ KL tính: ${esc(num(o.weight.charge))} g (${o.weight.conv > o.weight.real ? 'quy đổi' : 'cân thực'})` : '',
        `🛵 Gán cho: <b>${esc(r.driverName || '')}</b> (${esc(r.driverId || '')})`,
        `⏰ Lúc: ${esc(when)}`,
        r.failToday ? `⚠️ <b>${esc(failTodayText(r.failToday))}</b>` : '',
        r.oldEmp ? `👷 ${esc(oldEmpText(r.oldEmp, r.type, empName(r.oldEmp.id)))}` : r.why ? `🧭 Căn cứ: ${esc(r.why)}` : '',
        r.oldEmp && r.why && /chuyến đầu tiên/.test(r.why) ? `🧭 Căn cứ: ${esc(r.why)}` : '',
        (r.type === 'PICK' || r.type === 'RETURN') && o.sender ? `📤 Người gửi: ${esc(o.sender.name)}${o.sender.phone ? ' · 📞 ' + esc(o.sender.phone) : ''}${o.sender.shop && o.sender.shop !== o.sender.name ? ' · Shop ' + esc(o.sender.shop) : ''}` : '',
        r.type === 'PICK' && o.sender && o.sender.address ? `📍 Lấy tại: ${esc(o.sender.address)}` : '',
        r.type === 'RETURN' && o.ret && (o.ret.name !== (o.sender || {}).name || o.ret.phone !== (o.sender || {}).phone) ? `↩️ Trả cho: ${esc(o.ret.name)}${o.ret.phone ? ' · 📞 ' + esc(o.ret.phone) : ''}` : '',
        r.type === 'PICK' && !o.sender ? '📤 Người gửi: (chưa lấy được thông tin – mở phiếu để xem)' : '',
        r.type !== 'PICK' && (o.name || o.phone) ? `👤 Người nhận: ${esc(o.name || '')}${o.phone ? ' · 📞 ' + esc(o.phone) : ''}` : '', // đơn LẤY: không gửi người nhận
        r.type !== 'PICK' && (o.address || o.area) ? `📍 Giao tới: ${esc([o.address, o.area].filter(Boolean).join(' – '))}` : '',
        o.cod ? `💰 COD ${esc(money(o.cod))}` : '', o.note ? `📝 ${esc(o.note)}` : '',
        `🔗 <a href="${ticketUrl(job.ticketId)}">Link phiếu</a>`].filter(Boolean).join('\n');
    }
    /** Phiếu Hối lấy (theo lý do phiếu) */
    const isPickTicket = (t) => /Hối\s*lấy/i.test(String(t.ly_do_hoi_giao_lay_tra || ''));
    /** Nội dung tin phiếu mới */
    function gtTicketMsg(t, oi, sender) {
      const reason = REASON_FIELDS.map((k) => t[k]).find((v) => v && String(v).trim()) || '';
      const codes = ticketOrders(t).map((o) => o.order_code);
      const orderTxt = codes.length ? ` · Đơn <b>${esc(codes[0])}</b>${codes.length > 1 ? ` +${codes.length - 1}` : ''}` : '';
      const txt = String(t.reason || '').replace(/\s+/g, ' ').slice(0, 220);
      return [`🆕 <b>Phiếu ${esc((GROUP_META[t.group_id] || {}).name || '')} mới</b> · ${esc(t.number)}`,
        `BC: ${esc((t.warehouse_name && (t.warehouse_name.label || t.warehouse_name.value)) || '')}${orderTxt}${reason ? ' · ' + esc(reason) : ''}`,
        sender ? `📤 Người gửi: ${esc(sender.name || '')}${sender.phone ? ' · 📞 ' + esc(sender.phone) : ''}${sender.shop && sender.shop !== sender.name ? ' · Shop ' + esc(sender.shop) : ''}` : '',
        sender && sender.address ? `📍 Lấy tại: ${esc(sender.address)}` : '',
        !sender && isPickTicket(t) ? '📤 Người gửi: (chưa lấy được thông tin – mở phiếu để xem)' : '',
        !isPickTicket(t) && oi && (oi.to_address || oi.to_area) ? `📍 ${esc([oi.to_address, oi.to_area].filter(Boolean).join(' – '))}` : '', // phiếu Hối lấy: không gửi địa chỉ người nhận
        txt ? `💬 ${esc(txt)}${String(t.reason || '').length > 220 ? '…' : ''}` : '',
        `🔗 <a href="${ticketUrl(t.id)}">Link phiếu</a>`].filter(Boolean).join('\n');
    }
    /** Đánh dấu đã gửi (khoá trước khi gửi để nhiều tab không gửi trùng) */
    const GT_MAX_TRY = 3, GT_RETRY_MS = 2 * 60e3;
    /** Khoá trước khi gửi. Tin lỗi được thử lại tối đa 3 lần, cách nhau ≥ 2 phút; khoá 'sending' treo > 10 phút được mở lại */
    function gtLock(key, extra) {
      const all = store.get(K.GTS, {}); const old = all[key];
      if (old) {
        const age = Date.now() - (old.at || 0);
        const retry = (old.state === 'error' && (old.tries || 1) < GT_MAX_TRY && age >= GT_RETRY_MS) || (old.state === 'sending' && age > 10 * 60e3);
        if (!retry) return false;
      }
      all[key] = Object.assign({}, old || {}, extra || {}, { state: 'sending', at: Date.now(), tries: ((old && old.tries) || 0) + 1 });
      Object.keys(all).forEach((k) => { if (Date.now() - all[k].at > 7 * 864e5) delete all[k]; }); store.set(K.GTS, all); return true; }
    function gtMark(key, rec) {
      const all = store.get(K.GTS, {}); all[key] = Object.assign({}, all[key] || {}, { at: Date.now() }, rec); store.set(K.GTS, all);
      if (rec.state === 'error') store.set(K.GTME, Object.assign(store.get(K.GTME, {}) || {}, { lastErr: rec.msg, lastErrAt: Date.now() }));
      if (rec.state === 'sent') { const me = store.get(K.GTME, null); if (me && me.lastErr) { delete me.lastErr; delete me.lastErrAt; store.set(K.GTME, me); } }
      updateGtChip();
    }
    let gtBusy = false;
    async function gtNotifyAssigned() {
      const c = gtCfg(); if (!c.onAssign || !gtReady() || gtBusy || !isLeader(K.LEAD_NB)) return;
      gtBusy = true;
      try {
        const res = store.get(K.RESULTS, {}); const jobs = store.get(K.JOBS, {});
        for (const [tid, r] of Object.entries(res)) {
          const job = jobs[tid];
          if (r.status !== 'assigned' || !job || job.token !== r.token) continue;
          const key = `a:${tid}:${r.token}`; if (!gtLock(key)) continue;
          try {
            if (r.oldEmp && !empName(r.oldEmp.id)) await fetchEmpNames([r.oldEmp.id]).catch(() => {}); // tên NV cũ cho tin
            await gtSend(gtAssignMsg(job, r));
            gtMark(key, { state: 'sent' });
          } catch (e) { gtMark(key, { state: 'error', msg: e.message }); }
        }
      } finally { gtBusy = false; }
    }
    async function gtNotifyTicket(t) {
      const c = gtCfg(); if (!c.onTicket || !gtReady()) return;
      if ((c.ticketGroups || []).length && !c.ticketGroups.map(Number).includes(Number(t.group_id))) return; // loại phiếu không được chọn
      const key = `t:${t.id}`;
      // lưu bản rút gọn của phiếu để vòng sau thử gửi lại khi lỗi
      const snap = { id: t.id, number: t.number, group_id: t.group_id, order_code: t.order_code, orders: t.orders, list_orders: t.list_orders, warehouse_name: t.warehouse_name, reason: String(t.reason || '').slice(0, 400) };
      REASON_FIELDS.forEach((k) => { if (t[k]) snap[k] = t[k]; });
      if (!gtLock(key, { t: snap })) return;
      try {
        // Địa chỉ đơn lấy từ tracking nếu được; lỗi tracking KHÔNG chặn việc gửi tin
        const code = (ticketOrders(t)[0] || {}).order_code; let oi = null;
        if (code) { try { const tr = await fetchTracking(code); oi = tr && tr.orderInfo; } catch (_) { /* bỏ qua */ } }
        // Hối lấy: lấy tên / SĐT / địa chỉ NGƯỜI GỬI qua tab Lastmile (không có thì vẫn gửi tin)
        let sender = null;
        if (code && isPickTicket(t)) {
          try { const hub = hubOfTicket(t); const r = await rpcReceiver(code, hub ? [hub] : []); sender = r && r.ok && r.data ? r.data.sender : null; } catch (_) { /* bỏ qua */ }
        }
        await gtSend(gtTicketMsg(t, oi, sender)); gtMark(key, { state: 'sent' });
      }
      catch (e) { gtMark(key, { state: 'error', msg: e.message }); }
    }
    /**
     * Dò phiếu MỚI để báo Gtalk – chạy độc lập với "Tự gán" (tự gán tắt vẫn báo).
     * Chỉ phiếu đang mở, tạo sau mốc bật báo tin, thuộc BC của tài khoản, đúng loại phiếu đã chọn. Tối đa 20 tin/vòng.
     */
    async function gtPollTickets() {
      const c = gtCfg(); if (!c.onTicket || !gtReady() || !isLeader(K.LEAD_NB)) return;
      const me = store.get(K.GTME, null); if (!(me && me.chatId)) return; // chưa có chat riêng -> không dò
      let since = Number(c.onTicketAt) || 0;
      if (!since) { since = Date.now() - 60 * 60e3; store.set(K.GTC, Object.assign(c, { onTicketAt: since })); } // lần đầu: lùi 60 phút
      await loadMeta();
      const groups = (c.ticketGroups || []).map(Number);
      const f = { from: ymd(new Date(Math.max(since, Date.now() - 3 * 864e5))), to: ymd(new Date()), serverGroup: '', wh: '', priority: '', openOnly: true, search: '' };
      const sent = store.get(K.GTS, {}); const fresh = [];
      for (let page = 0; page < 5; page++) {
        const arr = (await api('ticket/search', { method: 'POST', body: searchBody(page, f) })) || [];
        for (const t of arr) {
          if (sent[`t:${t.id}`] || Date.parse(t.created_at) < since) continue;
          if (groups.length && !groups.includes(Number(t.group_id))) continue;
          const wh = t.warehouse_name && t.warehouse_name.value;
          if (S.meta.warehouses.length && wh && !S.meta.warehouses.map(String).includes(String(wh))) continue; // ngoài BC của tài khoản
          fresh.push(t);
        }
        if (arr.length < PER_PAGE) break;
      }
      fresh.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)); // cũ trước -> tin đến đúng thứ tự
      for (const t of fresh.slice(0, 20)) await gtNotifyTicket(t).catch(() => {});
      store.set(K.GTME, Object.assign(store.get(K.GTME, {}) || {}, { lastPoll: Date.now(), lastPollNew: fresh.length }));
    }
    /** Thử gửi lại các tin phiếu mới bị lỗi (mỗi vòng 5 phút) */
    async function gtRetryFailed() {
      const c = gtCfg(); if (!c.onTicket || !gtReady() || !isLeader(K.LEAD_NB)) return;
      const all = store.get(K.GTS, {});
      for (const [k, v] of Object.entries(all)) {
        if (k.startsWith('t:') && v.state === 'error' && v.t && (v.tries || 1) < GT_MAX_TRY) await gtNotifyTicket(v.t).catch(() => {});
      }
    }
    /** Nút trạng thái gọn: còn hạn -> xanh, chỉ ghi tên; không -> đỏ "Cấp quyền <tên>" (chi tiết ở tooltip) */
    function setChip(el, ok, name, tip) {
      if (!el) return;
      el.className = 'lm ' + (ok ? 'on' : 'off');
      el.textContent = ok ? name : `Cấp quyền ${name}`;
      el.title = tip || '';
    }
    function updateGtChip() {
      const me = store.get(K.GTME, null);
      const c = gtCfg();
      // Xanh chỉ khi đã có ID chat riêng thật (kênh 1-1 với OA, khác userId) và bật ít nhất 1 loại thông báo
      const ok = gtReady() && !!(me && me.chatId && me.chatId !== me.userId) && (c.onTicket || c.onAssign); // userId không bắt buộc
      const tip = !gtCfg().apiKey ? 'Chưa nhập Khoá API – bấm để cấu hình (Dashboard > Gtalk)' : !gtReady() ? 'Chưa có URL Web App – bấm để cấu hình'
        : !(me && (me.userId || me.chatId)) ? ((me && me.err) || 'Bấm 🔎 Lấy ID chat')
        : !(me.chatId && me.chatId !== me.userId) ? 'Chưa có ID chat riêng – bấm 🔎 Lấy ID chat để mở kênh 1-1'
        : !(c.onTicket || c.onAssign) ? 'Chưa bật thông báo – tích "Gửi tin khi…" trong mục Gtalk'
        : `${me.displayName} (mã NV ${me.empCode}) · chat riêng ${me.chatId}`;
      setChip($('ghnd-gt'), ok, 'Gtalk', tip + (me && me.lastErr ? `\n⚠️ Lỗi gửi gần nhất: ${me.lastErr}` : ''));
    }

    /** Anh chọn chuyến -> worker gán vào đúng chuyến đó */
    function chooseTrip(ticketId, tripCode, label) {
      if (!confirm(`Gán đơn của phiếu vào chuyến ${tripCode}${label ? ' – ' + label : ''}?\nThao tác ghi thật lên hệ thống.`)) return;
      const jobs = store.get(K.JOBS, {}); const j = jobs[String(ticketId)];
      if (!j) { // phiếu chưa vào hàng đợi -> tạo việc kèm chuyến đã chọn
        if (currentTicket && String(currentTicket.id) === String(ticketId)) { enqueue(currentTicket, true, tripCode); toast(`Đã chọn chuyến ${tripCode} – worker Lastmile đang gán…`); refreshDrawerAa(); }
        return;
      }
      j.pickTrip = tripCode; j.token = Date.now() + Math.random(); store.set(K.JOBS, jobs);
      toast(`Đã chọn chuyến ${tripCode} – worker Lastmile đang gán…`);
    }
    /** Bảng chuyến của bưu cục để chọn (NV từng xử lý đơn được tô xanh) */
    function tripPicker(ticketId, res) {
      const trips = res.trips || []; if (!trips.length) return res.emptyText || '';
      const histIds = new Set((res.hist || []).map((h) => h.id));
      const histTxt = (res.hist || []).length ? `<div class="muted" style="margin-top:4px">NV từng xử lý đơn tại kho (mới → cũ): ${(res.hist || []).slice(0, 6).map((h) => esc(empLabel(h.id))).join(', ')}</div>` : '';
      const hm = (x) => (x ? new Date(x).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '');
      return histTxt + `<table class="ghnd-pick"><thead><tr><th>Chuyến</th><th>Tài xế</th><th>Trạng thái</th><th>Giao/Lấy/Trả</th><th>Bắt đầu</th><th></th></tr></thead><tbody>` +
        trips.map((t) => `<tr class="${histIds.has(t.driverId) ? 'old' : ''}"><td>${esc(t.tripCode)}${res.newCodes && res.newCodes.includes(t.tripCode) ? ' <b style="color:#0a7">🆕 mới</b>' : ''}</td><td>${esc(t.driverName)} (${esc(t.driverId)})${histIds.has(t.driverId) ? ' · <b>từng xử lý đơn</b>' : ''}${res.pttt && String(t.driverId) === String(res.pttt) ? ' · <b>NV PTTT</b>' : ''}</td>
          <td>${t.status === 'ON_TRIP' ? '🚚 Đang chạy' : '📦 Chờ xuất kho'}</td><td>${t.deliverCount ?? '-'}/${t.pickCount ?? '-'}/${t.returnCount ?? '-'}</td><td>${hm(t.startTime)}</td>
          <td><button data-pick="${esc(t.tripCode)}" data-tid="${esc(ticketId)}" data-lb="${esc(t.driverName)} (${esc(t.driverId)})">Gán vào chuyến này</button></td></tr>`).join('') + `</tbody></table>`;
    }
    function bindPickers(root) { root.querySelectorAll('[data-pick]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); chooseTrip(b.dataset.tid, b.dataset.pick, b.dataset.lb); })); }
    const chooseCount = () => { const jobs = store.get(K.JOBS, {}); return Object.keys(jobs).filter((id) => { const s = aaStatus(id); return s && s.res.status === 'choose'; }).length; };
    let lastChoose = 0;
    function updateChooseChip() {
      const n = chooseCount(); const b = $('ghnd-choose'); if (b) { b.style.display = n ? '' : 'none'; b.textContent = `🟠 ${n} phiếu cần chọn chuyến`; }
      if (n > lastChoose) toast(`🟠 Có ${n} phiếu cần chọn chuyến – không NV cũ nào của kho đang chạy chuyến`);
      lastChoose = n;
    }

    let namePrefetch = 0;
    /** Tra tên các mã NV xuất hiện trong kết quả gán (1 lần / 30s) rồi vẽ lại */
    function prefetchResultNames() {
      if (Date.now() - namePrefetch < 30000) return; namePrefetch = Date.now();
      const res = store.get(K.RESULTS, {}); const ids = [];
      Object.values(res).forEach((r) => { ids.push(...idsIn(r.msg)); (r.hist || []).forEach((h) => ids.push(h.id)); (r.trips || []).forEach((t) => ids.push(t.driverId)); });
      fetchEmpNames(ids).then((ch) => { if (ch) { refreshAaCells(); refreshDrawerAa(); const dr = $('ghnd-drawer'); if (dr && dr.__aalog && dr.style.display === 'flex') dr.__aalog(); } }).catch(() => {});
    }
    function aaStatus(ticketId) {
      const job = store.get(K.JOBS, {})[ticketId]; if (!job) return null;
      const r = store.get(K.RESULTS, {})[ticketId];
      const rp = store.get(K.REPLIES, {})[ticketId];
      const base = r && r.token === job.token ? r : { status: 'queued', msg: 'Chờ worker Lastmile xử lý', at: job.enqueuedAt };
      const res = Object.assign({}, base, { msg: withNames(base.msg) }); // mã NV -> mã (Tên)
      return { job, res, reply: rp && rp.token === job.token ? rp : null };
    }
    /** Trạng thái Lastmile: 'ok' (xanh) | 'expired' (đỏ – token/chữ ký hết hạn) | 'notab' (vàng – chưa có tab nhanh mở) | 'loading' */
    function lmState() {
      const h = store.get(K.HB, null);
      if (!h) return 'notab';
      if (h.auth === 'expired') return 'expired';            // chỉ đỏ khi thật sự hết hạn
      if (Date.now() - h.ts > ALIVE_MS) return 'notab';
      if (SCRIPT_VER && h.ver !== SCRIPT_VER) return 'old';   // tab nhanh chưa tải lại sau khi cập nhật script
      return h.ready ? 'ok' : 'loading';
    }
    function lmConnected() { return lmState() === 'ok'; }
    /** Token tra cứu: 'ok' | 'expired' | 'saved' (đã lưu, chưa dùng) | 'none' */
    function tlState() {
      const t = store.get(K.TL, null); if (!t || !t.token) return 'none';
      const st = store.get(K.TLS, null);
      if (st && st.tk === t.token.slice(-6)) return st.state === 'expired' ? 'expired' : 'ok';
      return 'saved';
    }
    function updateTlChip() {
      const t = store.get(K.TL, {}) || {}; const st = store.get(K.TLS, {}) || {}; const state = tlState();
      const hm = (x) => (x ? new Date(x).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '');
      const ok = state === 'ok' || state === 'saved';
      setChip($('ghnd-tl'), ok, 'Tracuu', ok ? `Token tra cứu lưu lúc ${hm(t.savedAt)}${st.at ? ' · dùng thành công ' + hm(st.at) : ''}`
        : state === 'expired' ? `${st.msg || 'Token hết hạn'} – bấm để mở tracuunoibo.ghn.vn (đăng nhập lại)` : 'Chưa có token – bấm để mở tracuunoibo.ghn.vn 1 lần');
    }

    // ------------------------------------------------------------------
    // B9. GIAO DIỆN
    // ------------------------------------------------------------------
    // Giao diện theo mẫu "Dashboard CS": nền xám nhạt, thẻ trắng, cam GHN; sáng/tối tự đổi theo giờ (18:00–06:00 tối)
    const CSS = `
    #ghnd-fab{position:fixed;right:20px;bottom:150px;z-index:2147483000;background:#f26522;color:#fff;border:0;border-radius:24px;padding:10px 16px;font:600 13px system-ui;box-shadow:0 4px 14px rgba(0,0,0,.2);cursor:pointer}
    #ghnd-fab .lmdot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-left:6px;background:#c2c2c2;box-shadow:0 0 0 2px #fff}
    #ghnd-fab .lmdot.on{background:#0aac23}#ghnd-fab .lmdot.off{background:#dc3c3d}#ghnd-fab .lmdot.wait{background:#fbb315}
    /* ---- Biến màu: sáng / tối ---- */
    #ghnd,#ghnd-drawer,#ghnd-pop{--bg:#f3f4f6;--card:#fff;--ink:#111827;--mute:#6b7280;--line:#e8eaee;--soft:#f6f7f9;--acc:#f26522;--accs:#fff1e9;--red:#dc2626;--amb:#b45309;--grn:#15803d;--hov:#fff8f3;--th:#f6f7f9;color-scheme:light}
    #ghnd[data-theme=dark],#ghnd-drawer[data-theme=dark]{--bg:#0f1115;--card:#181b21;--ink:#eef0f3;--mute:#9aa1ad;--line:#2a2e37;--soft:#20242c;--accs:#3a2316;--red:#f87171;--amb:#fbbf24;--grn:#4ade80;--hov:#26211d;--th:#1d2027;color-scheme:dark}
    #ghnd{position:fixed;inset:0;z-index:2147483001;background:var(--bg);color:var(--ink);font:13px/1.5 "Be Vietnam Pro",system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:none;overflow:auto}
    #ghnd *,#ghnd-drawer *{box-sizing:border-box;min-width:0}
    #ghnd .muted,#ghnd-drawer .muted{color:var(--mute)}
    #ghnd input,#ghnd select,#ghnd textarea,#ghnd-drawer input,#ghnd-drawer select,#ghnd-drawer textarea{border:1px solid var(--line);border-radius:8px;padding:6px 10px;font:inherit;background:var(--card);color:var(--ink)}
    #ghnd button,#ghnd-drawer button{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:8px;padding:6px 12px;font:inherit;cursor:pointer;min-height:34px}
    #ghnd button:hover,#ghnd-drawer button:hover{border-color:var(--acc)}
    #ghnd button.pri,#ghnd-drawer button.pri{background:var(--acc);border-color:var(--acc);color:#fff;font-weight:600}
    #ghnd button.ghost{background:var(--soft);border-color:transparent}
    /* ---- 1. Thanh tiêu đề ---- */
    #ghnd .hd{position:sticky;top:0;z-index:6;background:var(--card);border-bottom:1px solid var(--line);padding:10px max(1.5vw,14px);display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center}
    #ghnd h1{font-size:18px;margin:0;font-weight:700;white-space:nowrap}
    #ghnd .who{display:flex;align-items:center;gap:8px}#ghnd .av{width:32px;height:32px;border-radius:50%;background:var(--acc);color:#fff;display:grid;place-items:center;font-weight:700;font-size:12px}
    #ghnd .grp{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:3px;border-radius:10px;background:var(--soft)}
    #ghnd .grp button{min-height:30px;padding:4px 10px}
    #ghnd .sp{flex:1}
    #ghnd .lm{font-weight:600;border-radius:16px!important}
    #ghnd .lm.on{background:#0aac23!important;border-color:#0aac23!important;color:#fff}
    #ghnd .lm.off{background:var(--card);border-color:#dc3c3d!important;color:var(--red)}
    #ghnd .lm.wait{background:var(--card);border-color:#fbb315!important;color:var(--amb)}
    #ghnd .aa.on{background:#e8f8ec;border-color:#0aac23!important;color:#006c10;font-weight:600}
    /* ---- 2. Bộ lọc ---- */
    #ghnd .filters{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:flex-end;padding:12px max(1.5vw,14px);background:var(--card);border-bottom:1px solid var(--line)}
    #ghnd .f label.t,#ghnd .f>.t{display:block;font-size:11.5px;color:var(--mute);margin-bottom:4px}
    #ghnd .f select,#ghnd .f input[type=date],#ghnd .f input[type=number],#ghnd .f input.txt{height:36px}
    #ghnd .seg{display:inline-flex;background:var(--soft);border-radius:10px;padding:3px;gap:2px}
    #ghnd .seg button{border:0;background:none;min-height:30px;padding:4px 12px;border-radius:8px;color:var(--mute);font-weight:500}
    #ghnd .seg button:hover{color:var(--ink)}
    #ghnd .chk{display:flex;align-items:center;gap:6px;height:36px}
    /* ---- 3. Thanh "Đang lọc" ---- */
    #ghnd .chips{position:sticky;top:57px;z-index:5;display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:6px max(1.5vw,14px);background:var(--card);border-bottom:1px solid var(--line)}
    #ghnd .chips:empty{display:none}
    #ghnd .chip{display:inline-flex;gap:6px;align-items:center;background:var(--accs);border:1px solid var(--acc);color:var(--acc);border-radius:999px;padding:3px 10px;cursor:pointer;font-size:12px;font-weight:600}
    /* ---- 4. Khung chính: thanh loại phiếu (trái) + nội dung ---- */
    #ghnd .layout{display:grid;grid-template-columns:230px minmax(0,1fr);gap:12px;padding:12px max(1vw,10px) 40px;align-items:start}
    #ghnd .layout.collapsed{grid-template-columns:64px minmax(0,1fr)}
    #ghnd .side{position:sticky;top:110px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:8px;display:flex;flex-direction:column;gap:4px;max-height:calc(100vh - 130px);overflow:auto}
    #ghnd .side .sh{display:flex;align-items:center;gap:6px;padding:4px 6px 8px;border-bottom:1px solid var(--line);margin-bottom:4px}
    #ghnd .side .sh b{flex:1;font-size:13px}
    #ghnd .side .sh button{min-height:28px;padding:2px 8px}
    #ghnd .tab{display:flex;align-items:center;gap:8px;border:1px solid transparent;border-radius:10px;padding:8px;cursor:pointer}
    #ghnd .tab:hover{background:var(--soft)}
    #ghnd .tab.on{border-color:var(--acc);background:var(--accs)}
    #ghnd .tab.dim{opacity:.5}
    #ghnd .tab .nm{flex:1;line-height:1.25}
    #ghnd .tab b{font-size:16px;font-variant-numeric:tabular-nums}
    #ghnd .tab .tick{font-size:15px;color:var(--acc);line-height:1}
    #ghnd .gic{width:32px;height:32px;flex:none;border-radius:9px;display:grid;place-items:center;font-size:16px;line-height:1;
      background:color-mix(in srgb,var(--gc) 16%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--gc) 35%,transparent)}
    #ghnd .tab.on .gic{background:var(--gc);box-shadow:none}
    #ghnd .tab .ov{display:block;font-size:11.5px}
    #ghnd .layout.collapsed .side .sh b,#ghnd .layout.collapsed .tab .nm .lbl,#ghnd .layout.collapsed .tab .ov,#ghnd .layout.collapsed .tab .tick{display:none}
    #ghnd .layout.collapsed .tab{flex-direction:column;gap:2px;padding:8px 2px;text-align:center}
    #ghnd .layout.collapsed .tab b{font-size:13px}
    #ghnd .body{display:grid;gap:12px;min-width:0}
    #ghnd .sec{background:var(--card);border:1px solid var(--line);border-radius:12px;min-width:0}
    #ghnd .sec>.sh{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;border-bottom:1px solid var(--line);flex-wrap:wrap}
    #ghnd .sec>.sh h2{margin:0;font-size:14px;font-weight:700}
    #ghnd .sec>.sb{padding:12px 14px}
    #ghnd .dot,#ghnd-drawer .dot{width:10px;height:10px;border-radius:50%;flex:none;display:inline-block}
    #ghnd .kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px}
    #ghnd .kpi{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px}
    #ghnd .kpi.click{cursor:pointer}#ghnd .kpi.click:hover{border-color:var(--acc)}
    #ghnd .kpi .v{font-size:clamp(22px,2.4vw,28px);font-weight:700;line-height:1.15;margin:4px 0}
    #ghnd .kpi .s{font-size:12px;color:var(--mute)}
    #ghnd .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:12px}
    /* Phân tích: 4 khối cùng 1 hàng, thanh gọn */
    #ghnd .grid4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
    #ghnd .grid4 .card{padding:10px 12px}
    #ghnd .grid4 .card h3{font-size:12.5px;margin-bottom:6px}
    #ghnd .grid4 .bars{max-height:210px;gap:1px}
    #ghnd .grid4 .bar{grid-template-columns:minmax(0,1fr) 34% 44px;gap:6px;padding:3px 4px;font-size:12px}
    #ghnd .grid4 .bar .tr{height:7px}
    @media(max-width:1300px){#ghnd .grid4{grid-template-columns:repeat(2,minmax(0,1fr))}}
    #ghnd .card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;min-width:0}
    #ghnd .card h3{font-size:13.5px;margin:0 0 10px;display:flex;justify-content:space-between;gap:8px;font-weight:700}
    #ghnd .bars{display:flex;flex-direction:column;gap:3px;max-height:320px;overflow:auto}
    #ghnd .bar{display:grid;grid-template-columns:minmax(120px,40%) 1fr 56px;gap:8px;align-items:center;padding:4px 6px;border-radius:6px;cursor:pointer}
    #ghnd .bar:hover,#ghnd .bar.on{background:var(--accs)}
    #ghnd .bar .lb{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #ghnd .bar .tr{height:10px;display:flex;gap:2px;background:var(--soft);border-radius:6px;overflow:hidden}
    #ghnd .bar .tr i{display:block;height:100%}
    #ghnd .bar .n{text-align:right;font-variant-numeric:tabular-nums}
    #ghnd .legend{display:flex;flex-wrap:wrap;gap:10px;font-size:12px;color:var(--mute);margin:4px 0 6px}
    #ghnd .legend span{display:inline-flex;align-items:center;gap:5px}
    #ghnd table,#ghnd-drawer table{width:100%;border-collapse:collapse}
    #ghnd th,#ghnd td,#ghnd-drawer th,#ghnd-drawer td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
    #ghnd th{position:sticky;top:0;background:var(--th);color:var(--mute);font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;z-index:1}
    #ghnd-drawer th{background:var(--th);color:var(--mute);font-size:12px}
    #ghnd tbody tr{cursor:pointer}
    #ghnd tbody tr:hover{background:var(--hov)}
    #ghnd .mx td,#ghnd .mx th{text-align:right;cursor:pointer}
    #ghnd .mx td:first-child,#ghnd .mx th:first-child{text-align:left}
    .ghnd-badge{display:inline-block;border-radius:10px;padding:1px 8px;font-size:12px;white-space:nowrap}
    .aa-c{background:#fff1e6;color:#b4500f;font-weight:600}.aa-ok{background:#e8f8ec;color:#006c10}
    .ghnd-pick{width:100%;border-collapse:collapse;margin-top:6px;font-size:12.5px}.ghnd-pick td,.ghnd-pick th{padding:4px 6px;border-bottom:1px solid var(--line,#eee);text-align:left}
    .ghnd-pick tr.old td{background:rgba(10,172,35,.1)}.ghnd-pick button{border:1px solid #f26522!important;color:#c2410c!important;border-radius:6px;padding:3px 8px;cursor:pointer;font-weight:600}.aa-err{background:#fdecec;color:#b32627}.aa-w{background:#fff6dd;color:#8a5a00}.aa-q{background:#eef4fd;color:#1b64be}.aa-i{background:#f3f3f3;color:#555}
    #ghnd .sla-overdue,#ghnd-drawer .sla-overdue{color:var(--red);font-weight:600}
    #ghnd .sla-soon,#ghnd-drawer .sla-soon{color:var(--amb);font-weight:600}
    #ghnd .clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;max-width:360px}
    #ghnd .req{width:420px;max-width:420px;white-space:normal;overflow-wrap:anywhere;word-break:break-word}
    #ghnd .rqs{display:flex;flex-wrap:wrap;gap:3px;margin:3px 0}
    #ghnd .rq{background:var(--accs);color:var(--acc);border-radius:8px;padding:1px 6px;font-size:11.5px;line-height:1.35;white-space:normal;max-width:100%;
      display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    #ghnd .clamp3{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;font-size:12.5px}
    #ghnd .clamp1{display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden;font-size:12px}
    #ghnd .num,#ghnd-drawer .num{color:var(--acc);font-weight:600}
    #ghnd .pg{display:flex;gap:6px;align-items:center;justify-content:flex-end;margin-top:8px}
    #ghnd-tip{position:fixed;z-index:2147483004;pointer-events:none;background:#1f1f1f;color:#fff;font:12px/1.4 system-ui;padding:6px 8px;border-radius:6px;display:none;max-width:320px;white-space:pre-line}
    #ghnd-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483006;background:#1f1f1f;color:#fff;font:13px system-ui;padding:8px 14px;border-radius:8px;display:none;max-width:80vw}
    /* ---- Khung bên phải: chi tiết phiếu / Nhật ký / Cài đặt ---- */
    #ghnd-drawer{position:fixed;top:0;right:0;bottom:0;width:min(780px,96vw);z-index:2147483002;background:var(--card);color:var(--ink);box-shadow:-8px 0 24px rgba(0,0,0,.22);display:none;flex-direction:column;font:13px/1.5 "Be Vietnam Pro",system-ui,sans-serif}
    #ghnd-drawer .dh{flex:none;background:var(--card);border-bottom:1px solid var(--line);padding:12px 16px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    #ghnd-drawer .db{flex:1;overflow:auto;padding:12px 16px}
    #ghnd-drawer .kv{display:grid;grid-template-columns:160px 1fr;gap:4px 12px;margin-bottom:12px}
    #ghnd-drawer .kv>div:nth-child(odd){color:var(--mute)}
    #ghnd-drawer h4{margin:14px 0 6px;font-size:13px}
    #ghnd-drawer .art{border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin-bottom:8px}
    #ghnd-drawer .art.int{background:rgba(251,179,21,.1)}
    #ghnd-drawer .art .ah{font-size:12px;color:var(--mute);margin-bottom:4px;display:flex;justify-content:space-between}
    #ghnd-drawer .art img{max-width:100%}
    #ghnd-drawer .thumbs{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
    #ghnd-drawer .thumbs img{width:110px;height:110px;object-fit:cover;border-radius:6px;border:1px solid var(--line);cursor:zoom-in}
    #ghnd-drawer button:disabled{opacity:.5;cursor:not-allowed}
    #ghnd-drawer .aabox{border:1px solid var(--line);background:var(--soft);border-radius:10px;padding:10px 12px;margin:8px 0}
    #ghnd-drawer .aabox>b:first-child{font-size:13.5px}
    #ghnd-drawer .composer{flex:none;border-top:1px solid var(--line);padding:10px 16px;background:var(--soft)}
    #ghnd-drawer .composer textarea{width:100%;min-height:70px;resize:vertical}
    #ghnd-drawer .composer .row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:6px}
    #ghnd-drawer .childs{display:flex;flex-wrap:wrap;gap:4px 12px;margin-bottom:6px;font-size:12px}
    #ghnd-drawer pre{background:var(--soft)!important;color:var(--ink)}
    #ghnd-lb{position:fixed;inset:0;z-index:2147483005;background:rgba(0,0,0,.88);display:none;align-items:center;justify-content:center;cursor:zoom-out}
    #ghnd-lb img{max-width:94vw;max-height:90vh}
    #ghnd-lb .nav{position:absolute;top:50%;color:#fff;font-size:42px;cursor:pointer;user-select:none;padding:20px}
    @media(max-width:900px){#ghnd .layout{grid-template-columns:minmax(0,1fr)}#ghnd .side{position:static;max-height:none;flex-direction:row;flex-wrap:wrap}#ghnd .side .sh{width:100%}#ghnd .grid,#ghnd .grid4{grid-template-columns:minmax(0,1fr)}}
    `;

    const $ = (id) => document.getElementById(id);
    function setStatus(t, err) { const el = $('ghnd-status'); if (el) { el.textContent = t; el.style.color = err ? '#b32627' : ''; } }
    let toastT; function toast(t) { const el = $('ghnd-toast'); if (!el) return; el.textContent = t; el.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => (el.style.display = 'none'), 4500); }

    // ---- Giao diện: sáng/tối theo giờ (tự động) hoặc cố định; thu/mở thanh loại phiếu ----
    const uiCfg = () => Object.assign({ theme: 'auto', side: 'open' }, store.get(K.UI, {}));
    const isNight = (d = new Date()) => d.getHours() >= 18 || d.getHours() < 6; // 18:00–06:00 dùng giao diện tối
    function applyTheme() {
      const t = uiCfg().theme; const mode = t === 'auto' ? (isNight() ? 'dark' : 'light') : t;
      ['ghnd', 'ghnd-drawer'].forEach((id) => { const el = $(id); if (el) el.dataset.theme = mode; });
      const lay = $('ghnd-layout'); if (lay) lay.classList.toggle('collapsed', uiCfg().side === 'closed');
    }
    function toggleSide() { store.set(K.UI, Object.assign(uiCfg(), { side: uiCfg().side === 'closed' ? 'open' : 'closed' })); applyTheme(); }

    function mount() {
      if ($('ghnd')) return;
      const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
      try { // font của mẫu (bị chặn thì dùng font hệ thống)
        const fl = document.createElement('link'); fl.rel = 'stylesheet';
        fl.href = 'https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;500;600;700&display=swap'; document.head.appendChild(fl);
      } catch (_) { /* bỏ qua */ }
      const fab = document.createElement('button'); fab.id = 'ghnd-fab';
      fab.innerHTML = '📊 Dashboard phiếu<span class="lmdot" id="ghnd-fabdot" title="Kết nối Lastmile"></span>';
      fab.onclick = open; document.body.appendChild(fab);

      const root = document.createElement('div'); root.id = 'ghnd';
      root.innerHTML = `
        <!-- 1. Tiêu đề + kết nối + thao tác -->
        <header class="hd">
          <h1>📊 Dashboard phiếu GHN</h1>
          <div class="who"><div class="av" id="ghnd-av">GHN</div><span class="muted" id="ghnd-user"></span></div>
          <span class="sp"></span>
          <div class="grp" title="Trạng thái kết nối">
            <button class="lm off" id="ghnd-lm" title="Trạng thái kết nối Lastmile (nhanh.ghn.vn)">Cấp quyền Lastmile</button>
            <button class="lm wait" id="ghnd-tl" title="Token tra cứu lịch sử đơn (tracuunoibo.ghn.vn)">Cấp quyền Tracuu</button>
            <button class="lm wait" id="ghnd-gt" title="Kết nối Gtalk">Cấp quyền Gtalk</button>
          </div>
          <div class="grp">
            <button class="aa" id="ghnd-aa" title="Tự gán chuyến khi có phiếu CSKH mới">🤖 Tự gán: TẮT</button>
            <button id="ghnd-choose" class="lm" style="display:none;background:var(--accs);border-color:var(--acc);color:var(--acc)">🟠 0 phiếu cần chọn chuyến</button>
            <button id="ghnd-aalog">📒 Nhật ký gán</button>
          </div>
          <button id="ghnd-settings" class="ghost" title="Cài đặt tự gán, Gtalk, giao diện">⚙️ Cài đặt</button>
          <button id="ghnd-csv" class="ghost">⬇ CSV</button>
          <button id="ghnd-close" class="ghost">✕ Đóng</button>
          <select id="ghnd-auto" title="Tự làm mới" style="display:none"><option value="0">Tắt</option><option value="1">1 phút</option><option value="5">5 phút</option><option value="15">15 phút</option><option value="30">30 phút</option></select>
        </header>
        <!-- 2. Bộ lọc dữ liệu -->
        <section class="filters">
          <div class="f"><span class="t">Thời gian tạo phiếu</span><div class="seg"><button data-range="0">Hôm nay</button><button data-range="7">7 ngày</button><button data-range="mtd">MTD</button></div></div>
          <div class="f"><label class="t" for="f-from">Từ ngày</label><input type="date" id="f-from"></div>
          <div class="f"><label class="t" for="f-to">Đến ngày</label><input type="date" id="f-to"></div>
          <div class="f"><label class="t" for="f-group">Loại phiếu</label><select id="f-group"><option value="">Tất cả loại phiếu</option></select></div>
          <div class="f"><label class="t" for="f-wh">Bưu cục</label><select id="f-wh"><option value="">Tất cả BC</option></select></div>
          <div class="f"><label class="t" for="f-prio">Độ ưu tiên</label><select id="f-prio"><option value="">Mọi độ ưu tiên</option></select></div>
          <div class="f"><span class="t">&nbsp;</span><label class="chk"><input type="checkbox" id="f-open"> Chỉ phiếu đang mở</label></div>
          <div class="f"><label class="t" for="f-search">Tìm trên hệ thống</label><input id="f-search" class="txt" placeholder="Mã đơn / mã phiếu" style="width:170px"></div>
          <div class="f"><label class="t" for="f-max">Tối đa</label><input type="number" id="f-max" min="200" step="200" style="width:90px"></div>
          <div class="f" style="display:flex;gap:10px;align-items:center"><button class="pri" id="ghnd-load">↻ Làm mới</button><span class="muted" id="ghnd-status" style="font-size:12px"></span></div>
        </section>
        <!-- 3. Đang lọc (dính đầu trang) -->
        <div class="chips" id="ghnd-chips"></div>
        <!-- 4. Loại phiếu (trái, thu/mở) + nội dung -->
        <div class="layout" id="ghnd-layout">
          <aside class="side" id="ghnd-side"></aside>
          <main class="body" id="ghnd-body"><div class="muted">Đang chuẩn bị…</div></main>
        </div>`;
      document.body.appendChild(root);
      ['ghnd-tip', 'ghnd-toast', 'ghnd-lb'].forEach((id) => { const el = document.createElement('div'); el.id = id; document.body.appendChild(el); });
      const drawer = document.createElement('div'); drawer.id = 'ghnd-drawer'; document.body.appendChild(drawer);

      bindHeader(); bindTooltip(); updateLmChip(); updateAaChip(); updateTlChip(); updateGtChip();
      applyTheme(); setInterval(applyTheme, 60e3); // tự đổi sáng/tối khi qua 06:00 / 18:00
      $('ghnd-choose').onclick = () => openAaLog('choose');
      updateChooseChip();
      $('ghnd-auto').value = '5'; $('ghnd-auto').dispatchEvent(new Event('change')); // mặc định làm mới dữ liệu dashboard 5 phút/lần
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if ($('ghnd-lb').style.display === 'flex') $('ghnd-lb').style.display = 'none';
        else if (drawer.style.display === 'flex') drawer.style.display = 'none';
        else if (root.style.display === 'block') close();
      });
      let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => S.rows.length && isOpen() && render(), 200); });
    }
    const isOpen = () => $('ghnd') && $('ghnd').style.display === 'block';

    async function open() {
      $('ghnd').style.display = 'block'; document.documentElement.style.overflow = 'hidden';
      try { await loadMeta(); fillSelects(); } catch (e) { setStatus('❌ ' + e.message, true); return; }
      if (!S.rows.length) loadAll(); else render();
    }
    function close() { $('ghnd').style.display = 'none'; document.documentElement.style.overflow = ''; }

    function fillSelects() {
      if (S.server.group && !S.cross.group.size) S.cross.group.add(String(S.server.group));
      $('ghnd-user').textContent = S.meta.user || '';
      const ini = String(S.meta.user || 'GHN').trim().split(/\s+/).filter(Boolean); // chữ cái đầu họ + tên
      $('ghnd-av').textContent = (ini.length > 1 ? ini[0][0] + ini[ini.length - 1][0] : (ini[0] || 'G').slice(0, 2)).toUpperCase();
      $('f-group').innerHTML = '<option value="">Tất cả loại phiếu</option>' + Object.entries(GROUP_META).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join('');
      $('f-wh').innerHTML = '<option value="">Tất cả BC</option>' + S.meta.warehouses.map((w) => `<option>${esc(w)}</option>`).join('');
      $('f-prio').innerHTML = '<option value="">Mọi độ ưu tiên</option>' + Object.entries(PRIORITY).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
      const f = S.server;
      $('f-from').value = f.from; $('f-to').value = f.to; $('f-group').value = f.group; $('f-wh').value = f.wh;
      $('f-prio').value = f.priority; $('f-open').checked = f.openOnly; $('f-search').value = f.search; $('f-max').value = f.maxRows;
    }
    function readInputs() {
      Object.assign(S.server, { from: $('f-from').value, to: $('f-to').value, group: $('f-group').value, wh: $('f-wh').value,
        priority: $('f-prio').value, openOnly: $('f-open').checked, search: $('f-search').value, maxRows: Math.max(200, +$('f-max').value || 10000) });
      saveFilters();
    }
    // Đổi bất kỳ bộ lọc nào -> tự tải lại (ô tìm kiếm chờ ngừng gõ 600ms)
    let reloadT;
    function filterChanged(delay) { clearTimeout(reloadT); reloadT = setTimeout(() => { readInputs(); loadAll(); }, delay || 0); }

    function bindHeader() {
      $('ghnd-close').onclick = close;
      $('ghnd-load').onclick = () => filterChanged(0);
      ['f-from', 'f-to', 'f-wh', 'f-prio', 'f-open', 'f-max'].forEach((id) => $(id).addEventListener('change', () => filterChanged(0)));
      // Loại phiếu: lọc ngay trên dữ liệu đã tải (không tải lại) -> đồng bộ với thẻ loại phiếu
      $('f-group').addEventListener('change', () => { S.cross.group.clear(); if ($('f-group').value) S.cross.group.add($('f-group').value); S.server.group = $('f-group').value; saveFilters(); S.page = 0; render(); });
      $('f-search').addEventListener('input', () => filterChanged(600));
      document.querySelectorAll('#ghnd [data-range]').forEach((b) => (b.onclick = () => {
        const r = b.dataset.range; const t = new Date();
        const f = r === 'mtd' ? new Date(t.getFullYear(), t.getMonth(), 1) : new Date(Date.now() - Math.max(0, +r - 1) * 864e5);
        $('f-from').value = ymd(f); $('f-to').value = ymd(t); filterChanged(0);
      }));
      $('ghnd-csv').onclick = exportCSV;
      $('ghnd-auto').onchange = (e) => {
        clearInterval(S.autoTimer); const m = +e.target.value;
        if (m) S.autoTimer = setInterval(() => { if (isOpen()) loadAll(); }, m * 60e3);
      };
      $('ghnd-lm').onclick = () => {
        if (lmConnected()) { const h = store.get(K.HB, {}); toast(`Lastmile đã kết nối${h.busy ? ' · đang xử lý ' + h.lastJob : ''}`); }
        else window.open(LM_URL, '_blank');
      };
      $('ghnd-aa').onclick = toggleAutoAssign;
      $('ghnd-tl').onclick = () => { if (tlState() === 'expired' || tlState() === 'none') window.open('https://tracuunoibo.ghn.vn/', '_blank'); else toast($('ghnd-tl').title); };
      $('ghnd-gt').onclick = () => openAaLog('gtalk');
      $('ghnd-aalog').onclick = () => openAaLog('log');
      $('ghnd-settings').onclick = () => openAaLog('settings');
    }

    function updateLmChip() {
      const st = lmState(); const h = store.get(K.HB, null) || {}; const ok = st === 'ok';
      const since = h.authAt ? ` · xác nhận ${new Date(h.authAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}` : '';
      const tip = {
        ok: `Token & chữ ký còn hạn${since}${h.busy ? ' · đang gán ' + (h.lastJob || '') : ''}`,
        expired: `Token/chữ ký hết hạn ${h.authMsg || ''} – bấm để mở nhanh.ghn.vn, đăng nhập rồi chuyển 1 trang bất kỳ`,
        notab: 'Chưa mở tab nhanh.ghn.vn – bấm để mở',
        old: `Tab nhanh.ghn.vn chạy bản ${h.ver || 'cũ'} (dashboard ${SCRIPT_VER}) – tải lại (F5) tab nhanh.ghn.vn`,
        loading: h.error || 'Tab nhanh.ghn.vn đang nạp chữ ký',
      }[st];
      const dot = $('ghnd-fabdot');
      if (dot) { dot.className = 'lmdot ' + (ok ? 'on' : 'off'); dot.title = ok ? 'Lastmile' : 'Cấp quyền Lastmile'; }
      setChip($('ghnd-lm'), ok, 'Lastmile', tip);
    }
    function updateAaChip() {
      const c = cfg(); const b = $('ghnd-aa'); if (!b) return;
      b.className = 'aa' + (c.enabled ? ' on' : '');
      b.textContent = `🤖 Tự gán: ${c.enabled ? 'BẬT' : 'TẮT'}${c.dryRun ? ' · 🧪 mô phỏng' : ''}`;
      if (c.enabled && S.nbErr) b.textContent += ' · ⚠️';
      const nb = store.get('ghnd.nb.hb', null);
      b.title = (c.enabled ? `Bật từ ${new Date(c.enabledAt).toLocaleString('vi-VN')} · ${c.reply ? 'tự phản hồi phiếu' : 'không phản hồi'} · dò phiếu 5 phút/lần` : 'Bấm để bật tự gán chuyến cho phiếu CSKH mới') +
        (nb ? ` · lần dò gần nhất ${new Date(nb.ts).toLocaleTimeString('vi-VN')}` : '') + (S.nbErr ? ` · ⚠️ ${S.nbErr}` : '');
    }
    function toggleAutoAssign() {
      const c = cfg();
      if (!c.enabled) {
        if (!confirm('BẬT TỰ ĐỘNG GÁN CHUYẾN\n\n• Mọi phiếu CSKH có mã đơn tạo từ bây giờ, thuộc BC của tài khoản, sẽ được gán vào chuyến Lastmile (lấy/giao/trả theo trạng thái đơn).\n• Gán vào chuyến của NV từng xử lý đơn tại kho (theo lịch sử, mới nhất trước) đang có chuyến; không ai có chuyến thì HỎI anh chọn 1 chuyến của BC.\n• Gán xong tự gửi phản hồi lên phiếu.\n\nThao tác GHI THẬT lên hệ thống. Cần mở 1 tab nhanh.ghn.vn để worker chạy. Tiếp tục?')) return;
        store.set(K.CFG, Object.assign(c, { enabled: true, enabledAt: Date.now() }));
        pollNewCskh().catch((e) => toast('❌ ' + e.message));
      } else store.set(K.CFG, Object.assign(c, { enabled: false }));
      updateAaChip();
    }

    function bindTooltip() {
      const tip = $('ghnd-tip');
      document.addEventListener('mousemove', (e) => {
        const t = e.target.closest && e.target.closest('[data-tip]');
        if (!t || !t.closest('#ghnd,#ghnd-drawer')) { tip.style.display = 'none'; return; }
        tip.textContent = t.getAttribute('data-tip'); tip.style.display = 'block';
        tip.style.left = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8) + 'px';
        tip.style.top = Math.min(e.clientY + 14, innerHeight - tip.offsetHeight - 8) + 'px';
      });
    }

    // ------------------------------------------------------------------
    // B10. RENDER DASHBOARD
    // ------------------------------------------------------------------
    /** Màn "💸 Phiếu bị phạt" (menu trái > Kiểm tra) */
    function penSrcNote() {
      if (S.pen.loading) return `⏳ Đang tải đủ phiếu CSKH (gồm đã đóng)… ${num(S.pen.n)}`;
      if (S.pen.err) return `⚠️ Không tải được phiếu đã đóng (${esc(S.pen.err)}) – đang dùng dữ liệu hiển thị`;
      if (S.pen.rows && S.pen.key === penKey()) return `✅ gồm cả phiếu đã đóng, không theo lọc "Chỉ phiếu đang mở" · cập nhật ${S.pen.at.toLocaleTimeString('vi-VN')}${S.pen.capped ? ` · ⚠️ chạm giới hạn ${num(PEN_MAX)} phiếu` : ''}`;
      return 'đang dùng dữ liệu hiển thị';
    }
    function penaltyView(sec) {
      const all = penaltyRows().filter(({ p }) => !p.na); // bỏ phiếu không áp dụng (VD: Hối trả tại kho nặng)
      const fined = all.filter(({ p }) => p.fine > 0); // chỉ phiếu đã đóng sau hạn SLA
      const closedAll = all.filter(({ p }) => !p.open);
      const pending = all.filter(({ p }) => p.open && p.pendHours > 0).sort((a, b) => b.p.pendHours - a.p.pendHours); // quá hạn, chưa đóng -> chưa phạt
      const money = (v) => `${num(Math.round(v))} đ`;
      const dt = (ts) => (ts ? fmtDT(new Date(ts).toISOString()) : '—');
      // Theo BC + tháng: tổng phạt/NV, áp trần 3.000.000đ/NV/tháng
      const byBc = new Map();
      fined.forEach(({ r, p }) => {
        const o = byBc.get(r._wh) || { wh: r._wh, n: 0, open: 0, hours: 0, sum: 0, months: new Map() };
        o.n++; o.hours += p.hours; o.sum += p.fine; o.months.set(p.month, (o.months.get(p.month) || 0) + p.fine);
        byBc.set(r._wh, o);
      });
      pending.forEach(({ r }) => { // đếm phiếu quá hạn chưa đóng theo BC (không cộng tiền)
        const o = byBc.get(r._wh) || { wh: r._wh, n: 0, open: 0, hours: 0, sum: 0, months: new Map() };
        o.open++; byBc.set(r._wh, o);
      });
      const bcRows = [...byBc.values()].map((o) => Object.assign(o, { capped: [...o.months.values()].reduce((a, v) => a + Math.min(v, PEN.CAP_MONTH), 0) }))
        .sort((a, b) => b.capped - a.capped || b.open - a.open);
      const totalCapped = bcRows.reduce((a, o) => a + o.capped, 0);
      const k = (lbl, v, sub, cls) => `<div class="kpi"><div class="s">${lbl}</div><div class="v ${cls || ''}">${v}</div><div class="s">${sub}</div></div>`;
      const list = fined.slice().sort((a, b) => b.p.fine - a.p.fine || b.p.hours - a.p.hours);
      return sec('💸 Phiếu bị phạt – tổng quan', `${S.server.from} → ${S.server.to} · ${num(all.length)} phiếu Hối giao/lấy/trả/luân chuyển · <span id="ghnd-penload">${penSrcNote()}</span>`,
          `<div class="kpis">
            ${k('Phiếu bị phạt', num(fined.length), 'đóng sau Hạn xử lý', 'sla-overdue')}
            ${k('Quá hạn – chưa đóng', num(pending.length), 'chưa tính phạt · đóng sau sẽ bị phạt', pending.length ? 'sla-soon' : '')}
            ${k('Tổng giờ trễ', num(fined.reduce((a, { p }) => a + p.hours, 0)), 'lẻ phút làm tròn lên 1 giờ')}
            ${k('Tiền phạt / 1 NV', money(totalCapped), 'đã áp trần 200.000đ/phiếu và 3.000.000đ/tháng', 'sla-overdue')}
            ${k('Phiếu chạm trần 200.000đ', num(fined.filter(({ p }) => p.raw > PEN.CAP_TICKET).length), 'trễ từ 11 giờ trở lên')}
            ${k('Đóng đúng hạn', num(closedAll.length - fined.length), `${closedAll.length ? Math.round((closedAll.length - fined.length) / closedAll.length * 100) : 0}% phiếu đã đóng`)}
          </div>`) +
        sec('Theo bưu cục', 'tiền phạt cho MỖI nhân viên áp dụng (NVXL, QLKV…) – bấm hàng để lọc BC',
          bcRows.length ? `<div style="overflow:auto"><table class="mx"><thead><tr><th>Bưu cục</th><th>Phiếu bị phạt</th><th>Quá hạn chưa đóng</th><th>Giờ trễ</th><th>Phạt/NV (trần phiếu)</th><th>Phạt/NV sau trần tháng</th></tr></thead><tbody>${
            bcRows.map((o) => `<tr data-penwh="${esc(o.wh)}"><td>${esc(o.wh)}</td><td>${num(o.n)}</td><td class="${o.open ? 'sla-soon' : ''}">${num(o.open)}</td><td>${num(o.hours)}</td><td>${money(o.sum)}</td><td><b class="sla-overdue">${money(o.capped)}</b></td></tr>`).join('')
          }</tbody></table></div>` : '<div class="muted">Không có phiếu bị phạt 🎉</div>') +
        `<section class="sec"><div class="sh"><h2>Danh sách phiếu bị phạt (${num(list.length)})</h2><span style="display:flex;gap:8px"><input id="ghnd-q" placeholder="Tìm mã phiếu / mã đơn / BC…" value="${esc(S.q)}" style="width:240px"><button id="ghnd-pencsv" class="ghost">⬇ CSV phiếu phạt</button></span></div><div class="sb">
          <div style="max-height:620px;overflow:auto"><table><thead><tr><th>Phiếu</th><th>Mã đơn</th><th>Loại</th><th>Bưu cục</th><th>Tạo lúc</th><th>Hạn xử lý</th><th>Đóng lúc</th><th>Giờ trễ</th><th>Phạt/NV</th></tr></thead><tbody>${
          list.slice(0, 500).map(({ r, p }) => `<tr data-id="${r.id}"><td class="num">${esc(r.number)}</td><td>${esc(r._orderCode || '')}</td><td>${PEN_TYPE_VI[p.type]}${p.heavy ? ' <span class="muted">· kho nặng</span>' : ''}</td><td>${esc(r._wh)}</td>
            <td>${dt(Date.parse(r.created_at))}</td><td>${dt(p.deadline)}</td><td>${dt(p.closeAt)}</td>
            <td><b>${num(p.hours)}</b></td><td><b class="sla-overdue">${money(p.fine)}</b>${p.raw > PEN.CAP_TICKET ? `<div class="muted" style="font-size:11px">${money(p.raw)} → trần</div>` : ''}${p.note ? `<div class="muted" style="font-size:11px">${esc(p.note)}</div>` : ''}</td></tr>`).join('')
          }</tbody></table></div>
          ${list.length > 500 ? `<div class="muted">Hiển thị 500/${num(list.length)} phiếu – tải CSV để xem đủ</div>` : ''}</div></section>` +
        (pending.length ? sec(`⏳ Quá hạn SLA – chưa đóng (${num(pending.length)})`, 'chưa tính phạt – cần xử lý & đóng sớm; đóng phiếu lúc nào thì tính phạt theo giờ trễ đến lúc đó',
          `<div style="max-height:360px;overflow:auto"><table><thead><tr><th>Phiếu</th><th>Mã đơn</th><th>Loại</th><th>Bưu cục</th><th>Hạn xử lý</th><th>Đã quá hạn</th><th>Phạt nếu đóng bây giờ</th></tr></thead><tbody>${
            pending.slice(0, 300).map(({ r, p }) => `<tr data-id="${r.id}"><td class="num">${esc(r.number)}</td><td>${esc(r._orderCode || '')}</td><td>${PEN_TYPE_VI[p.type]}${p.heavy ? ' <span class="muted">· kho nặng</span>' : ''}</td><td>${esc(r._wh)}</td>
              <td>${dt(p.deadline)}</td><td><b class="sla-soon">${num(p.pendHours)} giờ</b></td><td class="muted">${money(Math.min(p.pendHours * PEN.PER_H, PEN.CAP_TICKET))}</td></tr>`).join('')
          }</tbody></table></div>`) : '') +
        sec('Quy định áp dụng', 'Chính sách phạt phiếu Hối giao/lấy/trả/luân chuyển', `<div class="muted" style="line-height:1.7">
          • Hạn SLA = <b>Hạn xử lý</b> của phiếu trên hệ thống. Chỉ tính phạt khi phiếu <b>đóng sau Hạn xử lý</b>; phiếu chưa đóng hiện ở mục "Quá hạn – chưa đóng" (chưa phạt).<br>
          • SLA 02 giờ · 20.000đ cho mỗi giờ trễ, tính cho từng NV thuộc đối tượng áp dụng tại BC/Kho; lẻ phút làm tròn thành 01 giờ.<br>
          • Cut-off BC / Kho KH lớn: Hối lấy 16:00 · Hối giao (gồm GTBTT, GT1P) 13:00 · Hối trả 13:00. Kho Giao Hàng Nặng: Hối lấy 09:00 · Hối giao 09:00 · Hối trả không áp dụng.<br>
          • Chỉ khi phiếu KHÔNG có Hạn xử lý mới tự tính: tạo trước 07:00 → từ 07:00; từ 07:00 đến trước cut-off → từ lúc tạo; từ cut-off → 07:00 ngày kế tiếp. Luân chuyển: từ lúc kho tiếp nhận.<br>
          • Trần: 200.000đ/NV/phiếu và 3.000.000đ/NV/tháng. Ví dụ trễ 28 giờ = 560.000đ → áp trần 200.000đ; BC có 3 NVXL + 1 QLKV thì mỗi người 200.000đ.<br>
          • Tool coi mọi ngày là ngày làm việc (chưa trừ nghỉ lễ). Kho Giao Hàng Nặng nhận biết theo tên kho có chữ "nặng" hoặc mã khai báo trong ⚙️ Cài đặt.</div>`);
    }
    function bindPenalty() {
      const b = $('ghnd-pencsv');
      if (b) b.onclick = () => {
        const rows = penaltyRows().filter(({ p }) => p.fine > 0).sort((a, c) => c.p.fine - a.p.fine);
        const t = (ts) => (ts ? new Date(ts).toLocaleString('vi-VN') : '');
        const lines = [['Phiếu', 'Mã đơn', 'Loại', 'Kho nặng', 'Bưu cục', 'Tạo lúc', 'Hạn xử lý', 'Đóng lúc', 'Trạng thái', 'Giờ trễ', 'Phạt chưa trần', 'Phạt/NV', 'Ghi chú']]
          .concat(rows.map(({ r, p }) => [r.number, r._orderCode || '', PEN_TYPE_VI[p.type], p.heavy ? 'x' : '', r._wh, t(Date.parse(r.created_at)), t(p.deadline),
            t(p.closeAt), 'Đã đóng sau hạn', p.hours, p.raw, p.fine, p.note]));
        const csv = '﻿' + lines.map((l) => l.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
        a.download = `phieu-bi-phat_${S.server.from}_${S.server.to}.csv`; a.click();
      };
      document.querySelectorAll('#ghnd-body [data-penwh]').forEach((tr) => (tr.onclick = () => { S.view = 'penalty'; toggleCross('wh', tr.dataset.penwh); }));
    }

    function render() {
      if (!isOpen()) return;
      const data = filtered();
      renderChips();
      $('ghnd-side').innerHTML = groupTabs(); // thanh loại phiếu bên trái
      const sec = (title, sub, inner, id) => `<section class="sec"${id ? ` id="${id}"` : ''}><div class="sh"><h2>${title}</h2>${sub ? `<span class="muted">${sub}</span>` : ''}</div><div class="sb">${inner}</div></section>`;
      if (S.view === 'penalty') { if (S.pen.key !== penKey() && !S.pen.loading && !S.pen.err) loadPenalty(); $('ghnd-body').innerHTML = penaltyView(sec); bindBody(data); bindPenalty(); return; }
      $('ghnd-body').innerHTML =
        sec('Tổng quan', `${S.server.from} → ${S.server.to}`, kpis(data)) +
        sec('Xu hướng tạo phiếu theo ngày', 'xếp chồng theo loại phiếu', '<div id="ghnd-trend"></div>') +
        sec('Phân tích', 'bấm thanh để lọc toàn trang', `<div class="grid4">
          <div class="card"><h3>SLA hạn xử lý</h3>${slaBars(data)}</div>
          <div class="card"><h3>Trạng thái phiếu <span class="muted">${countBy(data, (r) => r._stateName).size} trạng thái</span></h3>${bars(data, 'state', (r) => r._stateName)}</div>
          <div class="card"><h3>Loại yêu cầu / phạt</h3>${bars(data, 'type', (r) => r._type)}</div>
          <div class="card"><h3>Người xử lý <span class="muted">thanh đỏ = quá hạn</span></h3>${bars(data, 'owner', (r) => r._owner, true)}</div></div>`) +
        sec('Bưu cục × Loại phiếu', 'bấm hàng để lọc', `<div style="max-height:360px;overflow:auto">${matrix(data)}</div>`) +
        `<section class="sec" id="ghnd-list"><div class="sh"><h2>Danh sách phiếu (${num(data.length)})</h2>
          <input id="ghnd-q" placeholder="Lọc nhanh trong kết quả…" value="${esc(S.q)}" style="width:280px"></div>
          <div class="sb"><div style="max-height:620px;overflow:auto" id="ghnd-tablewrap">${table(data)}</div>${pager(data)}</div></section>`;
      renderTrend(data); bindBody(data);
    }
    function renderChips() {
      const chips = [];
      for (const [k, set] of Object.entries(S.cross)) set.forEach((v) => {
        const label = k === 'group' ? (GROUP_META[v] || {}).name : k === 'sla' ? SLA_META[v].label : v;
        chips.push(`<span class="chip" data-chip="${k}" data-v="${esc(v)}">${CROSS_LABEL[k]}: ${esc(label)} ✕</span>`);
      });
      if (chips.length) chips.push('<span class="chip" data-chip="__all">Xoá tất cả lọc</span>');
      $('ghnd-chips').innerHTML = chips.join('');
      $('ghnd-chips').querySelectorAll('[data-chip]').forEach((c) => (c.onclick = () => {
        if (c.dataset.chip === '__all') Object.values(S.cross).forEach((s) => s.clear()); else S.cross[c.dataset.chip].delete(c.dataset.v);
        S.page = 0; render();
      }));
    }
    function groupTabs() {
      // Số trên thẻ = toàn bộ phiếu đã tải theo bộ lọc phía trên (không đổi khi tích chọn / lọc chéo)
      const all = countBy(S.rows, (r) => r._group); const over = countBy(S.rows.filter((r) => r._sla === 'overdue'), (r) => r._group);
      const any = S.cross.group.size;
      const closed = uiCfg().side === 'closed';
      // Icon riêng cho từng loại phiếu, nền nhạt cùng màu loại
      const GICON = { 1: '👤', 3: '🎧', 4: '⚖️', 5: '⚠️', 6: '📝' };
      const ic = (emo, color) => `<span class="gic" style="--gc:${color}">${emo}</span>`;
      const pen = penaltyRows().filter(({ p }) => p.fine > 0); const penOpen = penaltyRows().filter(({ p }) => p.open && p.pendHours > 0).length; // quá hạn chưa đóng
      const penTab = `<div class="sh" style="margin-top:8px"><b>Kiểm tra</b></div>
        <div class="tab${S.view === 'penalty' ? ' on' : ''}" data-view="penalty" data-tip="Phiếu Hối giao/lấy/trả/luân chuyển bị phạt theo chính sách (20.000đ/giờ trễ)">${ic('💸', '#dc2626')}<div class="nm"><span class="lbl">Phiếu bị phạt</span><span class="ov sla-overdue">${penOpen ? '⏳ ' + penOpen + ' quá hạn chưa đóng' : ''}</span></div><b>${num(pen.length)}</b></div>`;
      return `<div class="sh"><b>Loại phiếu</b><button data-sidetoggle="1" title="${closed ? 'Mở rộng' : 'Thu gọn'} thanh loại phiếu">${closed ? '»' : '«'}</button></div>` +
        `<div class="tab${any || S.view === 'penalty' ? '' : ' on'}" data-groupclear="1" data-tip="Xem tất cả loại phiếu">${ic('📋', '#6b7280')}<div class="nm"><span class="lbl">Tất cả</span></div><b>${num(S.rows.length)}</b></div>` +
        Object.entries(GROUP_META).map(([g, m]) => { const on = S.cross.group.has(g);
        return `<div class="tab${on && S.view !== 'penalty' ? ' on' : ''}${any && !on ? ' dim' : ''}" data-group="${g}" data-tip="${on ? 'Bỏ lọc' : 'Lọc danh sách'} ${m.name}">
        ${ic(GICON[g] || '•', m.color)}<div class="nm"><span class="lbl">${m.name}</span><span class="ov sla-overdue">${over.get(+g) ? '⛔ ' + over.get(+g) + ' quá hạn' : ''}</span></div><b>${num(all.get(+g) || 0)}</b></div>`; }).join('') + penTab;
    }
    function kpis(d) {
      const open = d.filter((r) => !r._closed);
      const over = d.filter((r) => r._sla === 'overdue').length; const soon = d.filter((r) => r._sla === 'soon').length;
      const pen = d.reduce((s, r) => s + (+r.penalty_amount || 0), 0); const ex = d.reduce((s, r) => s + (+r.exempted_amount || 0), 0);
      const hot = open.filter((r) => r.priority_id >= 3).length;
      const pct = (a, b) => (b ? ((a / b) * 100).toFixed(1) + '%' : '—');
      const tile = (lbl, v, sub, click) => `<div class="kpi${click ? ' click' : ''}" ${click ? `data-kpi="${click}"` : ''}><div class="s">${lbl}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`;
      return `<div class="kpis">
        ${tile('Tổng phiếu', num(d.length), `${S.server.from} → ${S.server.to}`)}
        ${tile('Đang mở', num(open.length), pct(open.length, d.length) + ' tổng')}
        ${tile('⛔ Quá hạn SLA', `<span class="sla-overdue">${num(over)}</span>`, pct(over, open.length) + ' phiếu mở', 'overdue')}
        ${tile('⚠️ Sắp hạn < 4h', `<span class="sla-soon">${num(soon)}</span>`, 'cần xử lý ngay', 'soon')}
        ${tile('Ưu tiên Cao/Khẩn (mở)', num(hot), pct(hot, open.length) + ' phiếu mở')}
        ${tile('Tổng tiền phạt', money(pen), 'đã miễn: ' + money(ex))}
      </div>`;
    }
    function slaBars(d) {
      const c = countBy(d, (r) => r._sla); const max = Math.max(1, ...c.values());
      return `<div class="bars">` + Object.entries(SLA_META).map(([k, m]) => { const n = c.get(k) || 0;
        return `<div class="bar${S.cross.sla.has(k) ? ' on' : ''}" data-cross="sla" data-v="${k}" data-tip="${m.label}: ${num(n)} phiếu"><span class="lb">${m.icon} ${m.label}</span><span class="tr"><i style="width:${(n / max) * 100}%;background:${m.color}"></i></span><span class="n">${num(n)}</span></div>`; }).join('') + `</div>`;
    }
    function bars(d, key, fn, withOverdue) {
      const c = countBy(d, fn); const o = withOverdue ? countBy(d.filter((r) => r._sla === 'overdue'), fn) : new Map();
      const arr = [...c.entries()].sort((a, b) => b[1] - a[1]); const max = Math.max(1, ...c.values());
      if (!arr.length) return '<div class="muted">Không có dữ liệu</div>';
      return `<div class="bars">` + arr.map(([k, n]) => { const ov = o.get(k) || 0;
        return `<div class="bar${S.cross[key].has(String(k)) ? ' on' : ''}" data-cross="${key}" data-v="${esc(k)}" data-tip="${esc(k)}\n${num(n)} phiếu${withOverdue ? `\nQuá hạn: ${num(ov)}` : ''}"><span class="lb">${esc(k)}</span>
          <span class="tr">${ov ? `<i style="width:${(ov / max) * 100}%;background:#dc3c3d;border-radius:0"></i>` : ''}<i style="width:${((n - ov) / max) * 100}%;background:#257de0"></i></span>
          <span class="n">${num(n)}${ov ? ` <span class="sla-overdue">(${ov})</span>` : ''}</span></div>`; }).join('') + `</div>`;
    }
    function matrix(d) {
      const groups = Object.keys(GROUP_META).map(Number); const m = new Map();
      d.forEach((r) => { if (!m.has(r._wh)) m.set(r._wh, { total: 0, open: 0, over: 0, g: {} }); const x = m.get(r._wh); x.total++; if (!r._closed) x.open++; if (r._sla === 'overdue') x.over++; x.g[r._group] = (x.g[r._group] || 0) + 1; });
      const rows = [...m.entries()].sort((a, b) => b[1].over - a[1].over || b[1].total - a[1].total);
      const maxCell = Math.max(1, ...rows.flatMap(([, x]) => Object.values(x.g)));
      const shade = (n) => (n ? `background:rgba(37,125,224,${0.08 + 0.5 * (n / maxCell)})` : '');
      return `<table class="mx"><thead><tr><th>Bưu cục</th>${groups.map((g) => `<th><span class="dot" style="background:${GROUP_META[g].color}"></span> ${GROUP_META[g].name}</th>`).join('')}<th>Tổng</th><th>Đang mở</th><th>⛔ Quá hạn</th></tr></thead><tbody>` +
        rows.map(([wh, x]) => `<tr data-cross="wh" data-v="${esc(wh)}"${S.cross.wh.has(wh) ? ' style="background:#fff4ec"' : ''}><td>${esc(wh)}</td>${groups.map((g) => `<td style="${shade(x.g[g] || 0)}" data-tip="${esc(wh)} · ${GROUP_META[g].name}: ${x.g[g] || 0}">${x.g[g] || ''}</td>`).join('')}<td><b>${num(x.total)}</b></td><td>${num(x.open)}</td><td class="${x.over ? 'sla-overdue' : ''}">${x.over || ''}</td></tr>`).join('') + `</tbody></table>`;
    }
    function renderTrend(d) {
      const host = $('ghnd-trend'); if (!host) return;
      const W = Math.max(300, host.clientWidth); const H = 200; const pad = { l: 36, r: 8, t: 8, b: 24 };
      const days = []; for (let t = new Date(S.server.from); ymd(t) <= S.server.to && days.length < 400; t.setDate(t.getDate() + 1)) days.push(ymd(t));
      const groups = Object.keys(GROUP_META).map(Number);
      const by = {}; days.forEach((x) => (by[x] = {})); d.forEach((r) => { if (by[r._day]) by[r._day][r._group] = (by[r._day][r._group] || 0) + 1; });
      const tot = days.map((x) => Object.values(by[x]).reduce((a, b) => a + b, 0)); const max = Math.max(1, ...tot);
      const iw = W - pad.l - pad.r; const ih = H - pad.t - pad.b; const bw = Math.max(2, Math.min(40, iw / Math.max(1, days.length) - 4));
      const y = (v) => pad.t + ih - (v / max) * ih;
      let svg = `<svg width="${W}" height="${H}" style="display:block">`;
      [0, 0.5, 1].forEach((f) => { const v = Math.round(max * f); svg += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" style="stroke:var(${f ? '--line' : '--mute'})"/><text x="${pad.l - 4}" y="${y(v) + 4}" font-size="10" text-anchor="end" style="fill:var(--mute)">${v}</text>`; });
      const step = Math.max(1, Math.ceil(days.length / Math.max(1, Math.floor(iw / 44))));
      days.forEach((day, i) => {
        const x = pad.l + (i + 0.5) * (iw / days.length) - bw / 2; let acc = 0;
        groups.forEach((g) => { const n = by[day][g] || 0; if (!n) return; const y1 = y(acc + n); const h = Math.max(1, y(acc) - y1 - (acc ? 2 : 0));
          svg += `<rect x="${x}" y="${y1}" width="${bw}" height="${h}" rx="2" fill="${GROUP_META[g].color}" data-tip="${day.split('-').reverse().join('/')} · ${GROUP_META[g].name}: ${n}\nTổng ngày: ${tot[i]}"/>`; acc += n; });
        if (i % step === 0) svg += `<text x="${x + bw / 2}" y="${H - 6}" font-size="10" text-anchor="middle" style="fill:var(--mute)">${day.slice(8)}/${day.slice(5, 7)}</text>`;
      });
      host.innerHTML = `<div class="legend">${groups.map((g) => `<span><i class="dot" style="background:${GROUP_META[g].color}"></i>${GROUP_META[g].name}</span>`).join('')}</div>` + svg + `</svg>`;
    }

    const aaBadge = (ticketId) => {
      const s = aaStatus(String(ticketId)); if (!s) return '';
      const m = AA_META[s.res.status] || AA_META.queued;
      const rp = s.reply ? (s.reply.state === 'sent' ? ' · 💬' : s.reply.state === 'error' ? ' · 💬❌' : ' · 💬…') : '';
      const ft = s.res.failToday; // đã đi chuyến hôm nay & thất bại (chỉ khi log thất bại mới nhất là hôm nay)
      const warn = ft && new Date(ft.at).toDateString() === new Date().toDateString() ? ` <span class="ghnd-badge aa-err" data-tip="${esc(failTodayText(ft))}">⚠️ TB hôm nay</span>` : '';
      return `<span class="ghnd-badge ${m.cls}" data-tip="${esc(s.res.msg || '')}">${m.icon} ${m.label}${rp}</span>${warn}`;
    };
    const COLS = [['number', 'Mã phiếu'], ['_groupName', 'Loại phiếu'], ['_type', 'Loại YC / Phạt'], ['_orderCode', 'Mã đơn'], ['_reason', 'Lý do / Yêu cầu'],
      ['_wh', 'BC xử lý'], ['_stateName', 'Trạng thái'], ['priority_id', 'Ưu tiên'], ['_deadlineTs', 'Hạn xử lý'], ['penalty_amount', 'Tiền phạt'],
      ['_owner', 'Người xử lý'], ['_createdTs', 'Tạo lúc'], ['_aa', 'Tự gán']];
    const REQ_LABEL = { ly_do_hoi_giao_lay_tra: 'Lý do hối', ly_do_khieu_nai: 'Khiếu nại', ly_do_yeu_cau_khac: 'YC khác', ly_do_thay_doi_thong_tin: 'Đổi thông tin',
      ly_do_tu_van: 'Tư vấn', nguyen_nhan_khieu_nai: 'Nguyên nhân KN', violation_detail: 'Vi phạm', violation_details_system: 'Vi phạm (HT)', operation_issue: 'Vận hành', other_issue: 'Khác' };
    /** Thông tin yêu cầu của phiếu: tiêu đề + nhãn lý do + nội dung khách/CS + ghi chú + nguồn */
    function reqCell(r) {
      const tags = Object.keys(REQ_LABEL).filter((k) => r[k] && String(r[k]).trim()).map((k) => `<span class="rq">${REQ_LABEL[k]}: ${esc(r[k])}</span>`).join('');
      const text = String(r.reason || '').replace(/\s+/g, ' ').trim(); const note = String(r.note || '').replace(/\s+/g, ' ').trim();
      const tip = [r.title, ...Object.keys(REQ_LABEL).filter((k) => r[k]).map((k) => `${REQ_LABEL[k]}: ${r[k]}`), text && `Yêu cầu: ${text}`, note && `Ghi chú: ${note}`, r.source && `Nguồn: ${r.source}`].filter(Boolean).join('\n');
      return `<div class="req" data-tip="${esc(tip)}"><b>${esc(r.title)}</b>${tags ? `<div class="rqs">${tags}</div>` : ''}` +
        (text ? `<div class="clamp3">💬 ${esc(text)}</div>` : '') + (note ? `<div class="clamp1 muted">📝 ${esc(note)}</div>` : '') +
        (r.source ? `<div class="muted" style="font-size:11px">Nguồn: ${esc(r.source)}</div>` : '') + `</div>`;
    }
    /** Ô mã đơn: mã đầu + số đơn còn lại; phiếu có đền bù hiện tiền */
    function orderCell(r) {
      const os = r._orders || []; if (!os.length) return '—';
      const dmg = os.reduce((a, o) => a + (+o.damage_value || 0), 0);
      return `<span data-tip="${esc(os.map((o) => o.order_code + (o.damage_value ? ' – đền bù ' + money(o.damage_value) : '')).join('\n'))}">${esc(os[0].order_code)}${os.length > 1 ? ` <small class="muted">+${os.length - 1}</small>` : ''}</span>` +
        (dmg ? `<br><small class="muted">Đền bù ${money(dmg)}</small>` : '');
    }
    function table(d) {
      const { key, dir } = S.sort;
      const sorted = [...d].sort((a, b) => { const x = a[key], y = b[key]; return (x > y ? 1 : x < y ? -1 : 0) * dir; });
      const rows = sorted.slice(S.page * S.pageSize, (S.page + 1) * S.pageSize);
      return `<table><thead><tr>${COLS.map(([k, l]) => `<th data-sort="${k}">${l}${key === k ? (dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead><tbody>` + rows.map((r) => {
        const st = r._state; const g = GROUP_META[r._group] || { color: '#999' };
        const slaCls = r._sla === 'overdue' ? 'sla-overdue' : r._sla === 'soon' ? 'sla-soon' : '';
        return `<tr data-id="${r.id}"><td><span class="num">${esc(r.number)}</span></td>
          <td><span class="dot" style="background:${g.color}"></span> ${esc(r._groupName)}</td><td>${esc(r._type)}</td><td>${orderCell(r)}</td>
          <td>${reqCell(r)}</td>
          <td>${esc(r._wh)}</td><td><span class="ghnd-badge" style="background:${st.background || '#f3f3f3'};color:${st.color || '#555'}">${esc(r._stateName)}</span></td>
          <td>${PRIORITY[r.priority_id] || '—'}</td>
          <td class="${slaCls}">${isFinite(r._deadlineTs) ? fmtDT(r._deadlineTs) + (r._closed ? '' : `<br><small>${SLA_META[r._sla].icon} ${remain(r._deadlineTs)}</small>`) : '—'}</td>
          <td>${money(r.penalty_amount)}</td><td>${esc(r._owner)}</td><td>${fmtDT(r.created_at)}</td><td>${aaBadge(r.id)}</td></tr>`;
      }).join('') + `</tbody></table>`;
    }
    function pager(d) { return `<div class="pg"><span class="muted">Trang ${S.page + 1}/${Math.max(1, Math.ceil(d.length / S.pageSize))}</span><button data-pg="-1">‹</button><button data-pg="1">›</button></div>`; }
    function bindBody(d) {
      const body = $('ghnd-body'); const side = $('ghnd-side');
      side.querySelectorAll('[data-group]').forEach((el) => (el.onclick = () => { S.view = 'main'; toggleCross('group', el.dataset.group); }));
      side.querySelectorAll('[data-view]').forEach((el) => (el.onclick = () => { S.view = S.view === 'penalty' ? 'main' : 'penalty'; S.page = 0; render(); $('ghnd').scrollTop = 0; }));
      side.querySelectorAll('[data-groupclear]').forEach((el) => (el.onclick = () => { S.view = 'main'; S.cross.group.clear(); $('f-group').value = ''; S.server.group = ''; saveFilters(); S.page = 0; render(); }));
      side.querySelectorAll('[data-sidetoggle]').forEach((el) => (el.onclick = (e) => { e.stopPropagation(); toggleSide(); render(); }));
      body.querySelectorAll('[data-cross]').forEach((el) => (el.onclick = () => toggleCross(el.dataset.cross, el.dataset.v)));
      body.querySelectorAll('[data-kpi]').forEach((el) => (el.onclick = () => toggleCross('sla', el.dataset.kpi)));
      body.querySelectorAll('th[data-sort]').forEach((el) => (el.onclick = () => { const k = el.dataset.sort; S.sort = { key: k, dir: S.sort.key === k ? -S.sort.dir : 1 }; render(); }));
      body.querySelectorAll('[data-pg]').forEach((el) => (el.onclick = () => { S.page = Math.min(Math.ceil(d.length / S.pageSize) - 1, Math.max(0, S.page + +el.dataset.pg)); render(); }));
      body.querySelectorAll('tbody tr[data-id]').forEach((el) => (el.onclick = () => openDetail(+el.dataset.id)));
      const q = $('ghnd-q'); let t;
      q.oninput = () => { clearTimeout(t); t = setTimeout(() => { S.q = q.value; S.page = 0; render(); const n = $('ghnd-q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 300); };
    }
    // Chỉ vẽ lại cột "Tự gán" khi kết quả thay đổi (không mất vị trí cuộn)
    function refreshAaCells() {
      if (!isOpen()) return;
      document.querySelectorAll('#ghnd-tablewrap tbody tr[data-id]').forEach((tr) => { const td = tr.lastElementChild; if (td) td.innerHTML = aaBadge(tr.dataset.id); }); // chỉ bảng danh sách phiếu
    }

    // ------------------------------------------------------------------
    // B11. CHI TIẾT PHIẾU + KHUNG PHẢN HỒI + GÁN CHUYẾN THỦ CÔNG
    // ------------------------------------------------------------------
    let currentTicket = null;
    async function openDetail(id) {
      const dr = $('ghnd-drawer'); dr.style.display = 'flex'; currentTicket = null;
      dr.innerHTML = `<div class="dh"><b>Đang tải phiếu…</b><span style="flex:1"></span><button id="ghnd-dclose">✕</button></div>`;
      $('ghnd-dclose').onclick = () => (dr.style.display = 'none');
      try {
        const [t, arts] = await Promise.all([api('ticket/detail', { method: 'POST', body: { id } }), api('article/list?ticket_id=' + id)]);
        currentTicket = t;
        const r = enrich(Object.assign({}, t)); const st = r._state; const images = [];
        const kv = (k, v) => (v || v === 0 ? `<div>${k}</div><div>${v}</div>` : '');
        const reasons = REASON_FIELDS.filter((k) => t[k]).map((k) => kv(k.replace(/_/g, ' '), esc(t[k]))).join('');
        const orders = (t.list_orders || []).map((o) => `${esc(o.order_code)} — đền bù <b>${money(o.damage_value)}</b>${o.is_arrears ? ' (truy thu)' : ''}`).join('<br>');
        const childs = (t.child_tickets || []).map((c) => `<tr><td>${esc(c.ticket_number)}</td><td>${esc(c.department_name)}</td><td>${esc((S.meta.states[c.state_id] || {}).name || c.state_id)}</td><td>${money(c.arrears_cost)}</td></tr>`).join('');
        const artHtml = (arts || []).slice().sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).map((a) => {
          const atts = (a.attachment || []).map((f) => {
            if (/^image\//.test(f.content_type || '') || /\.(jpe?g|png|gif|webp)$/i.test(f.filename || '')) { images.push(f.url); return `<img src="${esc(f.url)}" data-img="${images.length - 1}" loading="lazy" title="${esc(f.filename)}">`; }
            return `<a href="${esc(f.url)}" target="_blank" rel="noopener">📎 ${esc(f.filename)}</a>`;
          }).join('');
          return `<div class="art${a.internal ? ' int' : ''}"><div class="ah"><span>${esc(a.from)}${a.internal ? ' · 🔒 nội bộ' : ''}${a.is_customer ? ' · 👤 khách hàng' : ''}</span><span>${fmtDT(a.created_at)}</span></div>
            <div>${a.content_type === 'text/html' ? sanitize(a.body) : esc(a.body).replace(/\n/g, '<br>')}</div>${atts ? `<div class="thumbs">${atts}</div>` : ''}</div>`;
        }).join('');
        const isParentIncident = t.group_id === 5 && t.is_parent && (t.child_tickets || []).length;
        const canAssign = validOrder(t.order_code);
        // Mã đơn để tra thông tin: order_code (CSKH) hoặc các đơn trong "Đơn & đền bù" (sự cố, phạt…)
        const allCodes = ticketOrders(t).map((o) => o.order_code.toUpperCase()).filter(validOrder);
        const infoCodes = allCodes.slice(0, 3); const moreCodes = Math.max(0, allCodes.length - 3);

        dr.innerHTML = `
          <div class="dh"><b class="num" style="font-size:15px">${esc(t.number)}</b>
            <span class="ghnd-badge" style="background:${st.background || '#f3f3f3'};color:${st.color || '#555'}">${esc(r._stateName)}</span>
            <span class="ghnd-badge" style="background:#f3f3f3"><span class="dot" style="background:${(GROUP_META[t.group_id] || {}).color}"></span> ${esc(r._groupName)}</span>
            <span style="flex:1"></span>
            <button id="ghnd-copy">📋 Copy mã</button>
            <a href="${DETAIL_URL(t.id)}" target="_blank" rel="noopener"><button>↗ Mở trên hệ thống</button></a>
            <button id="ghnd-dclose">✕</button></div>
          <div class="db" id="ghnd-dbody">
            <div style="font-size:15px;font-weight:600;margin-bottom:8px">${esc(t.title)}</div>
            <div class="kv">
              ${kv('Loại YC / phạt', esc(r._type))}${kv('Mã đơn hàng', esc(t.order_code))}${kv('Bưu cục xử lý', esc(r._wh))}${kv('Người xử lý', esc(r._owner))}${kv('Độ ưu tiên', PRIORITY[t.priority_id])}
              ${kv('Hạn xử lý', isFinite(r._deadlineTs) ? `${fmtDT(r._deadlineTs)} <span class="${r._sla === 'overdue' ? 'sla-overdue' : r._sla === 'soon' ? 'sla-soon' : ''}">${r._closed ? '' : SLA_META[r._sla].icon + ' ' + remain(r._deadlineTs)}</span>` : '')}
              ${kv('Nguồn', esc(t.source))}
              ${kv('Tạo lúc', fmtDT(t.created_at) + (t.created_by_employee ? ' · ' + esc(t.created_by_employee.full_name) : ''))}
              ${kv('Cập nhật', fmtDT(t.updated_at) + (t.updated_by_employee ? ' · ' + esc(t.updated_by_employee.full_name) : ''))}
              ${t.penalty_amount ? kv('Tiền phạt', `<b>${money(t.penalty_amount)}</b> · miễn ${money(t.exempted_amount)}`) : ''}
              ${t.appeal_count ? kv('Giải trình', `${t.appeal_count}/${t.max_appeal_count} lần`) : ''}
              ${kv('Shop / Client', t.shopid ? `${t.shopid} / ${t.clientid}` : '')}
              ${kv('Chuyến / Tài xế', t.partner_trip_code ? `${esc(t.partner_trip_code)} · ${esc(t.license_plate)} · ${esc(t.driver_number)}` : '')}
              ${orders ? kv('Đơn & đền bù', orders) : ''}${reasons}${kv('Nội dung KH', esc(t.reason))}${kv('Ghi chú', esc(t.note))}${kv('Kết luận', esc(t.conclusion_description))}
            </div>
            ${infoCodes.map((c, i) => `<div id="ghnd-order-${i}" class="aabox ghnd-orderbox" style="background:#fff;border-color:#e7e7e7"><b>📦 Thông tin đơn ${esc(c)}</b> <span class="muted">đang tải…</span></div>`).join('')}
            ${moreCodes ? `<div class="muted" style="margin:-4px 0 8px">Còn ${moreCodes} đơn khác trong "Đơn & đền bù".</div>` : ''}
            ${canAssign ? `<div class="aabox"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>🚚 Gán chuyến Lastmile</b> <span id="ghnd-aastate">${aaBadge(t.id) || '<span class="muted">Chưa gán</span>'}</span>
              <span style="flex:1"></span><button id="ghnd-aanow">${aaStatus(String(t.id)) ? '↻ Gán lại' : '🚚 Gán chuyến ngay'}</button></div>
              <div class="muted" id="ghnd-aamsg" style="margin-top:4px">${esc((aaStatus(String(t.id)) || { res: {} }).res.msg || 'Tự gán vào chuyến đang chạy của NV từng xử lý đơn tại kho; không có thì hỏi anh chọn chuyến. Cần tab nhanh.ghn.vn đang mở.')}</div>
              <div id="ghnd-aapick"></div></div>` : ''}
            ${childs ? `<h4>Tiến trình theo bưu cục (${t.child_tickets.length})</h4><table><thead><tr><th>Phiếu con</th><th>Bộ phận</th><th>Trạng thái</th><th>Truy thu</th></tr></thead><tbody>${childs}</tbody></table>` : ''}
            <h4>Trao đổi (${(arts || []).length}) · Ảnh (${images.length})</h4>${artHtml || '<div class="muted">Chưa có trao đổi</div>'}
          </div>
          <div class="composer">
            ${isParentIncident ? `<div class="childs"><span class="muted">Gửi tới BC:</span>${t.child_tickets.map((c) => `<label><input type="checkbox" class="ghnd-child" value="${c.ticket_id}"> ${esc(c.department_name)}</label>`).join('')}</div>` : ''}
            <textarea id="ghnd-rbody" placeholder="Nhập phản hồi… (Ctrl+Enter để gửi)"></textarea>
            <div class="row">
              <input type="file" id="ghnd-rfile" multiple accept="image/*,.pdf,.xls,.xlsx,.doc,.docx">
              <label><input type="checkbox" id="ghnd-rint"> 🔒 Ghi chú nội bộ</label>
              <span class="muted" id="ghnd-rmsg"></span><span style="flex:1"></span>
              <button class="pri" id="ghnd-rsend">➤ Gửi phản hồi</button>
            </div>
          </div>`;
        $('ghnd-dclose').onclick = () => (dr.style.display = 'none');
        $('ghnd-copy').onclick = () => navigator.clipboard && navigator.clipboard.writeText(t.number);
        dr.querySelectorAll('[data-img]').forEach((img) => (img.onclick = () => lightbox(images, +img.dataset.img)));
        $('ghnd-rsend').onclick = () => submitReply(t);
        $('ghnd-rbody').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submitReply(t); });
        {
          const hint = [t.warehouse_name && t.warehouse_name.value].filter((x) => /^\d+$/.test(String(x || '')));
          infoCodes.forEach((code, i) => showOrderInfo($('ghnd-order-' + i), code, hint));
        }
        if (canAssign) refreshDrawerAa();
        if (canAssign) $('ghnd-aanow').onclick = () => {
          if (!confirm(`Gán đơn ${t.order_code} (phiếu ${t.number}) vào chuyến Lastmile?\nThao tác ghi thật lên hệ thống.`)) return;
          enqueue(t, true); refreshDrawerAa();
          if (!lmConnected()) toast('⚠️ Chưa kết nối Lastmile – mở tab nhanh.ghn.vn để worker xử lý');
        };
      } catch (e) {
        const b = dr.querySelector('.dh b'); if (b) b.textContent = '❌ ' + e.message;
      }
    }
    /**
     * Chuyến của BC trong ngày (ON_TRIP + chờ xuất kho có tài xế). Cache theo ngày, làm mới khi cũ > 2 phút hoặc bấm ↻.
     * So với các chuyến đã thấy trong ngày -> đánh dấu 🆕 chuyến mới, liệt kê chuyến đã kết thúc / mất.
     */
    const tripLoading = {};
    async function loadHubTrips(hub, force) {
      const all = store.get(K.TRIPS, {}); const day = ymd(new Date());
      let c = all[hub]; if (!c || c.day !== day) c = { day, at: 0, trips: [], seen: [], gone: [], newCodes: [] };
      if (!force && Date.now() - c.at < 2 * 60e3) return c;
      if (tripLoading[hub]) return tripLoading[hub];
      tripLoading[hub] = (async () => {
        const r = await rpcCall({ op: 'trips', hub }, 40000);
        const list = r.ok && r.data && Array.isArray(r.data.trips) ? r.data.trips : null;
        if (!list) { c.err = (r && r.err) || 'tab nhanh.ghn.vn chưa cập nhật bản mới – F5 tab đó'; return c; }
        r.data.trips = list;
        const codes = list.map((t) => t.tripCode);
        const prev = c.trips.map((t) => t.tripCode);
        c.newCodes = c.seen.length ? codes.filter((x) => !c.seen.includes(x)) : [];
        c.gone = [...new Set([...(c.gone || []).filter((x) => !codes.includes(x)), ...prev.filter((x) => !codes.includes(x))])];
        c.seen = [...new Set([...c.seen, ...codes])]; c.trips = r.data.trips; c.at = Date.now(); c.err = '';
        const a2 = store.get(K.TRIPS, {}); a2[hub] = c; Object.keys(a2).forEach((k) => { if (a2[k].day !== day) delete a2[k]; }); store.set(K.TRIPS, a2);
        return c;
      })().finally(() => { delete tripLoading[hub]; });
      return tripLoading[hub];
    }
    function hubOfTicket(t) { const v = t && t.warehouse_name && t.warehouse_name.value; return /^\d+$/.test(String(v || '')) ? String(v) : ''; }
    async function drawHubTrips(force) {
      const t = currentTicket; const pk = $('ghnd-aapick'); if (!t || !pk) return;
      const hub = hubOfTicket(t); if (!hub) { pk.innerHTML = '<div class="muted">Phiếu không có mã BC để lấy chuyến</div>'; return; }
      const s = aaStatus(String(t.id)); const res = (s && s.res) || {};
      const paint = (c) => {
        if (!$('ghnd-aapick') || !currentTicket || String(currentTicket.id) !== String(t.id)) return;
        const hm = (x) => (x ? new Date(x).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '');
        pk.innerHTML = `<div style="display:flex;gap:8px;align-items:center;margin-top:8px"><b>Chuyến của BC ${esc(hub)}</b>
            <span class="muted">${c.at ? `${c.trips.length} chuyến · cập nhật ${hm(c.at)}` : 'đang tải…'}${c.err ? ' · <span class="sla-overdue">❌ ' + esc(c.err) + '</span>' : ''}</span>
            <button id="ghnd-trref" title="Tải lại danh sách chuyến">↻</button></div>` +
          (c.trips.length ? tripPicker(t.id, { trips: c.trips, hist: res.hist || [], pttt: res.pttt || ptttForHub(hub), newCodes: c.newCodes }) : (c.at ? '<div class="muted">BC chưa có chuyến đang chạy / chờ xuất kho</div>' : '')) +
          (c.gone && c.gone.length ? `<div class="muted" style="margin-top:4px">Đã kết thúc / không còn trong ngày: ${c.gone.map(esc).join(', ')}</div>` : '');
        bindPickers(pk); const rb = $('ghnd-trref'); if (rb) rb.onclick = () => drawHubTrips(true).catch(() => {});
      };
      const all = store.get(K.TRIPS, {}); const cached = all[hub] && all[hub].day === ymd(new Date()) ? all[hub] : { trips: [], at: 0 };
      paint(cached); // hiện ngay bản đã lưu trong ngày
      paint(await loadHubTrips(hub, force));
    }
    const ptttForHub = (hub) => { const m = parsePttt(cfg().pttt); return m[String(hub)] || m['*'] || ''; };
    function refreshDrawerAa() {
      if (!currentTicket || !$('ghnd-aastate')) return;
      const s = aaStatus(String(currentTicket.id));
      $('ghnd-aastate').innerHTML = aaBadge(currentTicket.id) || '<span class="muted">Chưa gán</span>';
      if (s) { $('ghnd-aamsg').textContent = (s.res.msg || '') + (s.reply ? ` · Phản hồi: ${s.reply.state === 'sent' ? 'đã gửi' : s.reply.state === 'error' ? 'lỗi – ' + s.reply.msg : 'đang gửi'}` : ''); $('ghnd-aanow').textContent = '↻ Gán lại'; }
      drawHubTrips(false).catch(() => {}); // luôn hiện chuyến của BC (cache trong ngày)
    }

    async function submitReply(t) {
      const text = $('ghnd-rbody').value.trim(); const files = [...($('ghnd-rfile').files || [])];
      if (!text && !files.length) return toast('Nhập nội dung hoặc chọn tệp đính kèm');
      let ids = [t.id];
      if (t.group_id === 5 && t.is_parent && (t.child_tickets || []).length) {
        ids = [...document.querySelectorAll('.ghnd-child:checked')].map((c) => +c.value);
        if (!ids.length) return toast('Vui lòng chọn bưu cục để phản hồi');
      }
      const internal = $('ghnd-rint').checked;
      const toChild = t.group_id === 5 && t.is_parent && ids[0] !== t.id; // phiếu Sự cố cha -> gửi vào phiếu con của BC
      const action = t.group_id === 5 && !t.is_parent ? 'explanation' : '';
      const btn = $('ghnd-rsend'); const msg = $('ghnd-rmsg'); btn.disabled = true;
      try {
        const tok = files.length ? await uploadFiles(files, (s) => (msg.textContent = s)) : undefined;
        msg.textContent = 'Đang gửi…';
        if (toChild) {
          // Phiếu con Sự cố ở trạng thái chờ giải trình: hệ thống chỉ nhận phản hồi dạng giải trình (action "explanation").
          // Ghi chú nội bộ không phải giải trình -> gửi action rỗng. Lỗi "Sai thông tin đầu vào" thì thử kiểu còn lại 1 lần.
          const names = Object.fromEntries((t.child_tickets || []).map((c) => [String(c.ticket_id), c.department_name]));
          const fails = [];
          for (const id of ids) {
            const tries = internal ? [''] : ['explanation', ''];
            let ok = false; let lastErr = '';
            for (const act of tries) {
              try { await sendArticle({ ticketIds: [id], html: textToHtml(text), internal, tokenAttachment: tok, action: act }); ok = true; break; }
              catch (e) { lastErr = e.message; if (!/Sai thông tin đầu vào|invalid|validate/i.test(lastErr)) break; }
            }
            if (!ok) fails.push(`${names[String(id)] || id}: ${lastErr}`);
          }
          if (fails.length) throw new Error(`Không gửi được tới ${fails.length}/${ids.length} BC – ${fails.join(' · ')}`);
        } else await sendArticle({ ticketIds: ids, html: textToHtml(text), internal, tokenAttachment: tok, action });
        toast('✅ Đã gửi phản hồi'); await openDetail(t.id);
        const db = $('ghnd-dbody'); if (db) db.scrollTop = db.scrollHeight;
      } catch (e) { msg.textContent = '❌ ' + e.message; btn.disabled = false; }
    }

    function lightbox(list, i) {
      const lb = $('ghnd-lb');
      const show = () => { lb.innerHTML = `<span class="nav" style="left:10px" data-n="-1">‹</span><img src="${esc(list[i])}"><span class="nav" style="right:10px" data-n="1">›</span>`; };
      show(); lb.style.display = 'flex';
      lb.onclick = (e) => { if (e.target.dataset.n) { i = (i + +e.target.dataset.n + list.length) % list.length; show(); } else lb.style.display = 'none'; };
    }

    // Nhật ký tự gán: danh sách việc + kết quả + phản hồi, sửa mẫu phản hồi
    /** Khung phải: 'log' = Nhật ký tự gán (danh sách việc); 'settings'/'gtalk' = ⚙️ Cài đặt (tự gán, Gtalk, giao diện) */
    function openAaLog(focus) {
      const mode = focus === 'settings' || focus === 'gtalk' ? 'settings' : 'log';
      namePrefetch = 0; prefetchResultNames();
      const dr = $('ghnd-drawer'); dr.style.display = 'flex'; currentTicket = null; applyTheme();
      const draw = () => {
        const c = cfg(); const jobs = Object.values(store.get(K.JOBS, {})).sort((a, b) => ((aaStatus(b.ticketId).res.status === 'choose') - (aaStatus(a.ticketId).res.status === 'choose')) || b.enqueuedAt - a.enqueuedAt).slice(0, 300);
        const cnt = {}; jobs.forEach((j) => { const s = aaStatus(j.ticketId); cnt[s.res.status] = (cnt[s.res.status] || 0) + 1; });
        const ui = uiCfg();
        dr.innerHTML = `<div class="dh">${mode === 'settings' ? '<b>⚙️ Cài đặt</b><span class="muted">tự gán chuyến · Gtalk · giao diện</span>'
          : `<b>📒 Nhật ký tự gán chuyến</b><span class="muted">${Object.entries(cnt).map(([k, v]) => `${(AA_META[k] || {}).label || k}: ${v}`).join(' · ')}</span>`}
          <span style="flex:1"></span>${mode === 'settings' ? '<button id="ghnd-golog">📒 Nhật ký gán</button>' : '<button id="ghnd-goset">⚙️ Cài đặt</button>'}<button id="ghnd-dclose">✕</button></div>
          <div class="db">
            ${mode === 'settings' ? `<div class="aabox"><b>🎨 Giao diện</b>
              <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:6px;align-items:center">
                <label>Chế độ màu <select id="ghnd-uitheme"><option value="auto"${ui.theme === 'auto' ? ' selected' : ''}>Tự động theo giờ (tối 18:00–06:00)</option><option value="light"${ui.theme === 'light' ? ' selected' : ''}>Luôn sáng</option><option value="dark"${ui.theme === 'dark' ? ' selected' : ''}>Luôn tối</option></select></label>
                <label>Tự làm mới dữ liệu <select id="ghnd-uiauto">${[['0', 'Tắt'], ['1', '1 phút'], ['5', '5 phút'], ['15', '15 phút'], ['30', '30 phút']].map(([v, l]) => `<option value="${v}"${($('ghnd-auto') || {}).value === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
                <label><input type="checkbox" id="ghnd-uiside"${ui.side === 'closed' ? ' checked' : ''}> Thu gọn thanh loại phiếu</label></div></div>
            <div class="aabox"><b>🤖 Tự gán chuyến</b> · ${c.enabled ? `🟢 Đang bật từ ${new Date(c.enabledAt).toLocaleString('vi-VN')}` : '⚪ Đang tắt'} · ${{ ok: '🟢 Lastmile đã kết nối', expired: '🔴 Lastmile: token/chữ ký hết hạn', notab: '🟡 Chưa mở tab nhanh.ghn.vn', loading: '🟡 Đang nạp chữ ký Lastmile', old: '🟡 Tab nhanh chạy bản cũ – F5' }[lmState()]} · ${{ ok: '🟢 Token tra cứu còn hạn', saved: '🟢 Đã lưu token tra cứu', expired: '🔴 Token tra cứu hết hạn', none: '🟡 Chưa có token tra cứu' }[tlState()]}
              <div style="margin-top:6px"><label><input type="checkbox" id="ghnd-cfgreply" ${c.reply ? 'checked' : ''}> Tự gửi phản hồi lên phiếu sau khi gán thành công</label></div>
              <div style="margin-top:4px"><label><input type="checkbox" id="ghnd-cfgdry" ${c.dryRun ? 'checked' : ''}> 🧪 Chế độ mô phỏng – chỉ tra cứu & báo "sẽ gán vào chuyến…", không ghi, không phản hồi</label></div>
              <div style="margin-top:6px">👷 ID NV PTTT <span class="muted">– dùng khi đơn không có log NV cũ tại kho: tìm chuyến đang chạy của NV này để gán</span>
                <input id="ghnd-cfgpttt" style="width:100%;margin-top:4px" value="${esc(c.pttt || '')}" placeholder="3001234  (mọi BC)   hoặc   20626000:3001234, 21143000:3005678  (theo BC)" autocomplete="off">
                <div id="ghnd-cfgptttinfo" class="muted" style="margin-top:2px">${ptttInfo(c.pttt)}</div></div>
              <div style="margin-top:6px">🏗️ Kho Giao Hàng Nặng <span class="muted">– mã kho, cách nhau dấu phẩy (dùng cho bảng Phiếu bị phạt: cut-off 09:00, Hối trả không áp dụng). Kho có chữ "nặng" trong tên tự nhận.</span>
                <input id="ghnd-cfgheavy" style="width:100%;margin-top:4px" value="${esc(c.heavyWh || '')}" placeholder="vd: 21234000, 22345000" autocomplete="off"></div>
              <div style="margin-top:6px">Mẫu phản hồi <span class="muted">({order} {trip} {loai} {driver})</span><textarea id="ghnd-cfgtpl" style="width:100%;min-height:54px;margin-top:4px;border:1px solid #d5d5d5;border-radius:6px;padding:6px;font:inherit">${esc(c.template)}</textarea></div>
              <button id="ghnd-cfgsave" style="margin-top:6px">💾 Lưu cấu hình</button></div>
            <div class="aabox" id="ghnd-gtbox"><b>💬 Gtalk</b> <span class="muted">· qua Web App Apps Script – OA ID/token chỉ nằm trong dự án Apps Script</span>
              <div style="display:grid;grid-template-columns:130px 1fr;gap:6px 10px;margin-top:6px;align-items:center">
                <span>URL Web App</span><input id="ghnd-gturl" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(gtCfg().webAppUrl)}" autocomplete="off">
                <span>Khoá API</span><input id="ghnd-gtkey" type="password" placeholder="dán khoá in ra khi chạy gtSetupDashboard" value="${esc(gtCfg().apiKey || '')}" autocomplete="off">
                <span>Mã NV nhận tin</span><div style="display:flex;gap:6px"><input id="ghnd-gtemp" style="width:120px" value="${esc(gtCfg().recipient)}" placeholder="vd 3006685"><button id="ghnd-gtlook">🔎 Lấy ID chat</button></div>
                <span>ID chat riêng</span><div style="display:flex;gap:6px"><input id="ghnd-gtchat" style="width:220px" placeholder="(tự điền nếu Gtalk trả về)"><button id="ghnd-gtsetchat">💾 Lưu ID chat</button></div></div>
              <div id="ghnd-gtinfo" class="muted" style="margin-top:4px">${(() => { const me = store.get(K.GTME, null); return me ? ((me.userId || me.chatId) ? `Người nhận: <b>${esc(me.displayName)}</b> (mã NV ${esc(me.empCode)}) ${me.userId ? '· userId ' + esc(me.userId) + ' ' : ''}· ${me.chatId ? 'ID chat riêng ' + esc(me.chatId) : 'chưa có ID chat riêng'}${me.sheetUrl ? ` · <a href="${esc(me.sheetUrl)}" target="_blank" rel="noopener">mở Sheet</a>` : ''}` : `❌ ${esc(me.err || '')}`) : ''; })()}</div>
              <div style="margin-top:6px"><label><input type="checkbox" id="ghnd-gtas" ${gtCfg().onAssign ? 'checked' : ''}> Gửi tin khi gán chuyến thành công</label></div>
              <div><label><input type="checkbox" id="ghnd-gttc" ${gtCfg().onTicket ? 'checked' : ''}> Gửi tin khi có phiếu mới thuộc BC của anh <span class="muted">(không cần bật Tự gán)</span></label></div>
              <div style="margin:2px 0 0 22px">Loại phiếu: ${Object.entries(GROUP_META).map(([g, m]) => `<label style="margin-right:10px"><input type="checkbox" class="ghnd-gtgrp" value="${g}" ${!(gtCfg().ticketGroups || []).length || gtCfg().ticketGroups.map(String).includes(g) ? 'checked' : ''}> ${esc(m.name)}</label>`).join('')}
                <div class="muted">${(() => { const me = store.get(K.GTME, null) || {}; const c = gtCfg(); return c.onTicket ? `Báo phiếu tạo từ ${c.onTicketAt ? new Date(c.onTicketAt).toLocaleString('vi-VN') : '(lần dò đầu: 60 phút trước)'}${me.lastPoll ? ` · lần dò gần nhất ${new Date(me.lastPoll).toLocaleTimeString('vi-VN')}: ${me.lastPollNew || 0} phiếu mới` : ''}${me.lastErr ? ` · <span class="sla-overdue">Lỗi gửi gần nhất: ${esc(me.lastErr)}</span>` : ''}` : ''; })()}</div></div>
              <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap"><button id="ghnd-gtsave">💾 Lưu</button><button id="ghnd-gtprev">👁 Xem trước tin mẫu</button><button id="ghnd-gttest">📨 Gửi thử 1 tin</button>
                <span class="muted" id="ghnd-gtmsg"></span></div>
              <pre id="ghnd-gtpre" style="display:none;white-space:pre-wrap;background:#f7f7f7;border-radius:6px;padding:8px;margin-top:6px;font:12px/1.5 system-ui"></pre></div>` : ''}
            ${mode === 'log' ? `<table><thead><tr><th>Phiếu</th><th>Mã đơn</th><th>Phát hiện</th><th>Kết quả</th><th>Chi tiết</th></tr></thead><tbody>
            ${jobs.map((j) => { const s = aaStatus(j.ticketId); return `<tr data-open="${j.ticketId}" style="cursor:pointer"><td class="num">${esc(j.number)}</td><td>${esc(j.orderCode)}</td><td>${fmtDT(j.enqueuedAt)}${j.manual ? ' · tay' : ''}</td><td>${aaBadge(j.ticketId)}</td><td>${esc(s.res.msg || '')}${s.reply && s.reply.state === 'error' ? `<br><span class="sla-overdue">Phản hồi lỗi: ${esc(s.reply.msg)}</span>` : ''}</td></tr>` +
              (s.res.status === 'choose' ? `<tr><td colspan="5" style="background:#fffaf5">${tripPicker(j.ticketId, s.res)}</td></tr>` : ''); }).join('') || '<tr><td colspan="5" class="muted">Chưa có việc nào</td></tr>'}
            </tbody></table>` : ''}</div>`;
        $('ghnd-dclose').onclick = () => { dr.style.display = 'none'; dr.__aalog = null; };
        if ($('ghnd-golog')) $('ghnd-golog').onclick = () => openAaLog('log');
        if ($('ghnd-goset')) $('ghnd-goset').onclick = () => openAaLog('settings');
        dr.querySelectorAll('[data-open]').forEach((tr) => (tr.onclick = () => { dr.__aalog = null; openDetail(+tr.dataset.open); }));
        bindPickers(dr);
        if (mode !== 'settings') return; // phần dưới chỉ cho ⚙️ Cài đặt
        $('ghnd-uitheme').onchange = (e) => { store.set(K.UI, Object.assign(uiCfg(), { theme: e.target.value })); applyTheme(); };
        $('ghnd-uiside').onchange = (e) => { store.set(K.UI, Object.assign(uiCfg(), { side: e.target.checked ? 'closed' : 'open' })); applyTheme(); if (isOpen()) render(); };
        $('ghnd-uiauto').onchange = (e) => { const a = $('ghnd-auto'); if (a) { a.value = e.target.value; a.dispatchEvent(new Event('change')); } toast('Đã đổi tự làm mới'); };
        $('ghnd-cfgpttt').oninput = (e) => { $('ghnd-cfgptttinfo').innerHTML = ptttInfo(e.target.value); };
        $('ghnd-cfgsave').onclick = () => {
          const pttt = $('ghnd-cfgpttt').value.trim();
          if (pttt && !Object.keys(parsePttt(pttt)).length) { toast('ID NV PTTT không hợp lệ – nhập mã NV hoặc mãBC:mãNV'); return; }
          store.set(K.CFG, Object.assign(cfg(), { reply: $('ghnd-cfgreply').checked, dryRun: $('ghnd-cfgdry').checked, pttt, heavyWh: $('ghnd-cfgheavy').value.trim(), template: $('ghnd-cfgtpl').value.trim() || DEFAULT_TEMPLATE }));
          toast('Đã lưu cấu hình'); updateAaChip();
        };
        const gtSave = () => {
          const old = gtCfg(); const on = $('ghnd-gttc').checked;
          const grp = [...dr.querySelectorAll('.ghnd-gtgrp')].filter((x) => x.checked).map((x) => +x.value);
          store.set(K.GTC, Object.assign(old, { webAppUrl: $('ghnd-gturl').value.trim(), apiKey: $('ghnd-gtkey').value.trim(), recipient: $('ghnd-gtemp').value.trim(), onAssign: $('ghnd-gtas').checked, onTicket: on,
            ticketGroups: grp.length === Object.keys(GROUP_META).length ? [] : grp,
            onTicketAt: on ? (old.onTicket && old.onTicketAt ? old.onTicketAt : Date.now() - 60 * 60e3) : 0 })); // vừa bật -> báo cả phiếu 60 phút gần nhất
          if (on) setTimeout(() => gtPollTickets().catch(() => {}), 500);
        };
        const showMe = (me) => { $('ghnd-gtinfo').innerHTML = me && (me.userId || me.chatId) ? `Người nhận: <b>${esc(me.displayName)}</b> (mã NV ${esc(me.empCode)}) ${me.userId ? '· userId ' + esc(me.userId) + ' ' : ''}· ${me.chatId ? '✅ ID chat riêng ' + esc(me.chatId) : '⚠️ chưa có ID chat riêng'}${me.sheetUrl ? ` · <a href="${esc(me.sheetUrl)}" target="_blank" rel="noopener">mở Sheet</a>` : ''}` : `❌ ${esc((me && me.err) || 'Không kết nối được')}`; if (me && me.chatId) $('ghnd-gtchat').value = me.chatId; };
        $('ghnd-gtsave').onclick = () => { gtSave(); toast('Đã lưu cấu hình Gtalk'); updateGtChip(); };
        // Nhập mã NV -> bấm lệnh -> gọi web app ra userId + ID chat riêng (chỉ đọc)
        $('ghnd-gtlook').onclick = async () => {
          gtSave(); store.set(K.GTU, {}); $('ghnd-gtinfo').textContent = 'Đang tra…';
          showMe(await gtResolveMe().catch((e) => ({ err: e.message })));
        };
        $('ghnd-gtsetchat').onclick = async () => {
          gtSave(); const code = $('ghnd-gtemp').value.trim(); const id = $('ghnd-gtchat').value.trim();
          try { await gtCall('setChat', { empCode: code, chatId: id }); store.set(K.GTU, {}); showMe(await gtResolveMe()); toast('Đã lưu ID chat riêng vào Sheet'); }
          catch (e) { $('ghnd-gtinfo').textContent = '❌ ' + e.message; }
        };
        // Xem trước: dựng tin mẫu từ việc gán gần nhất / dữ liệu mẫu, KHÔNG gửi
        $('ghnd-gtprev').onclick = () => {
          const jobs = store.get(K.JOBS, {}); const res = store.get(K.RESULTS, {});
          const lastJ = Object.values(jobs).filter((j) => res[j.ticketId] && ['assigned', 'simulated'].includes(res[j.ticketId].status)).sort((a, b) => b.enqueuedAt - a.enqueuedAt)[0];
          const r = lastJ ? res[lastJ.ticketId] : { orderCode: 'GRQ9QHYD', type: 'DELIVER', tripCode: '26C20626000DNJH12', driverId: '3196398', driverName: 'Nguyễn Văn A', order: { name: 'Lại Thị H.', phone: '09xxxxxxxx', address: 'Thôn Long Sơn', area: 'Tam Dương, Vĩnh Phúc', cod: 1330000 } };
          const strip = (h) => h.replace(/<[^>]+>/g, '');
          $('ghnd-gtpre').style.display = 'block';
          $('ghnd-gtpre').textContent = '— Tin gán chuyến —\n' + strip(gtAssignMsg(lastJ || { number: '691004849562' }, r)) +
            '\n\n— Tin phiếu mới —\n' + strip(gtTicketMsg({ id: 0, number: '691004849562', group_id: 3, order_code: 'GYEW4DNF', warehouse_name: { label: '10010000 - Bưu cục A' }, ly_do_hoi_giao_lay_tra: 'Hối lấy', reason: 'Khách hối lấy hàng ca sáng chưa có shipper đến lấy' }, { to_address: '…', to_area: '…' }, { name: 'Shop Mẫu', phone: '09xxxxxxxx', address: 'Số 1 Đường A, Phường B, Tỉnh C', shop: 'Shop Mẫu' }));
        };
        $('ghnd-gttest').onclick = async () => {
          gtSave(); const me = store.get(K.GTME, {});
          if (!confirm(`Gửi 1 tin thử về chat riêng của mã NV ${gtCfg().recipient}${me.chatId ? ' (ID ' + me.chatId + ')' : ''}?`)) return;
          try { const r = await gtSend(`[TEST] Kết nối Gtalk từ Dashboard phiếu – ${esc(me.displayName || S.meta.user || '')}`); $('ghnd-gtmsg').textContent = `✅ Đã gửi về chat riêng ${r.channelId || ''}`; }
          catch (e) { $('ghnd-gtmsg').textContent = '❌ ' + e.message; }
        };
        if (focus === 'gtalk') $('ghnd-gtbox').scrollIntoView({ block: 'center' });
      };
      dr.__aalog = draw; draw();
    }

    function exportCSV() {
      const d = filtered(); if (!d.length) return;
      const head = ['Mã phiếu', 'Loại phiếu', 'Loại YC', 'Mã đơn', 'Tiêu đề', 'Lý do', 'BC', 'Trạng thái', 'Ưu tiên', 'Hạn xử lý', 'SLA', 'Tiền phạt', 'Đã miễn', 'Người xử lý', 'Tạo lúc', 'Tự gán', 'Chi tiết gán'];
      const q = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
      const lines = d.map((r) => { const s = aaStatus(String(r.id));
        return [r.number, r._groupName, r._type, (r._orders || []).map((o) => o.order_code).join(' '), r.title, r._reason || r.reason, r._wh, r._stateName, PRIORITY[r.priority_id],
          isFinite(r._deadlineTs) ? new Date(r._deadlineTs).toLocaleString('vi-VN') : '', SLA_META[r._sla].label, r.penalty_amount, r.exempted_amount, r._owner,
          new Date(r.created_at).toLocaleString('vi-VN'), s ? (AA_META[s.res.status] || {}).label : '', s ? s.res.msg : ''].map(q).join(','); });
      const blob = new Blob(['﻿' + [head.map(q).join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `ghn-phieu_${S.server.from}_${S.server.to}.csv`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    // ------------------------------------------------------------------
    // B12. KHỞI ĐỘNG + DỊCH VỤ NỀN
    // ------------------------------------------------------------------
    if (!HEADLESS) getToken(); // lưu token noibo ngay khi mở trang
    const onAaChange = HEADLESS ? () => {} : () => { prefetchResultNames(); refreshAaCells(); refreshDrawerAa(); updateChooseChip(); const dr = $('ghnd-drawer'); if (dr && dr.__aalog && dr.style.display === 'flex') dr.__aalog(); };
    store.on(K.RESULTS, () => { onAaChange(); setTimeout(() => autoReply().catch(() => {}), 300); });
    store.on(K.REPLIES, onAaChange);
    store.on(K.JOBS, onAaChange);
    if (!HEADLESS) store.on(K.HB, updateLmChip);
    store.on(K.TL, updateTlChip);
    store.on(K.TLS, updateTlChip);
    store.on(K.GTME, updateGtChip);
    store.on(K.GTC, updateGtChip);
    store.on(K.RESULTS, () => setTimeout(() => gtNotifyAssigned().catch(() => {}), 800));
    setTimeout(() => { if (gtReady() && getToken()) gtResolveMe().catch(() => {}); }, 3000);
    store.on(K.CFG, updateAaChip);
    if (!HEADLESS) { setInterval(updateLmChip, 5000); setInterval(getToken, 5 * 60e3); }
    // giữ quyền leader ổn định -> chỉ 1 tab phát việc & phản hồi; tab nhanh chỉ tranh quyền khi có token noibo còn dùng được
    setInterval(() => { if (!HEADLESS || getToken()) isLeader(K.LEAD_NB); }, 30000);
    // Chu kỳ nền 1 phút: dò phiếu CSKH mới + tự gán + phản hồi + Gtalk.
    // Chạy ở MỌI trang noibo và cả tab nhanh.ghn.vn (không cần mở dashboard); chỉ 1 tab leader thực sự làm việc.
    let cycling = false;
    const cycle = async () => {
      if (cycling) return; cycling = true; // vòng trước chưa xong thì bỏ qua (tránh chồng lệnh)
      if ((HEADLESS && !getToken()) || !isLeader(K.LEAD_NB)) { cycling = false; return; }
      try { if (cfg().enabled) await pollNewCskh(); await autoReply(); await gtNotifyAssigned(); await gtPollTickets(); await gtRetryFailed(); S.nbErr = ''; }
      catch (e) { S.nbErr = e instanceof AuthError ? 'Token noibo hết hạn – tải lại trang ghn-ticket' : e.message; }
      store.set('ghnd.nb.hb', { ts: Date.now(), err: S.nbErr || '', where: location.host });
      updateAaChip(); cycling = false;
    };
    setInterval(cycle, POLL_MS);
    setTimeout(cycle, 5000);

    if (HEADLESS) return; // tab nhanh: không dựng giao diện dashboard
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  }
})();
