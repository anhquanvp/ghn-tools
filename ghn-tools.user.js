// ==UserScript==
// @name         GHN Tools — Miễn Phạt Check-in + Nghỉ Việc Hàng Loạt
// @namespace    https://noibo.ghn.vn/
// @version      3.2.0
// @description  Gộp 2 tool: (1) Miễn phạt check-in hàng loạt, (2) Nghỉ việc hàng loạt. Token dùng chung, bắt token từ request của trang. Nghỉ việc có địa chỉ nhận hồ sơ mặc định (lưu 1 lần).
// @author       GHN Tool
// @match        https://noibo.ghn.vn/*
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @connect      online-gateway.ghn.vn
// @run-at       document-start
// @homepageURL  https://github.com/anhquanvp/ghn-tools
// @updateURL    https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-tools.user.js
// @downloadURL  https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-tools.user.js
// ==/UserScript==

/*
 * THAY ĐỔI v3.2.0
 * - Sửa lỗi HTTP 401 khi lọc: token bắt từ request dịch vụ khác của trang không dùng được cho eForm.
 *   Nay ưu tiên token của request /eform/, gặp 401 tự thử token khác; badge chỉ "Sẵn sàng" khi API eForm trả OK.
 * - Mục 👤 Người dùng (tự nhận hoặc nhập Mã NV): chỉ tạo phiếu cho NV mà bạn nằm trong chuỗi cấp trên
 *   (trực tiếp hoặc gián tiếp, tối đa 8 cấp). NV ngoài quyền / chính mình → từ chối. Áp dụng cả 2 tool.
 * - Nghỉ việc: nút chọn Người tạo (Quản lý trực tiếp / Nhân viên, nhớ lựa chọn). Bỏ khung hướng dẫn, bỏ mẫu dữ liệu có ID.
 * - Cấu hình form lỗi → báo 1 lần, không rải lỗi lên từng NV.
 *
 * THAY ĐỔI v3.1.0
 * - Nghỉ việc: "Địa chỉ mặc định" → SỔ ĐỊA CHỈ (lưu nhiều địa chỉ, ⭐ 1 địa chỉ mặc định).
 *   Đã có địa chỉ → ẩn form, bấm "➕ Thêm địa chỉ mới" khi cần. Sửa/xoá/đặt mặc định từng địa chỉ.
 *   Sau khi lọc: chọn địa chỉ riêng cho từng NV, hoặc "Áp dụng 1 địa chỉ cho tất cả".
 *   Địa chỉ cũ (v3.0.0) tự chuyển vào sổ.
 * - Nghỉ việc: CHỈ DÁN ID (mỗi dòng 1 mã, kèm ngày tuỳ chọn) → tự lấy tên/đơn vị/chức danh/ngày vào làm.
 *   Không ghi họ tên → lấy tên hệ thống (gắn nhãn "tên từ hệ thống" để soát).
 * - Badge token rút gọn: "✅ Sẵn sàng" (chi tiết khi rê chuột).
 *
 * THAY ĐỔI v3.0.0
 * - Gộp "GHN Bulk Miễn Phạt Check-in v2.2.0" + "GHN Bulk Nghỉ Việc v1.2.0" vào 1 script.
 *   → GỠ/TẮT 2 script cũ trong Tampermonkey, chỉ giữ bản này.
 * - Token dùng chung cho 2 tool, thứ tự ưu tiên:
 *     1. Token dán thủ công
 *     2. Token BẮT TỪ REQUEST CỦA TRANG (header `token` gửi tới online-gateway.ghn.vn) — chính xác nhất
 *     3. Quét storage/cookie: ưu tiên key có chữ token/auth, decode cookie, đọc JSON lồng nhau
 *   Lỗi cũ của tool Miễn phạt: lấy UUID ĐẦU TIÊN gặp trong storage (có thể là device-id/session-id khác),
 *   cookie không decode, và ghi đè token đã phát hiện vào biến "thủ công" nên kẹt token cũ.
 * - Token đổi → tự kiểm tra lại NV (Miễn phạt) và nạp lại cấu hình form (Nghỉ việc).
 * - HTTP 401/403 → báo rõ "token hết hạn/không hợp lệ".
 * - Nghỉ việc: thêm "Địa chỉ nhận hồ sơ mặc định" (tên người nhận, SĐT, số nhà, phường, quận, tỉnh).
 *   Lưu 1 lần bằng GM_setValue (giữ qua các lần mở trình duyệt). Chỉ tự điền khi text dán vào THIẾU trường đó.
 *   Thứ tự ưu tiên: dòng riêng của NV > dòng chung đầu text > địa chỉ mặc định.
 */

(function () {
  'use strict';

  // ════════════════════════════════════════════════════════════════════════════
  // PHẦN CHUNG
  // ════════════════════════════════════════════════════════════════════════════
  const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  if (W.__GHN_TOOLS_V3__) return;           // chặn chạy 2 lần trong cùng trang
  W.__GHN_TOOLS_V3__ = true;

  const BASE      = 'https://online-gateway.ghn.vn/eform/public-api';
  const FILE_BASE = 'https://online-gateway.ghn.vn/file/public-api';
  const UUID_RE   = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const GATEWAY_RE = /online-gateway\.ghn\.vn/i;
  const TOKEN_FIELDS = ['token', 'access_token', 'accessToken', 'auth_token', 'authToken', 'x-token'];

  // ─── TOKEN ──────────────────────────────────────────────────────────────────
  // sniffedEform: token trong request tới /eform/ hoặc /file/ (đúng hệ thống tool gọi) — ưu tiên nhất
  // sniffedOther: token trong request tới dịch vụ khác của gateway — có thể KHÔNG dùng được cho eForm
  // good: token đã gọi API eForm thành công · bad: token đã bị 401/403 → bỏ qua
  const TOKEN = { manual: null, sniffedEform: null, sniffedOther: null, good: null, bad: new Set(), state: 'unknown' };
  const tokenListeners = [];
  let _lastTok = null;

  function onTokenChange(fn) { tokenListeners.push(fn); }
  function fireTokenChange() {
    const t = tok();
    if (t === _lastTok) return;
    _lastTok = t;
    tokenListeners.forEach(fn => { try { fn(t); } catch (e) { console.warn('[GHN Tools]', e); } });
  }

  // Chuẩn hoá giá trị token: decode URI, bỏ ngoặc kép, bỏ "Bearer "
  function cleanTok(v) {
    if (v == null) return '';
    let s = String(v).trim();
    try { s = decodeURIComponent(s); } catch (e) { /* giữ nguyên */ }
    return s.replace(/^"+|"+$/g, '').replace(/^Bearer\s+/i, '').trim();
  }

  // Ghi nhận token từ header request của chính trang noibo
  function onSniff(name, value, url) {
    if (!name) return;
    const n = String(name).toLowerCase();
    const isGw = url ? GATEWAY_RE.test(url) : false;
    // header `token`: nhận khi gửi tới gateway hoặc chưa rõ URL; `authorization`: chỉ nhận khi gửi tới gateway
    if (!((n === 'token' && (isGw || !url)) || (n === 'authorization' && isGw))) return;
    const v = cleanTok(value);
    if (v.length < 16) return;
    const isEform = /\/(eform|file)\//i.test(url || '');
    const slot = isEform ? 'sniffedEform' : 'sniffedOther';
    if (v !== TOKEN[slot]) {
      TOKEN[slot] = v;
      TOKEN.bad.delete(v);               // token mới từ trang → cho thử lại
      if (isEform) TOKEN.good = v;       // trang eForm đang dùng token này → coi là đúng
      fireTokenChange();
    }
  }

  function sniffHeaders(h, url) {
    if (!h) return;
    if (typeof h.forEach === 'function' && typeof h.get === 'function') { h.forEach((v, k) => onSniff(k, v, url)); return; }
    if (Array.isArray(h)) { h.forEach(p => p && onSniff(p[0], p[1], url)); return; }
    if (typeof h === 'object') for (const k of Object.keys(h)) onSniff(k, h[k], url);
  }

  // Firefox (Violentmonkey/Greasemonkey) cần exportFunction để gắn hàm vào trang
  function expose(fn) { return typeof exportFunction === 'function' ? exportFunction(fn, W) : fn; }

  // Hook XHR + fetch của trang để đọc header token (chạy ở document-start → bắt cả request đầu tiên)
  function installSniffer() {
    try {
      const XP = W.XMLHttpRequest && W.XMLHttpRequest.prototype;
      if (XP && !XP.__ghnHooked) {
        const oOpen = XP.open, oSet = XP.setRequestHeader;
        XP.open = expose(function (method, url) {
          try { this.__ghnUrl = String(url || ''); } catch (e) { /* bỏ qua */ }
          return oOpen.apply(this, arguments);
        });
        XP.setRequestHeader = expose(function (name, value) {
          try { onSniff(name, value, this.__ghnUrl); } catch (e) { /* bỏ qua */ }
          return oSet.apply(this, arguments);
        });
        XP.__ghnHooked = true;
      }
    } catch (e) { console.warn('[GHN Tools] hook XHR lỗi', e); }
    try {
      if (typeof W.fetch === 'function' && !W.fetch.__ghnHooked) {
        const oFetch = W.fetch;
        const f = expose(function (input, init) {
          try {
            const url = typeof input === 'string' ? input : (input && input.url) || '';
            if (init && init.headers) sniffHeaders(init.headers, url);
            if (input && typeof input === 'object' && input.headers) sniffHeaders(input.headers, url);
          } catch (e) { /* bỏ qua */ }
          return oFetch.apply(this, arguments);
        });
        f.__ghnHooked = true;
        W.fetch = f;
      }
    } catch (e) { console.warn('[GHN Tools] hook fetch lỗi', e); }
  }
  installSniffer();

  // Đọc JSON lồng nhau (VD redux-persist lưu chuỗi JSON trong JSON), chỉ theo field tên token/auth
  function scanJsonForToken(v, depth) {
    if (v == null || depth > 4) return null;
    if (typeof v === 'string') {
      const s = cleanTok(v);
      if (UUID_RE.test(s)) return s;
      const t = v.trim();
      if (t[0] === '{' || t[0] === '[' || t[0] === '"') {
        try { return scanJsonForToken(JSON.parse(t), depth + 1); } catch (e) { return null; }
      }
      return null;
    }
    if (typeof v !== 'object') return null;
    for (const f of TOKEN_FIELDS) {
      if (v[f] != null) { const r = scanJsonForToken(v[f], depth + 1); if (r) return r; }
    }
    for (const k of Object.keys(v)) {
      const val = v[k];
      if (/token|auth/i.test(k) || (val && typeof val === 'object') || (typeof val === 'string' && /^[{\[]/.test(val.trim()))) {
        const r = scanJsonForToken(val, depth + 1);
        if (r) return r;
      }
    }
    return null;
  }

  // Quét storage + cookie → TẤT CẢ ứng viên, theo độ tin cậy: key token/auth > JSON có field token > UUID trần (đoán)
  function scanStoredTokens() {
    const out = [];
    const stores = [];
    try { stores.push(W.sessionStorage || sessionStorage); } catch (e) { /* bị chặn */ }
    try { stores.push(W.localStorage || localStorage); } catch (e) { /* bị chặn */ }
    let cookies = [];
    try {
      cookies = document.cookie.split(';').map(p => {
        const i = p.indexOf('=');
        return i < 0 ? null : [p.slice(0, i).trim(), p.slice(i + 1).trim()];
      }).filter(Boolean);
    } catch (e) { /* bỏ qua */ }
    const each = fn => { for (const st of stores) for (let i = 0; i < st.length; i++) { const k = st.key(i); fn(k, st.getItem(k)); } };

    each((k, v) => { if (/token|auth/i.test(k)) { const r = scanJsonForToken(v, 0); if (r) out.push({ value: r, source: 'storage: ' + k }); } });
    for (const [k, v] of cookies) if (/token|auth/i.test(k) && UUID_RE.test(cleanTok(v))) out.push({ value: cleanTok(v), source: 'cookie: ' + k });
    each((k, v) => { if (v && /^[{\[]/.test(v.trim())) { const r = scanJsonForToken(v, 0); if (r) out.push({ value: r, source: 'storage: ' + k }); } });
    each((k, v) => { const c = cleanTok(v); if (UUID_RE.test(c)) out.push({ value: c, source: 'storage (đoán): ' + k, guess: true }); });
    for (const [k, v] of cookies) if (UUID_RE.test(cleanTok(v))) out.push({ value: cleanTok(v), source: 'cookie (đoán): ' + k, guess: true });
    return out;
  }

  // Danh sách token sẽ thử, đã bỏ token bị 401 và trùng lặp
  function tokenCandidates() {
    const list = [];
    const seen = new Set();
    const push = (value, source, guess) => {
      if (!value || seen.has(value) || TOKEN.bad.has(value)) return;
      seen.add(value); list.push({ value, source, guess: !!guess });
    };
    push(TOKEN.manual, 'dán thủ công');
    push(TOKEN.good, 'đã xác thực');
    push(TOKEN.sniffedEform, 'request eForm của trang');
    push(TOKEN.sniffedOther, 'request khác của trang');
    for (const c of scanStoredTokens()) push(c.value, c.source, c.guess);
    return list;
  }
  function tokenInfo() { return tokenCandidates()[0] || null; }
  function tok() { const i = tokenInfo(); return i ? i.value : null; }
  function maskTok(t) { return t ? t.slice(0, 6) + '…' + t.slice(-4) : ''; }

  // ─── HTTP ───────────────────────────────────────────────────────────────────
  const AUTH_FAIL = r => r && (r.__http === 401 || r.__http === 403 || r.code === 401 || r.code === 403);

  function rawRequest(opts, token) {
    return new Promise((resolve, reject) => {
      const h = Object.assign({}, opts.headers || {});
      if (token) h.token = token;
      GM_xmlhttpRequest({
        method: opts.method, url: opts.url, headers: h, data: opts.data,
        timeout: opts.timeout || 20000,
        onload: r => {
          let out;
          try { out = JSON.parse(r.responseText); } catch (e) { out = { code: 0, message: String(r.responseText || '').slice(0, 180) }; }
          if (!out || typeof out !== 'object') out = { code: 0, message: String(out) };
          out.__http = r.status;
          resolve(out);
        },
        onerror: e => reject(new Error('Network error: ' + (e.statusText || ''))),
        ontimeout: () => reject(new Error('Timeout')),
      });
    });
  }

  // Gặp 401/403 → đánh dấu token hỏng, tự thử token ứng viên kế tiếp (tối đa 6 lần)
  async function authedRequest(opts) {
    for (let i = 0; i < 6; i++) {
      const t = tok();
      const r = await rawRequest(opts, t);
      if (AUTH_FAIL(r) && t) {
        TOKEN.bad.add(t);
        if (TOKEN.good === t) TOKEN.good = null;
        if (tok()) continue;                       // còn token khác → thử tiếp
        setTokenState('fail');
        return { code: r.__http || r.code, message: 'Token hết hạn hoặc không hợp lệ — vào mục Form trên noibo (mở 1 phiếu) để đăng nhập lại, rồi bấm "Kiểm tra lại"' };
      }
      if (t && r.__http >= 200 && r.__http < 300) { TOKEN.good = t; setTokenState('ok'); }
      return r;
    }
    return { code: 401, message: 'Không có token hợp lệ' };
  }

  function gmFetch(method, url, body, timeout) {
    return authedRequest({ method, url, timeout, headers: { 'Content-Type': 'application/json' }, data: body ? JSON.stringify(body) : null });
  }
  function gmUpload(url, formData) {
    return authedRequest({ method: 'POST', url, timeout: 30000, data: formData });
  }

  // Xác thực token bằng 1 lệnh chỉ-đọc (lấy cấu hình form Nghỉ việc) — chỉ báo "Sẵn sàng" khi API trả OK
  let _verifying = null;
  function setTokenState(st) {
    if (TOKEN.state === st) return;
    TOKEN.state = st;
    tokenListeners.forEach(fn => { try { fn(tok()); } catch (e) { /* bỏ qua */ } });
  }
  function verifyToken(force) {
    if (!tok()) { setTokenState('none'); return Promise.resolve(false); }
    if (!force && TOKEN.state === 'ok' && TOKEN.good === tok()) return Promise.resolve(true);
    if (_verifying) return _verifying;
    setTokenState('checking');
    _verifying = rawFlowCheck().finally(() => { _verifying = null; });
    return _verifying;
  }
  async function rawFlowCheck() {
    try {
      const r = await gmFetch('POST', BASE + '/property/all', { flow_id: '652fbcb7abc9f3fa1e0f3af4' });
      const ok = r && r.code === 200;
      setTokenState(ok ? 'ok' : (AUTH_FAIL(r) || !tok() ? 'fail' : 'error'));
      return ok;
    } catch (e) { setTokenState('error'); return false; }
  }
  // Có token mới (trang vừa gửi request / dán tay) → tự kiểm tra lại
  onTokenChange(t => { if (t && TOKEN.state !== 'checking' && !(TOKEN.state === 'ok' && TOKEN.good === t)) setTimeout(() => verifyToken(), 50); });

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function pickList(res) {
    const d = res && res.data;
    if (Array.isArray(d)) return d;
    for (const k of ['list', 'data', 'items', 'rows']) if (Array.isArray(d && d[k])) return d[k];
    return d && typeof d === 'object' ? [d] : [];
  }
  function empName(e) { return (e && (e.name || e.full_name || e.employee_name || e.label)) || ''; }
  function pickCode(r) {
    const d = Array.isArray(r && r.data) ? r.data[0] : (r && r.data);
    return String((d && d.code) != null ? d.code : '').trim();
  }
  function pickName(r) { return empName(Array.isArray(r && r.data) ? r.data[0] : (r && r.data)); }

  // ─── TOKEN BADGE (dùng chung cho 2 panel, prefix 'gh' / 'nv') ───────────────
  function tokenBlockHtml(p) {
    return `
      <div id="${p}-tok-section">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <div id="${p}-tok-badge" class="ght-badge"><span id="${p}-tok-ico">⏳</span><span id="${p}-tok-badge-txt">Đang kiểm tra quyền...</span></div>
          <button id="${p}-tok-btn" class="ght-mini">🔍 Kiểm tra lại</button>
          <button id="${p}-tok-edit" class="ght-mini">✏️ Dán token</button>
        </div>
        <div id="${p}-tok-manual" style="display:none;margin-top:8px;">
          <input id="${p}-tok" class="ght-inp" style="font-family:monospace;font-size:12px;" placeholder="Dán token thủ công (để trống = dùng token tự bắt)" />
          <div style="font-size:11px;color:#888;margin-top:4px;">Chưa có token = chưa đăng nhập mục Form: vào noibo → mục Form/eForm, mở 1 phiếu bất kỳ → tool tự bắt token (không cần F5).</div>
        </div>
      </div>`;
  }

  // Trạng thái hiển thị dùng chung cho badge panel + menu Trợ năng
  function tokenView() {
    const info = tokenInfo();
    if (!info) return { cls: 'bad', icon: '⛔', text: 'Chưa đăng nhập mục Form — vào noibo → Form, mở 1 phiếu bất kỳ' };
    if (TOKEN.state === 'ok' && TOKEN.good === info.value) return { cls: 'ok', icon: '✅', text: 'Sẵn sàng', title: 'Token ' + maskTok(info.value) + ' · ' + info.source };
    if (TOKEN.state === 'fail') return { cls: 'bad', icon: '⛔', text: 'Token hết hạn — vào mục Form trên noibo để đăng nhập lại' };
    if (TOKEN.state === 'error') return { cls: 'warn', icon: '⚠️', text: 'Không kiểm tra được (mạng) — bấm Kiểm tra lại' };
    return { cls: 'warn', icon: '⏳', text: 'Đang kiểm tra quyền...' };
  }
  function renderTokenBadge(p) {
    const badge = document.getElementById(p + '-tok-badge');
    if (!badge) return;
    const v = tokenView();
    const col = { ok: ['#f0fdf4', '#86efac', '#16a34a'], warn: ['#fffbeb', '#fcd34d', '#92400e'], bad: ['#fff5f5', '#fca5a5', '#dc2626'] }[v.cls];
    badge.style.background = col[0]; badge.style.borderColor = col[1]; badge.style.color = col[2];
    badge.title = v.title || '';
    document.getElementById(p + '-tok-ico').textContent = v.icon;
    document.getElementById(p + '-tok-badge-txt').textContent = v.text;
    if (v.cls === 'bad') document.getElementById(p + '-tok-manual').style.display = 'block';
  }

  function bindTokenBlock(p) {
    // Kiểm tra lại: cho thử lại cả token từng bị loại (có thể anh vừa đăng nhập lại)
    document.getElementById(p + '-tok-btn').addEventListener('click', () => { TOKEN.bad.clear(); fireTokenChange(); verifyToken(true); renderTokenBadge(p); });
    document.getElementById(p + '-tok-edit').addEventListener('click', () => {
      const m = document.getElementById(p + '-tok-manual');
      m.style.display = m.style.display === 'none' ? 'block' : 'none';
    });
    document.getElementById(p + '-tok').addEventListener('input', e => {
      TOKEN.manual = cleanTok(e.target.value) || null;
      if (TOKEN.manual) TOKEN.bad.delete(TOKEN.manual);
      // đồng bộ ô token của panel còn lại
      const other = document.getElementById((p === 'gh' ? 'nv' : 'gh') + '-tok');
      if (other) other.value = e.target.value;
      fireTokenChange();
      renderTokenBadge('gh'); renderTokenBadge('nv');
    });
    onTokenChange(() => renderTokenBadge(p));
  }

  // ─── NGƯỜI DÙNG HIỆN TẠI + KIỂM TRA QUYỀN QUẢN LÝ ─────────────────────────────
  // Chỉ cho tạo phiếu với NV mà người dùng nằm trong chuỗi cấp trên (trực tiếp hoặc gián tiếp).
  // Chuỗi cấp trên tra qua trường "Cấp trên trực tiếp" của form Miễn phạt (manager_by_employee_id).
  const MP_REF = { flow: '6901874f5d02ea43ed40d0fd', section: '6901874fa1ab3f91b4b8beab', refProp: '6901878fa1ab3f91b4b8bead' };
  const ME_KEY = 'ghn_me_v1';
  const MAX_MGR_LEVELS = 8;
  const meListeners = [];
  function gmGetJson(k) { try { const v = GM_getValue(k, null); return typeof v === 'string' ? JSON.parse(v) : v; } catch (e) { return null; } }
  function gmSetJson(k, o) { try { GM_setValue(k, JSON.stringify(o)); } catch (e) { /* bỏ qua */ } }
  function getMe() { return gmGetJson(ME_KEY); }                         // { code, name, auto }
  function setMe(me) { gmSetJson(ME_KEY, me); _mgrCache.clear(); meListeners.forEach(fn => { try { fn(me); } catch (e) { /* bỏ qua */ } }); }

  // Tra 1 mã NV (khớp chính xác) → { code, name }
  async function lookupEmp(code) {
    const id = String(code).trim();
    const res = await gmFetch('POST', BASE + '/master-data/get', {
      flow_id: MP_REF.flow, property_command: 'id_nhan_vien', value_type: 'single_employee',
      section_id: MP_REF.section, search_text: id,
    });
    if (res.code !== 200) throw new Error('master-data/get: ' + (res.message || res.code));
    const hit = pickList(res).find(e => String(e.code != null ? e.code : e.employee_id || '').trim() === id);
    if (!hit) return null;
    return { code: id, name: empName(hit).replace(new RegExp('^' + id + '\\s*-\\s*'), '').trim() };
  }

  // Thử đoán mã NV đang đăng nhập từ storage của trang (object có mã 5–10 số + họ tên)
  function detectMeFromStorage() {
    const CODE_F = ['employee_id', 'employeeId', 'employee_code', 'employeeCode', 'staff_id', 'staffId', 'user_id', 'userId', 'code'];
    const NAME_F = ['full_name', 'fullName', 'fullname', 'employee_name', 'employeeName', 'name', 'display_name'];
    const found = [];
    const walk = (o, depth, key) => {
      if (!o || depth > 5) return;
      if (typeof o === 'string') { const t = o.trim(); if (/^[{\[]/.test(t)) { try { walk(JSON.parse(t), depth + 1, key); } catch (e) { /* bỏ qua */ } } return; }
      if (typeof o !== 'object') return;
      const c = CODE_F.map(f => o[f]).find(v => v != null && /^\d{5,10}$/.test(String(v).trim()));
      const n = NAME_F.map(f => o[f]).find(v => typeof v === 'string' && /[a-zA-ZÀ-ỹ]{2,}\s+[a-zA-ZÀ-ỹ]/.test(v));
      if (c && n) found.push({ code: String(c).trim(), name: n.trim(), score: /user|profile|account|me|auth|info/i.test(key) ? 2 : 1 });
      for (const k of Object.keys(o)) if (o[k] && (typeof o[k] === 'object' || typeof o[k] === 'string')) walk(o[k], depth + 1, key);
    };
    for (const st of [W.localStorage, W.sessionStorage]) {
      try { for (let i = 0; i < st.length; i++) { const k = st.key(i); walk(st.getItem(k), 0, k); } } catch (e) { /* bỏ qua */ }
    }
    found.sort((a, b) => b.score - a.score);
    return found[0] || null;
  }

  const _mgrCache = new Map();
  async function getManager(code) {
    const k = String(code);
    if (_mgrCache.has(k)) return _mgrCache.get(k);
    const r = await gmFetch('POST', BASE + '/master-data/info-by-employee', {
      flow_id: MP_REF.flow, section_id: MP_REF.section,
      property_command: 'cap_tren_truc_tiep_cua_nhan_vien', value_type: 'manager_by_employee_id',
      ref_property_id: MP_REF.refProp, employee_id: k,
    });
    if (r.code !== 200) throw new Error('Không tra được cấp trên của ' + k + ': ' + (r.message || r.code));
    const m = { code: pickCode(r), name: pickName(r).replace(/^\d+\s*-\s*/, '') };
    _mgrCache.set(k, m);
    return m;
  }

  // Ném lỗi nếu NV không thuộc quyền quản lý của người dùng → KHÔNG tạo phiếu
  async function ensureManagedByMe(empCode, empNameText) {
    const me = getMe();
    if (!me || !me.code) throw new Error('Chưa xác định người dùng — nhập Mã NV của bạn ở mục 👤 phía trên');
    const code = String(empCode);
    if (code === me.code) throw new Error('Không tạo phiếu cho chính mình (' + me.code + ')');
    const chain = [];
    let cur = code;
    for (let lv = 1; lv <= MAX_MGR_LEVELS; lv++) {
      const m = await getManager(cur);
      if (!m.code || chain.some(x => x.code === m.code)) break;   // hết chuỗi / vòng lặp dữ liệu
      chain.push(m);
      if (m.code === me.code) return { level: lv, chain };
      cur = m.code;
    }
    const direct = chain[0];
    throw new Error('⛔ ' + code + (empNameText ? ' - ' + empNameText : '') + ' KHÔNG thuộc quyền quản lý của bạn'
      + (direct ? ' (cấp trên trực tiếp: ' + direct.code + ' - ' + direct.name + ')' : ' (không tra được cấp trên)'));
  }

  function meBlockHtml(p) {
    return `<div class="ght-me" id="${p}-me">
      <span>👤</span><span id="${p}-me-txt">Chưa xác định người dùng</span>
      <button class="ght-mini" id="${p}-me-edit">✏️ Đổi</button>
      <span id="${p}-me-form" style="display:none;gap:6px;align-items:center;">
        <input class="ght-inp" id="${p}-me-inp" style="width:140px;padding:6px 10px;font-family:monospace;" placeholder="Mã NV của bạn" />
        <button class="ght-mini" id="${p}-me-save">Lưu</button>
      </span>
    </div>`;
  }
  function renderMe(p) {
    const el = document.getElementById(p + '-me-txt');
    if (!el) return;
    const me = getMe();
    const box = document.getElementById(p + '-me');
    if (me && me.code) {
      el.innerHTML = 'Người dùng: <b>' + escHtml(me.code) + ' · ' + escHtml(me.name || '') + '</b>'
        + (me.auto ? ' <span style="color:#92400e;font-weight:500">(tự nhận — sai thì bấm Đổi)</span>' : '')
        + ' · chỉ tạo phiếu cho NV thuộc quyền quản lý';
      box.classList.remove('bad');
    } else {
      el.textContent = 'Chưa xác định người dùng — nhập Mã NV của bạn để tool kiểm tra quyền quản lý';
      box.classList.add('bad');
      document.getElementById(p + '-me-form').style.display = 'inline-flex';
    }
  }
  function bindMeBlock(p) {
    const form = document.getElementById(p + '-me-form');
    document.getElementById(p + '-me-edit').addEventListener('click', () => {
      form.style.display = form.style.display === 'none' ? 'inline-flex' : 'none';
      document.getElementById(p + '-me-inp').value = (getMe() || {}).code || '';
    });
    const save = async () => {
      const code = document.getElementById(p + '-me-inp').value.trim();
      if (!/^\d{5,10}$/.test(code)) { alert('Mã NV gồm 5–10 chữ số.'); return; }
      try {
        const emp = await lookupEmp(code);
        if (!emp) { alert('Không tìm thấy NV có mã ' + code); return; }
        if (!confirm('Xác nhận bạn là: ' + emp.code + ' - ' + emp.name + ' ?')) return;
        setMe({ code: emp.code, name: emp.name, auto: false });
        form.style.display = 'none';
      } catch (e) { alert(e.message); }
    };
    document.getElementById(p + '-me-save').addEventListener('click', save);
    document.getElementById(p + '-me-inp').addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
    meListeners.push(() => renderMe(p));
    renderMe(p);
  }
  // Lần đầu: tự nhận người dùng từ storage của trang, xác minh mã qua API
  async function autoDetectMe() {
    if (getMe()) return;
    const d = detectMeFromStorage();
    if (!d) return;
    try {
      const emp = await lookupEmp(d.code);
      if (emp) setMe({ code: emp.code, name: emp.name, auto: true });
    } catch (e) { /* chưa có token → thử lại lần sau */ }
  }
  onTokenChange(() => { if (TOKEN.state === 'ok') autoDetectMe(); });

  // ─── STYLE ──────────────────────────────────────────────────────────────────
  const CSS = `
    .ght-badge{display:inline-flex;align-items:center;gap:6px;padding:7px 14px;border-radius:8px;background:#f0fdf4;border:1.5px solid #86efac;font-size:12.5px;font-weight:600;color:#16a34a;max-width:100%;word-break:break-all;}
    .ght-me{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12.5px;padding:7px 12px;border-radius:8px;border:1.5px solid #e5e7eb;background:#fafafa;margin-top:8px;}
    .ght-me.bad{border-color:#fca5a5;background:#fff5f5;color:#b91c1c;}
    .ght-mini{padding:6px 10px;border-radius:8px;border:1.5px solid #e5e7eb;background:#f9f9f9;cursor:pointer;font-size:12px;font-weight:600;white-space:nowrap;}
    .ght-mini:hover{border-color:#e8471a;color:#c73510;}
    .ght-inp{width:100%;box-sizing:border-box;border:1.5px solid #e5e7eb;border-radius:10px;padding:9px 12px;font-size:13px;outline:none;color:#1a1a2e;background:#fafafa;}
    .ght-inp:focus{border-color:#e8471a;background:#fff;}

    /* ── MIỄN PHẠT ── */
    #ghn-fab,#ghn-nv-fab{display:none !important;}
    #ghn-fab{position:fixed;bottom:28px;right:28px;z-index:999999;width:56px;height:56px;border-radius:50%;background:linear-gradient(135deg,#e8471a,#c73510);box-shadow:0 4px 20px rgba(232,71,26,.45);border:none;cursor:pointer;color:#fff;font-size:22px;display:flex;align-items:center;justify-content:center;transition:transform .2s,box-shadow .2s;}
    #ghn-fab:hover{transform:scale(1.1);box-shadow:0 6px 28px rgba(232,71,26,.6);}
    #ghn-overlay{position:fixed;inset:0;z-index:1000000;background:rgba(10,12,18,.75);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;opacity:0;pointer-events:none;transition:opacity .25s;}
    #ghn-overlay.open{opacity:1;pointer-events:all;}
    #ghn-panel{background:#fff;border-radius:16px;width:min(700px,96vw);max-height:92vh;overflow-y:auto;box-shadow:0 24px 80px rgba(0,0,0,.28);font-family:'Segoe UI',Arial,sans-serif;font-size:14px;color:#1a1a2e;transform:translateY(20px) scale(.97);transition:transform .25s;}
    #ghn-overlay.open #ghn-panel{transform:none;}
    .gh-hdr{padding:20px 24px 16px;border-bottom:1.5px solid #f0f0f0;display:flex;align-items:center;gap:12px;}
    .gh-logo{width:36px;height:36px;border-radius:8px;background:linear-gradient(135deg,#e8471a,#c73510);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:800;font-size:13px;flex-shrink:0;}
    .gh-title{font-size:16px;font-weight:700;}
    .gh-sub{font-size:12px;color:#888;margin-top:2px;}
    .gh-x{margin-left:auto;background:none;border:none;cursor:pointer;width:32px;height:32px;border-radius:8px;font-size:18px;color:#999;display:flex;align-items:center;justify-content:center;}
    .gh-x:hover{background:#f5f5f5;color:#333;}
    .gh-body{padding:20px 24px;display:flex;flex-direction:column;gap:18px;}
    .gh-lbl{font-size:11px;font-weight:700;color:#555;text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px;}
    .gh-req{color:#e8471a;}
    .gh-inp{width:100%;box-sizing:border-box;border:1.5px solid #e5e7eb;border-radius:10px;padding:10px 12px;font-size:13px;outline:none;color:#1a1a2e;transition:border-color .2s;background:#fafafa;}
    .gh-inp:focus{border-color:#e8471a;background:#fff;}
    .gh-inp.ok{border-color:#22c55e;} .gh-inp.err{border-color:#f87171;}
    .gh-textarea{width:100%;box-sizing:border-box;border:1.5px solid #e5e7eb;border-radius:10px;padding:10px 12px;font-size:13px;font-family:monospace;resize:vertical;min-height:90px;outline:none;color:#1a1a2e;background:#fafafa;}
    .gh-textarea:focus{border-color:#e8471a;background:#fff;}
    #gh-emp-table{display:flex;flex-direction:column;gap:10px;}
    .gh-emp-row{display:grid;grid-template-columns:1fr auto;gap:8px;background:#fafafa;border:1.5px solid #e5e7eb;border-radius:10px;padding:10px 12px;}
    .gh-emp-row.uploaded{border-color:#22c55e;background:#f0fdf4;}
    .gh-emp-row.error{border-color:#f87171;background:#fff5f5;}
    .gh-emp-left{display:flex;flex-direction:column;gap:6px;}
    .gh-emp-status{font-size:11px;color:#888;}
    .gh-upload-btn{display:flex;align-items:center;gap:6px;padding:6px 12px;border:1.5px solid #e5e7eb;border-radius:8px;background:#fff;cursor:pointer;font-size:12px;font-weight:600;color:#555;white-space:nowrap;align-self:center;}
    .gh-add-row{width:100%;padding:9px;border:1.5px dashed #d1d5db;border-radius:10px;background:none;cursor:pointer;font-size:13px;color:#888;}
    .gh-add-row:hover{border-color:#e8471a;color:#e8471a;background:#fff5f2;}
    .gh-run{width:100%;padding:13px;border:none;border-radius:10px;background:linear-gradient(135deg,#e8471a,#c73510);color:#fff;font-size:14px;font-weight:700;cursor:pointer;box-shadow:0 4px 16px rgba(232,71,26,.3);}
    .gh-run:disabled{opacity:.5;cursor:not-allowed;}
    .gh-prog-wrap,.nv-prog-wrap{height:6px;border-radius:99px;background:#f0f0f0;overflow:hidden;}
    .gh-prog-bar{height:100%;border-radius:99px;background:linear-gradient(90deg,#e8471a,#f97316);transition:width .4s;}
    .gh-log,.nv-log{max-height:220px;overflow-y:auto;background:#0f1117;border-radius:10px;padding:12px 14px;font-family:monospace;font-size:12px;color:#a8b0c0;line-height:1.75;}
    .gh-log .ok,.nv-log .ok{color:#4ade80;} .gh-log .err,.nv-log .err{color:#f87171;}
    .gh-log .inf,.nv-log .inf{color:#60a5fa;} .gh-log .wrn,.nv-log .wrn{color:#fbbf24;}

    /* ── NGHỈ VIỆC ── */
    #ghn-nv-fab{position:fixed;bottom:100px;right:28px;z-index:999998;width:56px;height:56px;border-radius:50%;background:linear-gradient(135deg,#b45309,#9a3412);box-shadow:0 4px 20px rgba(180,83,9,.45);border:none;cursor:pointer;color:#fff;font-size:22px;display:flex;align-items:center;justify-content:center;transition:transform .2s;}
    #ghn-nv-fab:hover{transform:scale(1.1);}
    #ghn-nv-overlay{position:fixed;inset:0;z-index:1000001;background:rgba(10,12,18,.75);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;opacity:0;pointer-events:none;transition:opacity .25s;}
    #ghn-nv-overlay.open{opacity:1;pointer-events:all;}
    #ghn-nv-panel{background:#fff;border-radius:16px;width:min(760px,96vw);max-height:92vh;overflow-y:auto;box-shadow:0 24px 80px rgba(0,0,0,.28);font-family:'Segoe UI',Arial,sans-serif;font-size:14px;color:#1a1a2e;transform:translateY(20px) scale(.97);transition:transform .25s;}
    #ghn-nv-overlay.open #ghn-nv-panel{transform:none;}
    .nv-hdr{padding:20px 24px 16px;border-bottom:1.5px solid #f0f0f0;display:flex;align-items:center;gap:12px;}
    .nv-logo{width:36px;height:36px;border-radius:8px;background:linear-gradient(135deg,#b45309,#9a3412);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:800;font-size:12px;flex-shrink:0;}
    .nv-title{font-size:16px;font-weight:700;} .nv-sub{font-size:12px;color:#888;margin-top:2px;}
    .nv-x{margin-left:auto;background:none;border:none;cursor:pointer;width:32px;height:32px;border-radius:8px;font-size:18px;color:#999;}
    .nv-x:hover{background:#f5f5f5;color:#333;}
    .nv-body{padding:20px 24px;display:flex;flex-direction:column;gap:14px;}
    .nv-lbl{font-size:11px;font-weight:700;color:#555;text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px;}
    .nv-hint{font-size:12px;color:#666;line-height:1.55;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:10px 12px;}
    .nv-ta{width:100%;box-sizing:border-box;border:1.5px solid #e5e7eb;border-radius:10px;padding:10px 12px;font-size:12.5px;font-family:monospace;resize:vertical;min-height:180px;outline:none;background:#fafafa;}
    .nv-ta:focus{border-color:#b45309;background:#fff;}
    .nv-rowbtns{display:flex;gap:8px;flex-wrap:wrap;}
    .nv-btn{padding:8px 14px;border-radius:8px;border:1.5px solid #e5e7eb;background:#f9f9f9;cursor:pointer;font-size:12px;font-weight:600;}
    .nv-btn:hover{border-color:#b45309;color:#9a3412;}
    .nv-btn.primary{background:#b45309;border-color:#b45309;color:#fff;}
    .nv-card{border:1.5px solid #e5e7eb;border-radius:10px;padding:10px 12px;background:#fafafa;display:flex;gap:10px;}
    .nv-card.ok{border-color:#86efac;background:#f0fdf4;} .nv-card.bad{border-color:#fca5a5;background:#fff5f5;}
    .nv-card.done{border-color:#22c55e;background:#f0fdf4;}
    .nv-card .meta{font-size:12px;color:#444;line-height:1.55;flex:1;} .nv-card .meta b{color:#1a1a2e;}
    .nv-list{display:flex;flex-direction:column;gap:8px;max-height:320px;overflow:auto;}
    .nv-run{width:100%;padding:13px;border:none;border-radius:10px;background:linear-gradient(135deg,#b45309,#9a3412);color:#fff;font-size:14px;font-weight:700;cursor:pointer;}
    .nv-run:disabled{opacity:.5;cursor:not-allowed;}
    .nv-prog-bar{height:100%;border-radius:99px;background:linear-gradient(90deg,#b45309,#f59e0b);transition:width .4s;}
    .nv-def{border:1.5px solid #fde68a;border-radius:10px;background:#fffdf5;}
    .nv-def summary{cursor:pointer;padding:10px 12px;font-size:13px;font-weight:700;color:#92400e;list-style:none;}
    .nv-def summary::-webkit-details-marker{display:none;}
    .nv-def-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:0 12px 10px;}
    .nv-def-grid label{font-size:11px;font-weight:600;color:#666;display:flex;flex-direction:column;gap:3px;}
    .nv-def-grid .full{grid-column:1 / -1;}
    .nv-addr-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 12px;font-size:13px;font-weight:700;color:#92400e;}
    .nv-addr-list{display:flex;flex-direction:column;gap:6px;padding:0 12px 10px;}
    .nv-addr-item{display:flex;gap:8px;align-items:center;border:1.5px solid #eee;border-radius:10px;padding:8px 10px;background:#fff;}
    .nv-addr-item.def{border-color:#fcd34d;background:#fffbeb;}
    .nv-addr-item.editing{outline:2px dashed #b45309;}
    .nv-addr-name{font-size:13px;font-weight:700;color:#1a1a2e;}
    .nv-addr-sub{font-size:11.5px;color:#666;line-height:1.45;overflow:hidden;text-overflow:ellipsis;}
    .nv-addr-act{display:flex;gap:4px;flex-shrink:0;}
    .nv-tag{display:inline-block;font-size:10.5px;font-weight:700;color:#92400e;background:#fde68a;border-radius:5px;padding:1px 6px;margin-left:4px;}
    .nv-bulk{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px;border:1.5px dashed #fcd34d;border-radius:10px;padding:8px 10px;background:#fffdf5;}
    .nv-card.warn{border-color:#fcd34d;background:#fffbeb;}
    .nv-addr-pick{margin:3px 0;} .nv-addr-pick select{max-width:100%;border:1.5px solid #e5e7eb;border-radius:8px;padding:4px 6px;font-size:12px;background:#fff;}
    .nv-creator{display:flex;gap:16px;align-items:center;flex-wrap:wrap;font-size:13px;font-weight:600;border:1.5px solid #e5e7eb;border-radius:10px;padding:10px 12px;background:#fafafa;}
    .nv-creator label{display:flex;gap:6px;align-items:center;cursor:pointer;}
    .nv-def-foot{display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:0 12px 12px;}

    /* ── NÚT TRỢ NĂNG ── */
    #ghn-hub{position:fixed;right:24px;bottom:24px;z-index:999999;font-family:'Segoe UI',Arial,sans-serif;display:flex;flex-direction:column;align-items:flex-end;gap:10px;}
    #ghn-hub-btn{width:58px;height:58px;border-radius:50%;border:none;cursor:pointer;color:#fff;font-size:26px;
      background:linear-gradient(135deg,#e8471a,#9a3412);box-shadow:0 6px 22px rgba(200,60,20,.45);
      display:flex;align-items:center;justify-content:center;transition:transform .25s,box-shadow .2s;}
    #ghn-hub-btn:hover{box-shadow:0 8px 30px rgba(200,60,20,.6);}
    #ghn-hub.open #ghn-hub-btn{transform:rotate(45deg);}
    #ghn-hub-btn .ico{transition:transform .25s;}
    #ghn-hub-tip{position:absolute;right:68px;bottom:16px;background:#1a1a2e;color:#fff;font-size:12px;font-weight:600;padding:5px 10px;border-radius:6px;white-space:nowrap;opacity:0;pointer-events:none;transition:opacity .2s;}
    #ghn-hub:not(.open) #ghn-hub-btn:hover + #ghn-hub-tip{opacity:1;}
    #ghn-hub-menu{display:flex;flex-direction:column;gap:8px;align-items:flex-end;
      opacity:0;transform:translateY(12px) scale(.96);pointer-events:none;transition:opacity .2s,transform .2s;}
    #ghn-hub.open #ghn-hub-menu{opacity:1;transform:none;pointer-events:all;}
    .ghn-hub-head{font-size:11px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:#fff;background:rgba(26,26,46,.85);padding:4px 10px;border-radius:6px;}
    .ghn-hub-item{display:flex;align-items:center;gap:12px;min-width:250px;padding:10px 14px 10px 10px;border-radius:14px;border:none;cursor:pointer;
      background:#fff;box-shadow:0 6px 24px rgba(0,0,0,.18);text-align:left;transition:transform .15s,box-shadow .15s;}
    .ghn-hub-item:hover{transform:translateX(-4px);box-shadow:0 8px 28px rgba(0,0,0,.24);}
    .ghn-hub-item:focus-visible{outline:2px solid #e8471a;outline-offset:2px;}
    .ghn-hub-ic{width:40px;height:40px;border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:20px;color:#fff;flex-shrink:0;}
    .ghn-hub-t{font-size:13.5px;font-weight:700;color:#1a1a2e;}
    .ghn-hub-d{font-size:11.5px;color:#888;margin-top:2px;}
    .ghn-hub-tok{font-size:11px;font-weight:600;padding:4px 10px;border-radius:6px;background:#fff;box-shadow:0 4px 14px rgba(0,0,0,.12);}
  `;

  // ─── KHỞI TẠO UI khi đã có <body> (script chạy từ document-start để hook token) ──
  function whenBody(fn) {
    if (document.body) fn();
    else document.addEventListener('DOMContentLoaded', fn, { once: true });
  }

  whenBody(() => {
    // Còn script cũ đang chạy → trùng ID DOM, có thể tạo phiếu 2 lần
    if (document.getElementById('ghn-fab') || document.getElementById('ghn-nv-fab')) {
      alert('⚠️ GHN Tools v3.2.0: phát hiện script cũ (Miễn phạt v2.x / Nghỉ việc v1.x) đang chạy.\nVào Tampermonkey → TẮT 2 script cũ, chỉ giữ "GHN Tools v3.2.0", rồi tải lại trang.');
      return;
    }
    GM_addStyle(CSS);
    initMienPhat();
    initNghiViec();
    initHub();
    // Quét token lần đầu (nếu đã bắt được từ request thì các panel tự cập nhật)
    setTimeout(() => { fireTokenChange(); verifyToken(); }, 300);
  });

  // ════════════════════════════════════════════════════════════════════════════
  // NÚT TRỢ NĂNG — 1 nút nổi, bấm mở menu 2 tính năng
  // ════════════════════════════════════════════════════════════════════════════
  function initHub() {
    const FEATURES = [
      { fab: 'ghn-fab',    icon: '📋', bg: 'linear-gradient(135deg,#e8471a,#c73510)',
        title: 'Miễn phạt check-in', desc: 'Tạo phiếu miễn phạt hàng loạt' },
      { fab: 'ghn-nv-fab', icon: '📤', bg: 'linear-gradient(135deg,#b45309,#9a3412)',
        title: 'Nghỉ việc hàng loạt', desc: 'Tạo phiếu nghỉ việc từ text' },
    ];

    const hub = document.createElement('div');
    hub.id = 'ghn-hub';
    hub.innerHTML = `
      <div id="ghn-hub-menu" role="menu" aria-label="Trợ năng GHN">
        <div class="ghn-hub-head">⚡ Trợ năng GHN · v3.2.0</div>
        <div class="ghn-hub-tok" id="ghn-hub-tok">🔑 Đang kiểm tra token...</div>
        ${FEATURES.map((f, i) => `
          <button class="ghn-hub-item" role="menuitem" data-i="${i}">
            <span class="ghn-hub-ic" style="background:${f.bg}">${f.icon}</span>
            <span><div class="ghn-hub-t">${escHtml(f.title)}</div><div class="ghn-hub-d">${escHtml(f.desc)}</div></span>
          </button>`).join('')}
      </div>
      <button id="ghn-hub-btn" aria-label="Trợ năng" aria-expanded="false"><span class="ico">✚</span></button>
      <div id="ghn-hub-tip">Trợ năng</div>`;
    document.body.appendChild(hub);

    const btn = hub.querySelector('#ghn-hub-btn');
    const setOpen = open => {
      hub.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', String(open));
      if (open) { fireTokenChange(); verifyToken(); renderHubToken(); }
    };

    // Trạng thái token ngay trên menu → biết cần vào mục Form đăng nhập hay chưa
    function renderHubToken() {
      const el = document.getElementById('ghn-hub-tok');
      const v = tokenView();
      el.textContent = v.icon + ' ' + v.text;
      el.style.color = { ok: '#16a34a', warn: '#92400e', bad: '#dc2626' }[v.cls];
    }
    onTokenChange(renderHubToken);

    btn.addEventListener('click', e => { e.stopPropagation(); setOpen(!hub.classList.contains('open')); });
    hub.querySelectorAll('.ghn-hub-item').forEach(item => {
      item.addEventListener('click', () => {
        const f = FEATURES[+item.dataset.i];
        setOpen(false);
        const fab = document.getElementById(f.fab);
        if (fab) fab.click();   // mở panel của tính năng tương ứng
      });
    });
    // Bấm ra ngoài / phím Esc → đóng menu
    document.addEventListener('click', e => { if (!hub.contains(e.target)) setOpen(false); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') setOpen(false); });
  }

  // ════════════════════════════════════════════════════════════════════════════
  // TOOL 1 — MIỄN PHẠT CHECK-IN HÀNG LOẠT
  // ════════════════════════════════════════════════════════════════════════════
  function initMienPhat() {
    const FLOW_ID     = '6901874f5d02ea43ed40d0fd';
    const SECTION_NV  = '6901874fa1ab3f91b4b8beab';
    const SECTION_LD  = '690187a4ed9606f8c1534621';
    const REF_PROP_ID = '6901878fa1ab3f91b4b8bead'; // _id của property id_nhan_vien

    const fab = document.createElement('button');
    fab.id = 'ghn-fab'; fab.title = 'Tạo phiếu miễn phạt check-in hàng loạt'; fab.textContent = '📋';
    document.body.appendChild(fab);

    const overlay = document.createElement('div');
    overlay.id = 'ghn-overlay';
    overlay.innerHTML = `
      <div id="ghn-panel">
        <div class="gh-hdr">
          <div class="gh-logo">GHN</div>
          <div>
            <div class="gh-title">Miễn Phạt Check-in Hàng Loạt</div>
            <div class="gh-sub">Quy Trình Vận Hành · <b style="color:#e8471a">v3.2.0</b> · tự kiểm tra tên NV khi thêm</div>
          </div>
          <button class="gh-x" id="gh-close">✕</button>
        </div>
        <div class="gh-body">
          <div>${tokenBlockHtml('gh')}${meBlockHtml('gh')}</div>

          <div>
            <div class="gh-lbl">Lý do miễn phạt <span class="gh-req">*</span> <span style="font-weight:400;text-transform:none;letter-spacing:0;color:#888;">(dùng chung)</span></div>
            <input id="gh-reason" class="gh-inp" placeholder="VD: Mất điện đột xuất" />
          </div>

          <div>
            <div class="gh-lbl">Hình ảnh minh chứng <span class="gh-req">*</span> <span style="font-weight:400;text-transform:none;letter-spacing:0;color:#888;">(dùng chung, upload riêng từng NV)</span></div>
            <div id="gh-file-zone" style="border:2px dashed #d1d5db;border-radius:10px;padding:16px;text-align:center;cursor:pointer;background:#fafafa;">
              <input type="file" id="gh-file-inp" accept="image/*" style="display:none;" />
              <div id="gh-file-content">
                <div style="font-size:24px;margin-bottom:4px;">🖼️</div>
                <div style="font-size:13px;font-weight:600;color:#555;">Click hoặc kéo thả ảnh vào đây</div>
                <div style="font-size:11px;color:#999;margin-top:2px;">JPG, PNG, WEBP</div>
              </div>
            </div>
          </div>

          <div>
            <div class="gh-lbl">Danh sách Nhân viên <span class="gh-req">*</span></div>
            <div style="margin-bottom:8px;">
              <textarea id="gh-ids-paste" class="gh-textarea" placeholder="Dán danh sách ID nhân viên, mỗi ID 1 dòng, rồi bấm Thêm vào danh sách"></textarea>
              <button id="gh-ids-add" class="ght-mini" style="margin-top:6px;">➕ Thêm vào danh sách</button>
            </div>
            <div id="gh-emp-table"></div>
            <button class="gh-add-row" id="gh-add-manual" style="margin-top:8px;">+ Thêm 1 nhân viên thủ công</button>
          </div>

          <div id="gh-prog-sec" style="display:none;">
            <div class="gh-lbl">Tiến trình</div>
            <div style="display:flex;justify-content:space-between;font-size:12px;color:#666;margin-bottom:6px;">
              <span id="gh-prog-txt">Đang chuẩn bị...</span><span id="gh-prog-cnt">0 / 0</span>
            </div>
            <div class="gh-prog-wrap"><div class="gh-prog-bar" id="gh-prog-bar" style="width:0%"></div></div>
            <div class="gh-log" id="gh-log" style="margin-top:10px;"></div>
          </div>

          <button class="gh-run" id="gh-run">🚀 Bắt đầu tạo phiếu</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    bindTokenBlock('gh');
    bindMeBlock('gh');

    // ─── ẢNH CHUNG ───
    let sharedFile = null;
    let thumbUrl = null;
    const fileZone = document.getElementById('gh-file-zone');
    const fileInp  = document.getElementById('gh-file-inp');

    function setSharedFile(file) {
      if (!file || !/^image\//.test(file.type)) { alert('Chỉ nhận file ảnh (JPG/PNG/WEBP).'); return; }
      sharedFile = file;
      if (thumbUrl) URL.revokeObjectURL(thumbUrl);   // giải phóng ảnh cũ
      thumbUrl = URL.createObjectURL(file);
      document.getElementById('gh-file-content').innerHTML = `
        <div style="display:flex;align-items:center;gap:12px;justify-content:center;">
          <img src="${thumbUrl}" style="width:56px;height:56px;object-fit:cover;border-radius:8px;border:1.5px solid #eee;" />
          <div style="text-align:left;">
            <div style="font-size:13px;font-weight:700;color:#e8471a;">${escHtml(file.name)}</div>
            <div style="font-size:11px;color:#999;">${(file.size / 1024).toFixed(1)} KB · Click để đổi ảnh</div>
          </div>
        </div>`;
      fileZone.style.borderColor = '#22c55e';
      fileZone.style.background = '#f0fdf4';
    }
    fileZone.addEventListener('click', () => fileInp.click());
    fileZone.addEventListener('dragover', e => { e.preventDefault(); fileZone.style.borderColor = '#e8471a'; });
    fileZone.addEventListener('dragleave', () => { fileZone.style.borderColor = sharedFile ? '#22c55e' : '#d1d5db'; });
    fileZone.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files[0]) setSharedFile(e.dataTransfer.files[0]); });
    fileInp.addEventListener('change', () => { if (fileInp.files[0]) setSharedFile(fileInp.files[0]); });

    // ─── DÒNG NHÂN VIÊN ───
    let rowCounter = 0;
    function addEmpRow(empId = '') {
      const id = 'row-' + (++rowCounter);
      const row = document.createElement('div');
      row.className = 'gh-emp-row';
      row.dataset.rowId = id;
      row.innerHTML = `
        <div class="gh-emp-left">
          <input class="gh-inp gh-emp-id-inp" style="font-family:monospace;" placeholder="ID nhân viên" value="${escHtml(empId)}" />
          <div class="gh-emp-status" id="status-${id}">Chờ xử lý</div>
        </div>
        <button class="gh-upload-btn" data-action="remove" style="color:#f87171;border-color:#fecaca;" title="Xoá">🗑</button>`;
      row.querySelector('[data-action=remove]').addEventListener('click', () => row.remove());
      const inp = row.querySelector('.gh-emp-id-inp');
      inp.addEventListener('change', () => { row._emp = null; queueVerify(row); });
      document.getElementById('gh-emp-table').appendChild(row);
      if (empId) queueVerify(row);
      return row;
    }

    // Xác minh tuần tự để không bắn hàng loạt request
    let _verifyChain = Promise.resolve();
    function queueVerify(row) {
      _verifyChain = _verifyChain.then(() => verifyRow(row)).catch(() => {});
      return _verifyChain;
    }

    async function verifyRow(row) {
      if (!row.isConnected) return null;
      const inp = row.querySelector('.gh-emp-id-inp');
      const statusEl = document.getElementById('status-' + row.dataset.rowId);
      const empId = inp.value.trim();
      if (!empId) { statusEl.textContent = 'Chờ xử lý'; return null; }
      if (!tok()) { statusEl.textContent = '⏳ Chưa có token — sẽ kiểm tra khi có token'; return null; }
      statusEl.textContent = '🔍 Đang kiểm tra...';
      row.classList.remove('uploaded', 'error');
      try {
        const emp = await resolveEmployee(empId);
        row._emp = emp;
        statusEl.innerHTML = `✅ <b>${escHtml(emp.name)}</b> · ${escHtml(emp.jtName || emp.jtCode)} · ${escHtml(emp.deptName || emp.deptCode)}`
          + (emp.mgrCode ? '' : ' · <span style="color:#d97706">⚠ thiếu cấp trên</span>')
          + ' · <span style="color:#166534">👥 thuộc quyền (cấp ' + emp.mgrLevel + ')</span>';
        inp.classList.add('ok'); inp.classList.remove('err');
        return emp;
      } catch (e) {
        row._emp = null;
        statusEl.textContent = '❌ ' + e.message;
        inp.classList.add('err'); inp.classList.remove('ok');
        row.classList.add('error');
        return null;
      }
    }

    // Token mới → kiểm tra lại các dòng chưa xác minh / lỗi
    function reverifyPending() {
      document.querySelectorAll('.gh-emp-row').forEach(r => {
        if (!r._emp && r.querySelector('.gh-emp-id-inp').value.trim()) queueVerify(r);
      });
    }
    onTokenChange(t => { if (t) reverifyPending(); });
    meListeners.push(() => document.querySelectorAll('.gh-emp-row:not(.uploaded)').forEach(r => { r._emp = null; if (r.querySelector('.gh-emp-id-inp').value.trim()) queueVerify(r); }));

    document.getElementById('gh-ids-add').addEventListener('click', () => {
      const raw = document.getElementById('gh-ids-paste').value.trim();
      if (!raw) return;
      const ids = raw.split(/[\n,;\t ]+/).map(s => s.trim()).filter(Boolean);
      const existing = new Set([...document.querySelectorAll('.gh-emp-id-inp')].map(i => i.value.trim()));
      let added = 0;
      for (const id of ids) if (!existing.has(id)) { existing.add(id); addEmpRow(id); added++; }
      if (added) document.getElementById('gh-ids-paste').value = '';
    });
    document.getElementById('gh-add-manual').addEventListener('click', () => addEmpRow());

    fab.addEventListener('click', () => { overlay.classList.add('open'); fireTokenChange(); verifyToken(); renderTokenBadge('gh'); });
    document.getElementById('gh-close').addEventListener('click', () => overlay.classList.remove('open'));
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.classList.remove('open'); });

    function log(msg, type = '') {
      const el = document.getElementById('gh-log');
      const line = document.createElement('div');
      if (type) line.className = type;
      line.textContent = msg;
      el.appendChild(line); el.scrollTop = el.scrollHeight;
    }
    function setProgress(done, total) {
      const pct = total ? Math.round(done / total * 100) : 0;
      document.getElementById('gh-prog-bar').style.width = pct + '%';
      document.getElementById('gh-prog-cnt').textContent = `${done} / ${total}`;
    }

    // ─── UPLOAD ẢNH ───
    async function uploadFile(file) {
      const tokenRes = await gmFetch('POST', `${BASE}/gen-upload-token`, { is_public: false });
      if (tokenRes.code !== 200) throw new Error(`gen-upload-token: ${tokenRes.message}`);
      const uploadToken = tokenRes.data.token;
      const fd = new FormData();
      fd.append('files', file, file.name);
      const upRes = await gmUpload(`${FILE_BASE}/files/upload?token=${encodeURIComponent(uploadToken)}`, fd);
      if (upRes.code !== 200 || !upRes.data?.[0]?.data?._id)
        throw new Error(`Upload file: ${upRes.message || JSON.stringify(upRes.data?.[0])}`);
      return upRes.data[0].data._id;
    }

    // ─── TRA CỨU NV ───
    function empKey(e) { return String(e?.code ?? e?.employee_id ?? '').trim(); }

    // Khớp CHÍNH XÁC mã NV qua `search_text`; trùng nhiều hồ sơ → dừng
    async function findEmployee(empId) {
      const id = String(empId).trim();
      if (!/^\d{5,10}$/.test(id)) throw new Error(`ID "${id}" sai định dạng (5–10 chữ số)`);
      const res = await gmFetch('POST', `${BASE}/master-data/get`, {
        flow_id: FLOW_ID, property_command: 'id_nhan_vien',
        value_type: 'single_employee', section_id: SECTION_NV, search_text: id,
      });
      if (res.code !== 200) throw new Error(`master-data/get: ${res.message}`);
      const hits = pickList(res).filter(e => empKey(e) === id);
      if (!hits.length) throw new Error(`Không tìm thấy NV có ID ${id}`);
      if (hits.length > 1) throw new Error(`Mã ${id} trả về ${hits.length} hồ sơ — kiểm tra lại với C&B`);
      const name = empName(hits[0]).replace(new RegExp('^' + id + '\\s*-\\s*'), '');
      return { code: empKey(hits[0]), name };
    }

    function infoByEmp(command, valueType, empCode) {
      return gmFetch('POST', `${BASE}/master-data/info-by-employee`, {
        flow_id: FLOW_ID, section_id: SECTION_NV,
        property_command: command, value_type: valueType,
        ref_property_id: REF_PROP_ID, employee_id: String(empCode),
      });
    }

    // NV + chức danh + đơn vị + cấp trên. Thiếu chức danh/đơn vị → lỗi, KHÔNG tạo phiếu
    async function resolveEmployee(empId) {
      const emp = await findEmployee(empId);
      const [jtRes, deptRes, mgrRes] = await Promise.all([
        infoByEmp('chuc_danh_cua_nhan_vien',          'job_title_by_employee_id',  emp.code),
        infoByEmp('don_vi_lam_viec',                  'department_by_employee_id', emp.code),
        infoByEmp('cap_tren_truc_tiep_cua_nhan_vien', 'manager_by_employee_id',    emp.code),
      ]);
      Object.assign(emp, {
        jtCode: pickCode(jtRes),     jtName: pickName(jtRes),
        deptCode: pickCode(deptRes), deptName: pickName(deptRes),
        mgrCode: pickCode(mgrRes),   mgrName: pickName(mgrRes),
      });
      if (!emp.jtCode || !emp.deptCode)
        throw new Error(`${emp.code} - ${emp.name}: thiếu ${[!emp.jtCode && 'chức danh', !emp.deptCode && 'đơn vị'].filter(Boolean).join(', ')}`);
      emp.mgrLevel = (await ensureManagedByMe(emp.code, emp.name)).level;   // không thuộc quyền → throw
      return emp;
    }

    // ─── TẠO PHIẾU 1 NV ───
    async function createForm(emp, reason, fileId) {
      const empCode = emp.code, jtCode = emp.jtCode, deptCode = emp.deptCode, mgrCode = emp.mgrCode || '';
      log(`  👤 ${emp.code} - ${emp.name} | chức danh=${jtCode} | đơn vị=${deptCode} | cấp trên=${mgrCode}`, 'inf');

      await gmFetch('POST', `${BASE}/form/check-show-properties`, {
        flow_id: FLOW_ID,
        form_data: [
          { command: 'id_nhan_vien',                     value: [[empCode]],  value_type: 'single_employee' },
          { command: 'chuc_danh_cua_nhan_vien',          value: [[jtCode]],   value_type: 'job_title_by_employee_id' },
          { command: 'don_vi_lam_viec',                  value: [[deptCode]], value_type: 'department_by_employee_id' },
          { command: 'cap_tren_truc_tiep_cua_nhan_vien', value: [[mgrCode]],  value_type: 'manager_by_employee_id' },
          { command: 'ly_do_mien_phat',                  value: [[reason]],   value_type: 'text_line' },
          { command: 'hinh_anh',                         value: [[fileId]],   value_type: 'file_upload' },
        ],
      });

      const formData = [
        { command: 'id_nhan_vien',                     value: [[empCode]],  order_number: 1, value_type: 'single_employee',           section_id: SECTION_NV },
        { command: 'chuc_danh_cua_nhan_vien',          value: [[jtCode]],   order_number: 2, value_type: 'job_title_by_employee_id',  section_id: SECTION_NV },
        { command: 'don_vi_lam_viec',                  value: [[deptCode]], order_number: 3, value_type: 'department_by_employee_id', section_id: SECTION_NV },
        { command: 'cap_tren_truc_tiep_cua_nhan_vien', value: [[mgrCode]],  order_number: 4, value_type: 'manager_by_employee_id',    section_id: SECTION_NV },
        { command: 'ly_do_mien_phat',                  value: [[reason]],   order_number: 1, value_type: 'text_line',                 section_id: SECTION_LD },
        { command: 'hinh_anh',                         value: [[fileId]],   order_number: 2, value_type: 'file_upload',               section_id: SECTION_LD },
      ];

      const approveRes = await gmFetch('POST', `${BASE}/form/all-by-apply-condition`, { flow_id: FLOW_ID, form_data: formData });
      if (approveRes.code !== 200) throw new Error(approveRes.message || 'Không lấy được vòng duyệt');
      const rounds = (approveRes.data || []).filter(r => r.approve_round);
      const approvedActions = rounds.filter(r => r.is_apply).map(r => ({
        approved_round_id:  r.approve_round._id,
        approved_type:      r.approve_round.approved_type,
        is_apply:           true,
        is_duplicate:       false,
        name:               r.approve_round.name,
        level:              r.approve_round.level,
        action_employee_id: r.approve_round.approved_employee_ids?.[0] || null,
        status:             'created',
        eta_hour:           r.approve_round.eta_hour,
        eta_type:           r.approve_round.eta_type,
      }));
      const notifyIds = [...new Set([
        mgrCode && Number(mgrCode),
        ...rounds.flatMap(r => r.approve_round.approved_employee_ids || []),
      ])].filter(n => n && !isNaN(n));

      const createRes = await gmFetch('POST', `${BASE}/form/create`, {
        flow_id: FLOW_ID, form_data: formData,
        approved_actions: approvedActions, notify_employee_ids: notifyIds, approve_type: 'all_level',
      });
      if (createRes.code !== 200) throw new Error(createRes.message || 'Lỗi tạo phiếu');
      return createRes.data?.code || '(ok)';
    }

    // ─── CHẠY ───
    document.getElementById('gh-run').addEventListener('click', async () => {
      const reason = document.getElementById('gh-reason').value.trim();
      if (!reason)     { alert('Vui lòng nhập lý do miễn phạt!'); return; }
      if (!tok() || !(await verifyToken())) { alert('Token chưa hợp lệ! Vào mục Form trên noibo (mở 1 phiếu bất kỳ) để đăng nhập, rồi bấm lại.'); return; }
      if (!sharedFile) { alert('Vui lòng chọn ảnh minh chứng!'); return; }
      if (!getMe())    { alert('Nhập Mã NV của bạn ở mục 👤 trước — tool dùng để kiểm tra NV có thuộc quyền quản lý không.'); return; }

      const entries = [...document.querySelectorAll('.gh-emp-id-inp')]
        .map(inp => ({ empId: inp.value.trim(), row: inp.closest('.gh-emp-row') }))
        .filter(e => e.empId && !e.row.classList.contains('uploaded')); // bỏ dòng đã tạo phiếu → tránh tạo trùng khi "Chạy lại"
      if (!entries.length) { alert('Không còn nhân viên nào cần tạo phiếu!'); return; }
      if (!confirm(`Tạo ${entries.length} phiếu miễn phạt check-in?\nLý do: ${reason}\nẢnh: ${sharedFile.name}`)) return;

      const runBtn = document.getElementById('gh-run');
      runBtn.disabled = true; runBtn.textContent = '⏳ Đang xử lý...';
      document.getElementById('gh-prog-sec').style.display = 'block';
      document.getElementById('gh-log').innerHTML = '';
      setProgress(0, entries.length);
      let success = 0, failed = 0;

      for (let i = 0; i < entries.length; i++) {
        const { empId, row } = entries[i];
        const statusEl = document.getElementById('status-' + row.dataset.rowId);
        document.getElementById('gh-prog-txt').textContent = `Đang xử lý NV ${empId}...`;
        log(`━━ [${i + 1}/${entries.length}] NV ${empId} ━━`, 'wrn');
        try {
          let emp = row._emp && row._emp.code === empId ? row._emp : null;
          if (!emp) { log('  🔍 Tra cứu NV...', 'inf'); emp = await resolveEmployee(empId); row._emp = emp; }
          await ensureManagedByMe(emp.code, emp.name);
          log('  📤 Upload ảnh...', 'inf');
          const fileId = await uploadFile(sharedFile);
          log(`  ✅ file_id: ${fileId}`, 'ok');
          const code = await createForm(emp, reason, fileId);
          log(`  🎉 Thành công — Mã phiếu: ${code}`, 'ok');
          row.classList.add('uploaded'); row.classList.remove('error');
          statusEl.textContent = `🎉 ${emp.name} · Mã phiếu: ${code}`;
          success++;
        } catch (e) {
          log(`  ❌ Thất bại: ${e.message}`, 'err');
          row.classList.add('error'); row.classList.remove('uploaded');
          statusEl.textContent = `❌ ${e.message}`;
          failed++;
        }
        setProgress(i + 1, entries.length);
        if (i < entries.length - 1) await new Promise(r => setTimeout(r, 500));
      }
      document.getElementById('gh-prog-txt').textContent = 'Hoàn thành!';
      log('━'.repeat(40));
      log(`🏁 Kết quả: ${success} thành công, ${failed} thất bại / ${entries.length} NV`, failed === 0 ? 'ok' : 'wrn');
      runBtn.disabled = false;
      runBtn.textContent = failed ? '🔄 Chạy lại các dòng lỗi' : '🚀 Bắt đầu tạo phiếu';
    });
  }

  // ════════════════════════════════════════════════════════════════════════════
  // TOOL 2 — NGHỈ VIỆC HÀNG LOẠT
  // ════════════════════════════════════════════════════════════════════════════
  function initNghiViec() {
    const FLOW_ID = '652fbcb7abc9f3fa1e0f3af4';
    const SECTION_CHUNG = '652fbcb7f1758295022fc387';
    const SECTION_NV = '652fbe0babc9f3fa1e0f3af8';

    const FILL_BY_COMMAND = {
      id_nhan_vien_nghi_viec: 'employee',
      don_vi: 'dept',
      chuc_danh: 'job',
      ngay_vao_lam: 'join',
      nguoi_tao_yeu_cau_nghi_viec_la: 'creator',
      ngay_bat_dau_nghi_viec: 'start',
      ly_do_nghi_viec: 'reason',
      so_dien_thoai_nhan_ho_so_sau_khi_nghi_viec: 'phone',
      ten_nguoi_nhan_ho_so: 'receiver',
      dia_chi_nhan_ho_so_sau_khi_nghi_viec_vui_long_ghi_ro_dia_chi_nha_phuong_xa_quan_huyen_tinh: 'street',
      dia_chi_nhan_ho_so__phuongxa: 'ward',
      dia_chi_nhan_ho_so__quanhuyen: 'district',
      dia_chi_nhan_ho_so__tinhthanh_pho: 'province',
    };

    const FALLBACK_PROPS = [
      { command: 'id_nhan_vien_nghi_viec', value_type: 'single_employee', section_id: SECTION_CHUNG, order_number: 1 },
      { command: 'don_vi', value_type: 'department_by_employee_id', section_id: SECTION_CHUNG, order_number: 2 },
      { command: 'chuc_danh', value_type: 'job_title_by_employee_id', section_id: SECTION_CHUNG, order_number: 3 },
      { command: 'ngay_vao_lam', value_type: 'date', section_id: SECTION_CHUNG, order_number: 4 },
      { command: 'nguoi_tao_yeu_cau_nghi_viec_la', value_type: 'single_select', section_id: SECTION_CHUNG, order_number: 5 },
      { command: 'ngay_bat_dau_nghi_viec', value_type: 'date', section_id: SECTION_NV, order_number: 1 },
      { command: 'ly_do_nghi_viec', value_type: 'text_line', section_id: SECTION_NV, order_number: 2 },
      { command: 'so_dien_thoai_nhan_ho_so_sau_khi_nghi_viec', value_type: 'text_line', section_id: SECTION_NV, order_number: 3 },
      { command: 'ten_nguoi_nhan_ho_so', value_type: 'text_line', section_id: SECTION_NV, order_number: 4 },
      { command: 'dia_chi_nhan_ho_so_sau_khi_nghi_viec_vui_long_ghi_ro_dia_chi_nha_phuong_xa_quan_huyen_tinh', value_type: 'text_line', section_id: SECTION_NV, order_number: 5 },
      { command: 'dia_chi_nhan_ho_so__phuongxa', value_type: 'text_line', section_id: SECTION_NV, order_number: 6 },
      { command: 'dia_chi_nhan_ho_so__quanhuyen', value_type: 'text_line', section_id: SECTION_NV, order_number: 7 },
      { command: 'dia_chi_nhan_ho_so__tinhthanh_pho', value_type: 'text_line', section_id: SECTION_NV, order_number: 8 },
    ];

    // Ánh xạ theo NHÃN trên form (không tin command) — giữ nguyên từ v1.1.0
    const FIELD_SPECS = [
      { fill: 'employee', label: 'Nhân viên nghỉ việc', aliases: ['nhan vien nghi viec', 'id nhan vien nghi viec'] },
      { fill: 'dept', label: 'Đơn vị', aliases: ['don vi'] },
      { fill: 'job', label: 'Chức danh', aliases: ['chuc danh'] },
      { fill: 'join', label: 'Ngày vào làm', aliases: ['ngay vao lam'] },
      { fill: 'creator', label: 'Người tạo yêu cầu nghỉ việc là', aliases: ['nguoi tao yeu cau nghi viec la', 'nguoi tao yeu cau nghi viec'] },
      { fill: 'start', label: 'Ngày bắt đầu nghỉ việc', aliases: ['ngay bat dau nghi viec'] },
      { fill: 'reason', label: 'Lý do nghỉ việc', aliases: ['ly do nghi viec'] },
      { fill: 'phone', label: 'SĐT nhận hồ sơ', aliases: ['so dien thoai nhan ho so sau khi nghi viec', 'so dien thoai nhan ho so'] },
      { fill: 'receiver', label: 'Tên người nhận hồ sơ', aliases: ['ten nguoi nhan ho so'] },
      { fill: 'street', label: 'Số nhà, Tên đường', aliases: ['dia chi nhan ho so so nha ten duong'] },
      { fill: 'ward', label: 'Phường/Xã', aliases: ['dia chi nhan ho so phuong xa'] },
      { fill: 'district', label: 'Quận/Huyện', aliases: ['dia chi nhan ho so quan huyen'] },
      { fill: 'province', label: 'Tỉnh/Thành phố', aliases: ['dia chi nhan ho so tinh thanh pho'] },
    ];
    const CREATOR_SECTIONS = [SECTION_CHUNG, SECTION_NV];

    const LABEL_MAP = [
      ['ngay lam viec cuoi cung', 'lastDay'], ['ngay cuoi cung lam viec', 'lastDay'], ['ngay lam viec cuoi', 'lastDay'],
      ['nguoi tao yeu cau nghi viec la', 'creator'], ['nguoi tao yeu cau nghi viec', 'creator'], ['nguoi tao yeu cau', 'creator'], ['nguoi tao', 'creator'],
      ['so dien thoai nhan ho so sau khi nghi viec', 'phone'], ['so dien thoai nhan ho so', 'phone'], ['sdt nhan ho so', 'phone'], ['so dien thoai', 'phone'], ['sdt', 'phone'],
      ['ten nguoi nhan ho so', 'receiver'], ['nguoi nhan ho so', 'receiver'],
      ['ly do nghi viec', 'reason'], ['ly do', 'reason'],
      ['dia chi nhan ho so so nha ten duong', 'street'], ['so nha ten duong', 'street'], ['so nha duong', 'street'], ['so nha', 'street'],
      ['phuong xa', 'ward'], ['phuong', 'ward'],
      ['quan huyen', 'district'],
      ['tinh thanh pho', 'province'], ['tinh thanh', 'province'], ['thanh pho', 'province'],
      ['don vi', 'unit'], ['buu cuc', 'unit'],
      ['ho va ten', 'name'], ['ho ten', 'name'],
      ['danh sach nguoi theo doi', 'followers'], ['nguoi theo doi', 'followers'],
      ['id nhan vien nghi viec', 'id'], ['nhan vien nghi viec', 'id'], ['id nhan vien', 'id'], ['ma nhan vien', 'id'], ['ma nv', 'id'], ['id', 'id'],
    ];

    // ─── SỔ ĐỊA CHỈ NHẬN HỒ SƠ (nhiều địa chỉ, lưu GM_setValue, dùng mãi về sau) ───
    // Cấu trúc: { list:[{id,name,receiver,phone,street,ward,district,province}], defaultId, autoFill }
    const BOOK_KEY = 'ghn_nv_addr_book_v2';
    const OLD_KEY  = 'ghn_nv_default_addr_v1';   // bản v3.2.0 chỉ lưu 1 địa chỉ → tự chuyển sang sổ
    const DEF_FIELDS = [
      ['receiver', 'Tên người nhận hồ sơ', 'VD: Phan Văn Quân'],
      ['phone', 'SĐT nhận hồ sơ', 'VD: 0901234567'],
      ['street', 'Số nhà, Tên đường', 'VD: 85-87 Nguyễn Tất Thành', 'full'],
      ['ward', 'Phường/Xã', ''],
      ['district', 'Quận/Huyện', ''],
      ['province', 'Tỉnh/Thành phố', '', 'full'],
    ];
    function gmGet(k) {
      let raw = null;
      try { raw = GM_getValue(k, null); } catch (e) { /* GM không hỗ trợ */ }
      if (raw == null) { try { raw = localStorage.getItem(k); } catch (e) { /* bỏ qua */ } }
      try { return typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return null; }
    }
    function gmSet(k, o) {
      const s = JSON.stringify(o);
      try { GM_setValue(k, s); } catch (e) { localStorage.setItem(k, s); }
    }
    function newAddrId() { return 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
    function pickAddrFields(o) {
      const a = {};
      for (const [k] of DEF_FIELDS) a[k] = String((o && o[k]) || '').trim();
      return a;
    }
    function addrMissing(a) { return DEF_FIELDS.filter(([k]) => !String((a && a[k]) || '').trim()).map(f => f[1]); }
    function addrLine(a) { return [a.street, a.ward, a.district, a.province].filter(Boolean).join(', '); }
    function addrLabel(a) { return a.name || [a.ward, a.district].filter(Boolean).join(', ') || a.street || '(chưa đặt tên)'; }

    function loadBook() {
      let b = gmGet(BOOK_KEY);
      if (!b || !Array.isArray(b.list)) {
        b = { list: [], defaultId: '', autoFill: true };
        const old = gmGet(OLD_KEY);                       // chuyển địa chỉ cũ (v3.2.0) vào sổ
        if (old && !addrMissing(old).length) {
          const a = Object.assign({ id: newAddrId(), name: 'Địa chỉ mặc định' }, pickAddrFields(old));
          b.list.push(a); b.defaultId = a.id; b.autoFill = old.enabled !== false;
          gmSet(BOOK_KEY, b);
        }
      }
      if (b.autoFill == null) b.autoFill = true;
      if (!b.list.some(a => a.id === b.defaultId)) b.defaultId = b.list[0] ? b.list[0].id : '';
      return b;
    }
    function saveBook(b) { gmSet(BOOK_KEY, b); }
    function findAddr(id) { return id ? loadBook().list.find(a => a.id === id) || null : null; }

    let propCache = null;
    let parsedRows = [];
    let filterToken = 0;

    // Token đổi → cấu hình form nạp lại (tránh cache kết quả lỗi từ token sai)
    onTokenChange(() => { propCache = null; });

    const fab = document.createElement('button');
    fab.id = 'ghn-nv-fab'; fab.title = 'Tạo phiếu nghỉ việc hàng loạt'; fab.textContent = '📤';
    document.body.appendChild(fab);

    const formInputs = `<label class="full">Tên gợi nhớ (không bắt buộc)<input class="ght-inp nv-af" data-k="name" placeholder="VD: BC Liên Bảo / Kho Vĩnh Yên" /></label>`
      + DEF_FIELDS.map(([k, label, ph, cls]) =>
        `<label class="${cls || ''}">${escHtml(label)} <span style="color:#e8471a">*</span><input class="ght-inp nv-af" data-k="${k}" placeholder="${escHtml(ph || '')}" /></label>`).join('');

    const overlay = document.createElement('div');
    overlay.id = 'ghn-nv-overlay';
    overlay.innerHTML = `
      <div id="ghn-nv-panel">
        <div class="nv-hdr">
          <div class="nv-logo">NV</div>
          <div>
            <div class="nv-title">Nghỉ Việc Hàng Loạt</div>
            <div class="nv-sub">[HR] Quy Trình Nghỉ Việc · <b style="color:#b45309">v3.2.0</b></div>
          </div>
          <button class="nv-x" id="nv-close">✕</button>
        </div>
        <div class="nv-body">
          <div>${tokenBlockHtml('nv')}${meBlockHtml('nv')}</div>

          <div class="nv-def" id="nv-addr-box">
            <div class="nv-addr-head">
              <span>📍 Sổ địa chỉ nhận hồ sơ <span id="nv-addr-count" style="font-weight:600;color:#888;"></span></span>
              <label style="font-size:12px;font-weight:600;color:#555;display:flex;gap:6px;align-items:center;">
                <input type="checkbox" id="nv-addr-auto" /> Tự gán địa chỉ ⭐ mặc định khi text thiếu
              </label>
            </div>
            <div id="nv-addr-list" class="nv-addr-list"></div>
            <div style="padding:0 12px 12px;" id="nv-addr-new-wrap">
              <button class="nv-btn" id="nv-addr-new">➕ Thêm địa chỉ mới</button>
            </div>
            <div id="nv-addr-form" style="display:none;">
              <div class="nv-lbl" id="nv-addr-form-title" style="padding:0 12px;">Thêm địa chỉ mới</div>
              <div class="nv-def-grid">${formInputs}</div>
              <div class="nv-def-foot">
                <button class="nv-btn primary" id="nv-af-save">💾 Lưu địa chỉ</button>
                <button class="nv-btn" id="nv-af-pull">📥 Lấy từ text đã dán</button>
                <button class="nv-btn" id="nv-af-cancel">Huỷ</button>
                <label style="font-size:12px;display:flex;gap:6px;align-items:center;margin-left:auto;">
                  <input type="checkbox" id="nv-af-default" /> Đặt làm ⭐ mặc định
                </label>
              </div>
            </div>
          </div>

          <div class="nv-creator">
            <span class="nv-lbl" style="margin:0;">Người tạo yêu cầu nghỉ việc là</span>
            <label><input type="radio" name="nv-creator" value="Quản lý trực tiếp" /> Quản lý trực tiếp</label>
            <label><input type="radio" name="nv-creator" value="Nhân viên" /> Nhân viên</label>
          </div>

          <div>
            <div class="nv-lbl">Dữ liệu dán vào</div>
            <textarea id="nv-paste" class="nv-ta" placeholder="Dán ID nhân viên, mỗi dòng 1 ID (có thể kèm ngày làm việc cuối). Phía trên ghi chung các dòng: Lý do nghỉ việc / Ngày làm việc cuối cùng"></textarea>
            <div class="nv-rowbtns" style="margin-top:8px;">
              <button class="nv-btn" id="nv-filter">Lọc dữ liệu</button>
            </div>
            <div id="nv-filter-sum" style="font-size:12px;color:#666;margin-top:6px;"></div>
          </div>

          <div id="nv-map"></div>
          <div id="nv-bulk"></div>
          <div id="nv-list" class="nv-list"></div>

          <div id="nv-prog-sec" style="display:none;">
            <div class="nv-lbl">Tiến trình</div>
            <div style="display:flex;justify-content:space-between;font-size:12px;color:#666;margin-bottom:6px;">
              <span id="nv-prog-txt">Đang chuẩn bị...</span><span id="nv-prog-cnt">0 / 0</span>
            </div>
            <div class="nv-prog-wrap"><div class="nv-prog-bar" id="nv-prog-bar" style="width:0%"></div></div>
            <div class="nv-log" id="nv-log" style="margin-top:10px;"></div>
          </div>

          <button class="nv-run" id="nv-run" disabled>Tạo phiếu các dòng đã lọc</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    bindTokenBlock('nv');
    bindMeBlock('nv');

    // ─── UI SỔ ĐỊA CHỈ ───
    let editingId = null;   // null = đóng form · '' = thêm mới · id = đang sửa

    function readForm() {
      const o = {};
      overlay.querySelectorAll('.nv-af').forEach(inp => { o[inp.dataset.k] = inp.value.trim(); });
      return o;
    }
    function fillForm(a) {
      overlay.querySelectorAll('.nv-af').forEach(inp => { inp.value = (a && a[inp.dataset.k]) || ''; });
    }
    // Mở form thêm/sửa; sổ trống → luôn mở form
    function openForm(id) {
      const book = loadBook();
      editingId = id;
      const a = id ? book.list.find(x => x.id === id) : null;
      fillForm(a);
      document.getElementById('nv-af-default').checked = a ? book.defaultId === a.id : !book.list.length;
      document.getElementById('nv-addr-form-title').textContent = a ? 'Sửa địa chỉ: ' + addrLabel(a) : 'Thêm địa chỉ mới';
      renderBook();
      const first = overlay.querySelector('.nv-af');
      if (first) first.focus();
    }
    function closeForm() { editingId = null; renderBook(); }

    function renderBook() {
      const book = loadBook();
      const formOpen = editingId !== null || !book.list.length;
      document.getElementById('nv-addr-form').style.display = formOpen ? 'block' : 'none';
      document.getElementById('nv-addr-new-wrap').style.display = formOpen ? 'none' : 'block';
      document.getElementById('nv-af-cancel').style.display = book.list.length ? '' : 'none';
      document.getElementById('nv-addr-auto').checked = book.autoFill !== false;
      document.getElementById('nv-addr-count').textContent = book.list.length ? '· ' + book.list.length + ' địa chỉ' : '· chưa có địa chỉ';
      const listEl = document.getElementById('nv-addr-list');
      listEl.innerHTML = book.list.map(a => {
        const isDef = a.id === book.defaultId;
        return `<div class="nv-addr-item${isDef ? ' def' : ''}${a.id === editingId ? ' editing' : ''}">
          <div style="flex:1;min-width:0;">
            <div class="nv-addr-name">${isDef ? '⭐ ' : ''}${escHtml(addrLabel(a))}${isDef ? ' <span class="nv-tag">Mặc định</span>' : ''}</div>
            <div class="nv-addr-sub">${escHtml(a.receiver)} · ${escHtml(a.phone)}</div>
            <div class="nv-addr-sub">${escHtml(addrLine(a))}</div>
          </div>
          <div class="nv-addr-act">
            ${isDef ? '' : `<button class="ght-mini" data-act="def" data-id="${a.id}" title="Đặt làm mặc định">⭐</button>`}
            <button class="ght-mini" data-act="edit" data-id="${a.id}" title="Sửa">✏️</button>
            <button class="ght-mini" data-act="del" data-id="${a.id}" title="Xoá">🗑</button>
          </div>
        </div>`;
      }).join('');
      listEl.querySelectorAll('button[data-act]').forEach(b => b.addEventListener('click', () => {
        const id = b.dataset.id;
        if (b.dataset.act === 'edit') return openForm(id);
        const bk = loadBook();
        if (b.dataset.act === 'def') { bk.defaultId = id; saveBook(bk); renderBook(); return; }
        const a = bk.list.find(x => x.id === id);
        if (!a || !confirm('Xoá địa chỉ "' + addrLabel(a) + '"?')) return;
        bk.list = bk.list.filter(x => x.id !== id);
        if (bk.defaultId === id) bk.defaultId = bk.list[0] ? bk.list[0].id : '';
        saveBook(bk);
        if (editingId === id) editingId = null;
        onBookChanged(id);
      }));
    }

    // Sổ thay đổi → cập nhật lại các NV đang dùng địa chỉ đó (không bắt lọc lại)
    function onBookChanged(removedId) {
      for (const rec of parsedRows) {
        if (rec.status === 'done') continue;
        if (removedId && rec.addrId === removedId) rec.addrId = '';
        applyAddr(rec); recomputeStatus(rec);
      }
      renderBook(); renderRows();
    }

    document.getElementById('nv-addr-new').addEventListener('click', () => openForm(''));
    document.getElementById('nv-af-cancel').addEventListener('click', closeForm);
    document.getElementById('nv-addr-auto').addEventListener('change', e => {
      const bk = loadBook(); bk.autoFill = e.target.checked; saveBook(bk);
    });
    document.getElementById('nv-af-save').addEventListener('click', () => {
      const o = readForm();
      const miss = addrMissing(o);
      if (miss.length) { alert('Thiếu: ' + miss.join(', ')); return; }
      if (!/^0\d{9,10}$/.test(o.phone.replace(/[\s.]/g, '')) && !confirm('SĐT "' + o.phone + '" có vẻ sai định dạng (0 + 9–10 số). Vẫn lưu?')) return;
      const bk = loadBook();
      let a = editingId ? bk.list.find(x => x.id === editingId) : null;
      if (a) Object.assign(a, pickAddrFields(o), { name: o.name });
      else { a = Object.assign({ id: newAddrId(), name: o.name }, pickAddrFields(o)); bk.list.push(a); }
      if (document.getElementById('nv-af-default').checked || !bk.defaultId) bk.defaultId = a.id;
      saveBook(bk);
      editingId = null;          // lưu xong → ẩn form, chỉ hiện danh sách
      onBookChanged();
    });
    // Lấy SĐT / người nhận / địa chỉ ở phần dòng chung (trước ID đầu tiên) của text đang dán
    document.getElementById('nv-af-pull').addEventListener('click', () => {
      const { shared } = parseText(document.getElementById('nv-paste').value);
      let n = 0;
      overlay.querySelectorAll('.nv-af').forEach(inp => {
        const v = String(shared[inp.dataset.k] || '').trim();
        if (v && inp.dataset.k !== 'name') { inp.value = v; n++; }
      });
      if (!n) alert('Không thấy SĐT / người nhận / địa chỉ ở phần dòng chung (trước dòng ID đầu tiên).');
    });

    // Nội dung dán đổi → kết quả lọc cũ không còn đúng, bắt lọc lại
    function invalidateFilter(msg) {
      filterToken++;
      parsedRows = [];
      renderRows();
      document.getElementById('nv-filter-sum').textContent = msg || '';
    }

    meListeners.push(() => { if (parsedRows.length) invalidateFilter('Đã đổi người dùng — bấm Lọc dữ liệu lại.'); });

    // ─── NGƯỜI TẠO (nút chọn, nhớ lựa chọn lần trước) ───
    const CREATOR_KEY = 'ghn_nv_creator_v1';
    let lastCfg = null;
    function getCreatorChoice() { return gmGet(CREATOR_KEY) || 'Quản lý trực tiếp'; }
    overlay.querySelectorAll('input[name=nv-creator]').forEach(r => {
      r.checked = r.value === getCreatorChoice();
      r.addEventListener('change', () => {
        if (!r.checked) return;
        gmSet(CREATOR_KEY, r.value);
        // Áp ngay cho các NV đã lọc mà text không ghi Người tạo
        for (const rec of parsedRows) {
          if (rec.status === 'done' || !rec.creatorDefault) continue;
          rec.creator = r.value;
          const c = matchCreator(lastCfg && lastCfg.creatorOptions, r.value);
          rec.creatorValue = c.value; rec.creatorLabel = c.label;
          rec.errors = rec.errors.filter(e => !e.startsWith('Người tạo "'));
          if (!c.ok) rec.errors.push('Người tạo "' + r.value + '" không khớp lựa chọn trên form');
          recomputeStatus(rec);
        }
        renderRows();
      });
    });

    // ─── GÁN ĐỊA CHỈ CHO TỪNG NV ───
    // rec.addrId: '' = theo text dán vào · id = địa chỉ trong sổ (thay cả 6 trường)
    function applyAddr(rec) {
      const a = findAddr(rec.addrId);
      if (rec.addrId && !a) rec.addrId = '';
      const src = a || rec.textAddr || {};
      for (const [k] of DEF_FIELDS) rec[k] = String(src[k] || '').trim();
      rec.addrErrors = addrMissing(rec);
    }
    // Trạng thái: bad (lỗi định danh/dữ liệu) · pending (đang tra) · addr (thiếu địa chỉ) · ok · done
    function recomputeStatus(rec) {
      if (rec.status === 'done') return;
      const prev = rec.status;
      if (rec.errors.length) { rec.status = 'bad'; rec.selected = false; }
      else if (!rec.verified) rec.status = 'pending';
      else if (rec.addrErrors.length) { rec.status = 'addr'; rec.selected = false; }
      else { rec.status = 'ok'; if (prev !== 'ok') rec.selected = true; }
    }
    function addrOptions(selId) {
      const bk = loadBook();
      return '<option value="">— Theo text dán vào —</option>' + bk.list.map(a =>
        `<option value="${a.id}" ${a.id === selId ? 'selected' : ''}>${a.id === bk.defaultId ? '⭐ ' : ''}${escHtml(addrLabel(a))} — ${escHtml(addrLine(a))}</option>`).join('');
    }

    renderBook();

    // ─── TIỆN ÍCH CHUỖI / NGÀY ───
    function stripAccents(s) {
      return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
    }
    function normLabel(s) { return stripAccents(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
    const normName = normLabel;

    function matchField(label) {
      const n = normLabel(label);
      if (!n) return null;
      if (n === 'ngay bat dau nghi viec' || n.startsWith('ngay bat dau nghi viec ')) return 'startDay';
      for (const [alias, key] of LABEL_MAP) if (n === alias || n.startsWith(alias + ' ')) return key;
      return null;
    }
    function matchFieldExact(label) {
      const n = normLabel(label);
      if (!n) return null;
      if (n === 'ngay bat dau nghi viec' || n.startsWith('ngay bat dau nghi viec ')) return 'startDay';
      for (const [alias, key] of LABEL_MAP) if (n === alias) return key;
      return null;
    }

    const ID_RE = /^\d{5,10}$/;
    function parseIdValue(v) {
      const raw = String(v || '').trim();
      const m = raw.match(/^(\d+)\s*[-–—]\s*(.+)$/);
      if (m) return { id: m[1], name: m[2].trim(), idOk: ID_RE.test(m[1]) };
      return { id: raw, name: '', idOk: ID_RE.test(raw) };
    }
    function blankRecord() {
      return { id: '', name: '', creator: '', lastDay: '', startDay: '', reason: '', phone: '', receiver: '',
        street: '', ward: '', district: '', province: '', followers: '', unit: '' };
    }
    function toIso(y, m, d) {
      const dt = new Date(y, m - 1, d);
      if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
      return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
    }
    function parseDate(raw) {
      const s = String(raw || '').trim();
      let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
      if (m) return toIso(+m[3], +m[2], +m[1]);
      m = s.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
      if (m) return toIso(+m[1], +m[2], +m[3]);
      return null;
    }
    function addDays(iso, n) {
      const [y, m, d] = iso.split('-').map(Number);
      const dt = new Date(y, m - 1, d);
      dt.setDate(dt.getDate() + n);
      return toIso(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
    }
    function fmtVN(iso) { if (!iso) return ''; const [y, m, d] = iso.split('-'); return d + '/' + m + '/' + y; }
    function normalizeDate(raw) {
      const s = String(raw || '').trim();
      if (!s) return '';
      const iso = parseDate(s);
      if (iso) return iso;
      const m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
      return m ? m[1] + '-' + m[2] + '-' + m[3] : '';
    }

    // Dòng chỉ có mã NV, dạng: "<ID>" · "<ID> dd/mm/yyyy" · "<ID><TAB>Họ tên<TAB>dd/mm/yyyy" (copy từ Excel)
    // Phần còn lại sau mã còn chữ số lạ (VD "31899 05") → KHÔNG nhận, tránh trúng ID người khác
    const DATE_TOKEN_RE = /(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4}|\d{4}[\/\-.]\d{1,2}[\/\-.]\d{1,2})/;
    function parseBareIdLine(line) {
      const m = line.match(/^(?:(?:id|ma nv|mã nv)\s*[:：]?\s*)?(\d{5,10})(?=$|[\s\t,;|:\-–—])(.*)$/i);
      if (!m) return null;
      let rest = m[2];
      let date = '';
      const d = rest.match(DATE_TOKEN_RE);
      if (d) { date = d[1]; rest = rest.replace(d[1], ' '); }
      rest = rest.replace(/[\t,;|:\-–—]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (/\d/.test(rest)) return null;
      return { id: m[1], name: rest, date };
    }

    // Trả thêm `shared` để nút "Lấy từ text đã dán" dùng
    function parseText(raw) {
      const shared = blankRecord();
      const records = [];
      const ignored = [];
      let current = null;
      let pending = null;
      function assign(key, value) {
        if (key === 'id') {
          current = Object.assign(blankRecord(), shared);
          const parsed = parseIdValue(value);
          current.id = parsed.id;
          current.idOk = parsed.idOk;
          if (parsed.name) current.name = parsed.name;
          records.push(current);
          return;
        }
        (current || shared)[key] = value;
      }
      for (const lineRaw of String(raw || '').split(/\r?\n/)) {
        const line = lineRaw.trim();
        if (!line || /^[-—=]{3,}$/.test(line)) { pending = null; continue; }
        if (/^\(.*\)$/.test(line)) continue;            // dòng ghi chú trong ngoặc của mẫu
        const colon = line.match(/^(.+?)\s*[:：]\s*(.*)$/);
        const colonKey = colon ? matchField(colon[1]) : null;
        const exactKey = matchFieldExact(line.replace(/[:：.]+\s*$/, ''));
        if (colonKey || exactKey) {
          const key = colonKey || exactKey;
          const value = colonKey ? colon[2].trim() : '';
          if (value) { pending = null; assign(key, value); } else pending = key;
          continue;
        }
        if (pending) { assign(pending, line); pending = null; continue; }
        const bare = parseBareIdLine(line);
        if (bare) {
          assign('id', bare.id);
          if (bare.name) current.name = bare.name;
          if (bare.date) current.lastDay = bare.date;
          continue;
        }
        ignored.push(line);
      }
      return { records, ignored, shared };
    }

    function strictName(s) { return String(s || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim(); }
    function nameCheck(pasted, system) {
      if (!strictName(pasted) || !strictName(system)) return { ok: false, why: 'Thiếu họ tên để đối chiếu' };
      if (strictName(pasted) === strictName(system)) return { ok: true };
      if (normName(pasted) === normName(system)) return { ok: false, why: 'Tên chỉ khớp khi bỏ dấu — hồ sơ ghi "' + system + '", gõ lại đúng dấu' };
      return { ok: false, why: 'Tên không khớp hồ sơ: ID %ID% là "' + system + '"' };
    }

    function canonCreator(text) {
      const n = normLabel(text);
      if (!n) return '';
      if (n.includes('quan ly') || n === 'qltt' || n === 'ql') return 'quan ly truc tiep';
      if (n.includes('nhan vien') || n === 'nv') return 'nhan vien';
      return n;
    }
    function toOption(o) {
      if (typeof o === 'string') return { label: o, value: o };
      const label = o.name || o.label || o.text || o.title || '';
      const value = o.value != null ? o.value : (o.code != null ? o.code : (o._id || label));
      return { label: String(label || value), value: String(value) };
    }
    function extractOptions(prop) {
      const buckets = [];
      const keys = ['options', 'data_options', 'select_options', 'property_options', 'values', 'items', 'choices'];
      const pull = obj => { if (obj && typeof obj === 'object') for (const k of keys) if (Array.isArray(obj[k])) buckets.push(...obj[k]); };
      pull(prop);
      if (Array.isArray(prop.data)) buckets.push(...prop.data); else pull(prop.data);
      return buckets.map(toOption).filter(o => o.label);
    }
    function matchCreator(options, text) {
      const want = canonCreator(text);
      options = options || [];
      const labelOf = want === 'quan ly truc tiep' ? 'Quản lý trực tiếp' : want === 'nhan vien' ? 'Nhân viên' : String(text || '').trim();
      if (!options.length) return { ok: false, value: '', label: labelOf };
      const hit = options.find(o => {
        const n = canonCreator(o.label) || normLabel(o.label);
        return n === want || normLabel(o.value) === want || normLabel(o.label) === normLabel(text);
      });
      if (!hit) return { ok: false, value: '', label: labelOf };
      return { ok: true, value: hit.value, label: hit.label };
    }

    // Kiểm tra cục bộ 1 dòng. Địa chỉ: text đủ 6 trường → theo text; thiếu → gán địa chỉ ⭐ mặc định (nếu bật)
    function localPrepare(rec, cfg, seen, book) {
      rec.errors = [];
      rec.emp = null;
      rec.verified = false;
      rec.selected = false;
      rec.creatorDefault = false;
      rec.textAddr = pickAddrFields(rec);
      rec.addrId = (addrMissing(rec.textAddr).length && book.autoFill !== false && book.defaultId) ? book.defaultId : '';
      rec.addrAuto = !!rec.addrId;
      applyAddr(rec);
      if (!rec.creator) { rec.creator = getCreatorChoice(); rec.creatorDefault = true; }   // lấy theo nút chọn
      if (!rec.id) rec.errors.push('Thiếu ID');
      else if (!rec.idOk) rec.errors.push('ID "' + rec.id + '" sai định dạng (chỉ gồm 5–10 chữ số)');
      else if (seen.has(rec.id)) rec.errors.push('Trùng ID ' + rec.id);
      else seen.add(rec.id);
      rec.nameFromSys = !String(rec.name || '').trim();   // chỉ dán ID → lấy tên từ hồ sơ
      if (rec.startDay) {
        rec.startDate = parseDate(rec.startDay);
        if (!rec.startDate) rec.errors.push('Ngày bắt đầu nghỉ việc không hợp lệ');
        if (rec.lastDay) rec.lastDate = parseDate(rec.lastDay);
      } else if (rec.lastDay) {
        rec.lastDate = parseDate(rec.lastDay);
        if (!rec.lastDate) rec.errors.push('Ngày làm việc cuối cùng không hợp lệ');
        else rec.startDate = addDays(rec.lastDate, 1);
      } else rec.errors.push('Thiếu ngày làm việc cuối cùng (thêm dòng chung "Ngày làm việc cuối cùng: dd/mm/yyyy" hoặc ghi sau ID)');
      const creator = matchCreator(cfg.creatorOptions, rec.creator);
      rec.creatorValue = creator.value;
      rec.creatorLabel = creator.label;
      if (!creator.ok) rec.errors.push('Người tạo "' + rec.creator + '" không khớp lựa chọn trên form');
      if (!String(rec.reason || '').trim()) rec.errors.push('Thiếu lý do nghỉ việc');
      // Thiếu địa chỉ KHÔNG chặn tra cứu — chọn địa chỉ trong sổ sau khi lọc
      rec.status = '';
      recomputeStatus(rec);
    }

    function empKey(e) { return String((e && (e.code != null ? e.code : e.employee_id)) || '').trim(); }
    function pickScalar(res) {
      const d = Array.isArray(res && res.data) ? res.data[0] : (res && res.data);
      if (d == null || d === '') return '';
      if (typeof d === 'string' || typeof d === 'number') return String(d);
      return String(d.code != null ? d.code : (d.value != null ? d.value : (d.date || d.name || d.label || ''))).trim();
    }
    function propCommand(p) { return (p && (p.command || p.property_command)) || ''; }
    function propLabel(p) { return String((p && (p.name || p.label || p.title || p.display_name)) || '').trim(); }
    function labelMatches(label, aliases) {
      const n = normLabel(label);
      return !!n && aliases.some(a => n === a || n.startsWith(a + ' '));
    }

    async function fetchPropPages(body) {
      const all = [];
      const seen = new Set();
      let offset;
      for (let i = 0; i < 12; i++) {
        const payload = Object.assign({}, body);
        if (offset) payload.offset = offset;
        const res = await gmFetch('POST', BASE + '/property/all', payload);
        if (!res || res.code !== 200) return { ok: false, message: (res && res.message) || 'property/all lỗi', list: all };
        const list = Array.isArray(res.data && res.data.data) ? res.data.data : (Array.isArray(res.data) ? res.data : []);
        let added = 0;
        for (const item of list) {
          const id = item && item._id;
          if (id && seen.has(id)) continue;
          if (id) seen.add(id);
          all.push(item); added++;
        }
        if (!added) break;
        const next = res.data && res.data.last_offset;
        if (!next || next === offset) break;
        offset = next;
      }
      return { ok: true, list: all };
    }

    async function loadCreatorOptions(prop) {
      let opts = extractOptions(prop.raw || prop);
      if (opts.length) return opts;
      try {
        const res = await gmFetch('POST', BASE + '/master-data/get', {
          flow_id: FLOW_ID, property_command: prop.command, value_type: prop.value_type,
          section_id: prop.section_id, search_text: '',
        });
        if (res && res.code === 200) opts = pickList(res).map(toOption).filter(o => o.label);
      } catch (e) { /* để trống → bị chặn ở blockers */ }
      return opts;
    }

    async function loadProps() {
      if (propCache) return propCache;
      if (!tok()) throw new Error('Chưa có token — vào mục Form trên noibo (mở 1 phiếu bất kỳ) để đăng nhập');
      let list = [];
      let fromApi = false;
      let warn = '';
      try {
        const first = await fetchPropPages({ flow_id: FLOW_ID });
        if (first.ok && first.list.some(p => FILL_BY_COMMAND[propCommand(p)])) {
          list = first.list; fromApi = true;
        } else {
          warn = first.ok ? '' : first.message;
          for (const section_id of [SECTION_CHUNG, SECTION_NV]) {
            const part = await fetchPropPages({ flow_id: FLOW_ID, section_id });
            if (part.ok) list = list.concat(part.list); else if (!warn) warn = part.message;
          }
          fromApi = list.some(p => FILL_BY_COMMAND[propCommand(p)]);
        }
      } catch (e) { warn = e.message; }

      const uniq = [];
      const seenId = new Set();
      for (const p of list) {
        const k = (p && p._id) || propCommand(p);
        if (!k || seenId.has(k)) continue;
        seenId.add(k); uniq.push(p);
      }

      const used = new Set();
      const mapping = [];
      const merged = [];
      for (const spec of FIELD_SPECS) {
        const fb = FALLBACK_PROPS.find(f => FILL_BY_COMMAND[f.command] === spec.fill);
        const free = uniq.filter(p => !used.has(p._id || propCommand(p)));
        let cands = free.filter(p => labelMatches(propLabel(p), spec.aliases));
        const inSec = cands.filter(p => CREATOR_SECTIONS.includes(p.section_id));
        if (inSec.length) cands = inSec;
        let api = cands.find(p => propCommand(p) === fb.command) || cands[0];
        let via = api ? 'label' : '';
        if (!api) { api = free.find(p => propCommand(p) === fb.command); via = api ? 'command' : ''; }
        if (api) used.add(api._id || propCommand(api));
        mapping.push({
          fill: spec.fill, label: spec.label,
          formLabel: api ? propLabel(api) : '', command: api ? propCommand(api) : '',
          via, commandDiff: !!(api && propCommand(api) !== fb.command),
        });
        if (!api) continue;
        merged.push({
          fill: spec.fill, label: spec.label, command: propCommand(api), _id: api._id, name: propLabel(api),
          value_type: api.value_type || api.valueType || fb.value_type,
          section_id: api.section_id || fb.section_id,
          order_number: api.order_number || fb.order_number,
          raw: api,
        });
      }

      const missing = mapping.filter(m => !m.via).map(m => m.label);
      const empProp = merged.find(p => p.fill === 'employee');
      const creatorProp = merged.find(p => p.fill === 'creator');
      const creatorOptions = creatorProp ? await loadCreatorOptions(creatorProp) : [];

      const blockers = [];
      if (!fromApi) blockers.push('Không lấy được cấu hình trường từ API' + (warn ? ' (' + warn + ')' : ''));
      if (missing.length) blockers.push('Không tìm thấy trường trên form: ' + missing.join(', '));
      if (creatorProp && !creatorOptions.length) blockers.push('Không đọc được lựa chọn "Người tạo yêu cầu nghỉ việc là"');

      const cfg = {
        fromApi, warn, props: merged, mapping, blockers, ready: blockers.length === 0,
        refId: (empProp && empProp._id) || '',
        refSection: (empProp && empProp.section_id) || SECTION_CHUNG,
        refCommand: (empProp && empProp.command) || 'id_nhan_vien_nghi_viec',
        creator: creatorProp, creatorOptions,
      };
      // Chỉ cache khi lấy được cấu hình — lỗi token/mạng thì lần sau gọi lại
      if (fromApi) propCache = cfg;
      return cfg;
    }

    async function findEmployee(empId) {
      const id = String(empId).trim();
      const cfg = await loadProps();
      const res = await gmFetch('POST', BASE + '/master-data/get', {
        flow_id: FLOW_ID, property_command: cfg.refCommand, value_type: 'single_employee',
        section_id: cfg.refSection, search_text: id,
      });
      if (res.code !== 200) throw new Error('master-data/get: ' + (res.message || ''));
      const hits = pickList(res).filter(e => empKey(e) === id);
      if (!hits.length) throw new Error('Không tìm thấy NV có đúng mã ' + id);
      if (hits.length > 1) throw new Error('Mã ' + id + ' trả về ' + hits.length + ' hồ sơ — không tự chọn, kiểm tra lại với C&B');
      const name = empName(hits[0]).replace(new RegExp('^' + id + '\\s*-\\s*'), '').trim();
      if (!name) throw new Error('Hồ sơ mã ' + id + ' không có họ tên để đối chiếu');
      return { code: empKey(hits[0]), name, raw: hits[0] };
    }

    function infoByEmp(command, valueType, empCode, cfg) {
      return gmFetch('POST', BASE + '/master-data/info-by-employee', {
        flow_id: FLOW_ID, section_id: cfg.refSection, property_command: command, value_type: valueType,
        ref_property_id: cfg.refId, employee_id: String(empCode),
      });
    }

    async function resolveJoin(cfg, empCode) {
      const prop = cfg.props.find(p => p.fill === 'join');
      const types = [prop && prop.value_type, 'date_by_employee_id', 'start_working_date_by_employee_id'];
      const tried = new Set();
      let last = 'không có dữ liệu';
      for (const vt of types) {
        if (!vt || tried.has(vt)) continue;
        tried.add(vt);
        if (!cfg.refId && vt !== (prop && prop.value_type)) continue;
        const res = await infoByEmp((prop && prop.command) || 'ngay_vao_lam', vt, empCode, cfg);
        if (!res || res.code !== 200) { last = (res && res.message) || 'lỗi'; continue; }
        const raw = pickScalar(res);
        const iso = normalizeDate(raw);
        if (iso || raw) return { value: iso || raw, valueType: vt };
        last = 'rỗng';
      }
      throw new Error('Ngày vào làm: ' + last);
    }

    async function resolveEmployee(empId) {
      const cfg = await loadProps();
      const emp = await findEmployee(empId);
      if (!cfg.refId) throw new Error('Chưa lấy được mã trường nhân viên (property/all). ' + (cfg.warn || ''));
      const jobProp = cfg.props.find(p => p.fill === 'job') || {};
      const deptProp = cfg.props.find(p => p.fill === 'dept') || {};
      const [jtRes, deptRes] = await Promise.all([
        infoByEmp(jobProp.command || 'chuc_danh', jobProp.value_type || 'job_title_by_employee_id', emp.code, cfg),
        infoByEmp(deptProp.command || 'don_vi', deptProp.value_type || 'department_by_employee_id', emp.code, cfg),
      ]);
      emp.jtCode = pickCode(jtRes); emp.jtName = pickName(jtRes);
      emp.deptCode = pickCode(deptRes); emp.deptName = pickName(deptRes);
      if (!emp.jtCode || !emp.deptCode) {
        throw new Error('Thiếu ' + [!emp.jtCode && 'chức danh', !emp.deptCode && 'đơn vị'].filter(Boolean).join(', ')
          + (jtRes.code !== 200 ? ' · ' + jtRes.message : '') + (deptRes.code !== 200 ? ' · ' + deptRes.message : ''));
      }
      emp.mgrLevel = (await ensureManagedByMe(emp.code, emp.name)).level;   // không thuộc quyền → throw
      const join = await resolveJoin(cfg, emp.code);
      emp.joinDate = join.value;
      emp.joinType = join.valueType;
      return emp;
    }

    function identityErrors(rec, emp) {
      const errs = [];
      if (emp.code !== rec.id) errs.push('Mã trả về (' + emp.code + ') khác mã nhập (' + rec.id + ')');
      if (!rec.nameFromSys) {
        const nc = nameCheck(rec.name, emp.name);
        if (!nc.ok) errs.push(nc.why.replace('%ID%', rec.id));
      }
      if (String(rec.unit || '').trim()) {
        const want = normName(rec.unit);
        const got = normName(emp.deptName || emp.deptCode || '');
        if (!got || !got.includes(want)) errs.push('Đơn vị không khớp: nhập "' + rec.unit + '", hồ sơ "' + (emp.deptName || emp.deptCode || '?') + '"');
      }
      return errs;
    }

    function followerIds(text) {
      return [...new Set(String(text || '').split(/[^0-9]+/).map(s => s.trim()).filter(s => s.length >= 3))].map(Number);
    }

    function fieldValue(prop, rec, emp) {
      switch (prop.fill) {
        case 'employee': return emp.code;
        case 'dept': return emp.deptCode;
        case 'job': return emp.jtCode;
        case 'join': return emp.joinDate;
        case 'creator': return rec.creatorValue;
        case 'start': return rec.startDate;
        case 'reason': case 'phone': case 'receiver': case 'street': case 'ward': case 'district': case 'province':
          return String(rec[prop.fill] || '').trim();
        default: return '';
      }
    }

    // Đủ 13 trường, không trường nào rỗng — thiếu → throw, KHÔNG gọi form/create
    function buildItems(cfg, rec) {
      if (!cfg.ready) throw new Error('Chặn tạo phiếu: ' + cfg.blockers.join(' · '));
      const items = [];
      const empty = [];
      for (const spec of FIELD_SPECS) {
        const prop = cfg.props.find(p => p.fill === spec.fill);
        const val = prop ? fieldValue(prop, rec, rec.emp) : '';
        if (!prop || val == null || String(val).trim() === '') { empty.push(spec.label); continue; }
        items.push({
          command: prop.command, value: [[String(val)]], order_number: prop.order_number,
          value_type: prop.value_type, section_id: prop.section_id,
          _label: spec.label, _formLabel: prop.name, _fill: spec.fill,
        });
      }
      if (empty.length) throw new Error('Thiếu dữ liệu: ' + empty.join(', ') + ' — KHÔNG tạo phiếu');
      return items;
    }
    function stripMeta(items) { return items.map(({ _label, _formLabel, _fill, ...it }) => it); }

    async function createForm(rec) {
      const cfg = await loadProps();
      const again = await findEmployee(rec.id);
      if (again.code !== rec.emp.code || strictName(again.name) !== strictName(rec.emp.name)) {
        throw new Error('Hồ sơ mã ' + rec.id + ' thay đổi so với lúc lọc — không tạo phiếu');
      }
      const errs = identityErrors(rec, rec.emp);
      if (errs.length) throw new Error(errs.join(' · '));
      await ensureManagedByMe(rec.emp.code, rec.emp.name);
      const items = stripMeta(buildItems(cfg, rec));
      const empItem = items.find(it => it.command === cfg.refCommand);
      if (!empItem || empItem.value[0][0] !== rec.id) throw new Error('Trường "Nhân viên nghỉ việc" không phải mã ' + rec.id + ' — không tạo phiếu');

      const checkRes = await gmFetch('POST', BASE + '/form/check-show-properties', {
        flow_id: FLOW_ID, form_data: items.map(it => ({ command: it.command, value: it.value, value_type: it.value_type })),
      });
      if (checkRes.code !== 200) log('  check-show-properties: ' + (checkRes.message || checkRes.code), 'wrn');

      const approveRes = await gmFetch('POST', BASE + '/form/all-by-apply-condition', { flow_id: FLOW_ID, form_data: items });
      if (approveRes.code !== 200) throw new Error(approveRes.message || 'Không lấy được vòng duyệt');
      const approvedActions = (approveRes.data || []).filter(r => r.is_apply && r.approve_round).map(r => ({
        approved_round_id: r.approve_round._id, approved_type: r.approve_round.approved_type,
        is_apply: true, is_duplicate: false, name: r.approve_round.name, level: r.approve_round.level,
        action_employee_id: (r.approve_round.approved_employee_ids || [])[0] || null,
        status: 'created', eta_hour: r.approve_round.eta_hour, eta_type: r.approve_round.eta_type,
      }));
      const notifyIds = [...new Set([
        ...(approveRes.data || []).flatMap(r => (r.approve_round && r.approve_round.approved_employee_ids) || []),
        ...followerIds(rec.followers),
      ])].filter(n => n && !isNaN(n));

      const createRes = await gmFetch('POST', BASE + '/form/create', {
        flow_id: FLOW_ID, form_data: items, approved_actions: approvedActions,
        notify_employee_ids: notifyIds, approve_type: 'all_level',
      });
      if (createRes.code !== 200) throw new Error(createRes.message || 'Lỗi tạo phiếu');
      return (createRes.data && (createRes.data.code || createRes.data._id)) || '(ok)';
    }

    // ─── RENDER ───
    function renderBulk() {
      const el = document.getElementById('nv-bulk');
      const open = parsedRows.filter(r => r.status !== 'done');
      if (!open.length) { el.innerHTML = ''; return; }
      el.innerHTML = `<div class="nv-bulk">
        <span style="font-weight:700;color:#92400e;">📍 Áp dụng 1 địa chỉ cho tất cả (${open.length} NV):</span>
        <select class="ght-inp" id="nv-bulk-sel" style="flex:1;min-width:200px;padding:7px 10px;">${addrOptions(loadBook().defaultId)}</select>
        <button class="nv-btn primary" id="nv-bulk-apply">Áp dụng</button>
      </div>`;
      document.getElementById('nv-bulk-apply').addEventListener('click', () => {
        const id = document.getElementById('nv-bulk-sel').value;
        for (const rec of open) { rec.addrId = id; rec.addrAuto = false; applyAddr(rec); recomputeStatus(rec); }
        renderRows();
      });
    }

    function renderRows() {
      renderBulk();
      const list = document.getElementById('nv-list');
      list.innerHTML = parsedRows.map((rec, i) => {
        const cls = rec.status === 'done' ? 'done' : rec.status === 'ok' ? 'ok' : rec.status === 'bad' ? 'bad' : rec.status === 'addr' ? 'warn' : '';
        const dateLine = rec.lastDate
          ? ('Ngày cuối <b>' + fmtVN(rec.lastDate) + '</b> → bắt đầu nghỉ <b>' + fmtVN(rec.startDate) + '</b>')
          : ('Bắt đầu nghỉ <b>' + fmtVN(rec.startDate) + '</b>');
        const empLine = rec.emp
          ? ('Hệ thống: <b>' + escHtml(rec.emp.name) + '</b> · ' + escHtml(rec.emp.jtName || rec.emp.jtCode || '') + ' · '
            + escHtml(rec.emp.deptName || rec.emp.deptCode || '') + '<br>Ngày vào làm: '
            + escHtml(fmtVN(normalizeDate(rec.emp.joinDate)) || rec.emp.joinDate)
            + ' · <span style="color:#166534">👥 thuộc quyền (cấp ' + rec.emp.mgrLevel + ')</span>')
          : (rec.status === 'pending' ? '<span style="color:#888">🔍 Đang đối chiếu hồ sơ...</span>' : '');
        const done = rec.status === 'done';
        const addrPick = `<div class="nv-addr-pick">📍 <select class="nv-row-addr" data-i="${i}" ${done ? 'disabled' : ''}>${addrOptions(rec.addrId)}</select></div>
          <div>${escHtml(rec.receiver || '—')} · ${escHtml(rec.phone || '—')}<br>${escHtml(addrLine(rec) || '—')}
          ${rec.addrAuto ? ' <span class="nv-tag">tự gán mặc định</span>' : ''}</div>`;
        const addrErr = rec.addrErrors && rec.addrErrors.length && !done
          ? '<div style="color:#b45309;margin-top:2px;">⚠ Thiếu ' + escHtml(rec.addrErrors.join(', ')) + ' — chọn địa chỉ trong sổ</div>' : '';
        const err = rec.errors && rec.errors.length ? '<div style="color:#b91c1c;margin-top:4px;">' + escHtml(rec.errors.join(' · ')) + '</div>' : '';
        const note = rec.note ? '<div style="color:#166534;margin-top:4px;">' + escHtml(rec.note) + '</div>' : '';
        return `<div class="nv-card ${cls}">
          <input type="checkbox" data-i="${i}" ${rec.selected ? 'checked' : ''} ${rec.status === 'ok' ? '' : 'disabled'} style="margin-top:3px;" />
          <div class="meta">
            <div><b>${escHtml(rec.id || '(không ID)')}</b> · ${escHtml(rec.name || '')}${rec.nameFromSys ? ' <span class="nv-tag" title="Chỉ dán ID — tên lấy từ hồ sơ, không đối chiếu">tên từ hệ thống</span>' : ''}</div>
            <div>${dateLine} · ${escHtml(rec.creatorLabel || rec.creator)}${rec.creatorDefault ? '' : ' (theo text)'} · ${escHtml(rec.reason || '')}</div>
            ${addrPick}${addrErr}
            ${empLine ? '<div>' + empLine + '</div>' : ''}
            ${err}${note}
          </div>
        </div>`;
      }).join('');
      list.querySelectorAll('input[type=checkbox]').forEach(el => {
        el.addEventListener('change', () => {
          const rec = parsedRows[+el.dataset.i];
          if (rec && rec.status === 'ok') rec.selected = el.checked;
          refreshRunBtn();
        });
      });
      // Chọn địa chỉ riêng cho từng NV
      list.querySelectorAll('select.nv-row-addr').forEach(el => {
        el.addEventListener('change', () => {
          const rec = parsedRows[+el.dataset.i];
          if (!rec || rec.status === 'done') return;
          rec.addrId = el.value; rec.addrAuto = false;
          applyAddr(rec); recomputeStatus(rec);
          renderRows();
        });
      });
      refreshRunBtn();
    }

    function renderMapping(cfg) {
      const el = document.getElementById('nv-map');
      if (!cfg || !cfg.mapping) { el.innerHTML = ''; return; }
      const rows = cfg.mapping.map(m => {
        const bg = !m.via ? '#fff5f5' : (m.via === 'command' ? '#fffbeb' : '#fff');
        const st = !m.via ? '<span style="color:#b91c1c;font-weight:700">Không thấy</span>'
          : m.via === 'command' ? '<span style="color:#92400e;font-weight:700">Theo command</span>'
          : '<span style="color:#166534;font-weight:700">Theo nhãn</span>';
        const diff = m.commandDiff ? ' <span style="color:#92400e">(command khác mặc định)</span>' : '';
        return '<tr style="background:' + bg + '"><td style="padding:4px 8px">' + escHtml(m.label)
          + '</td><td style="padding:4px 8px">' + escHtml(m.formLabel || '—')
          + '</td><td style="padding:4px 8px;font-family:monospace;font-size:11px">' + escHtml(m.command || '—') + diff
          + '</td><td style="padding:4px 8px">' + st + '</td></tr>';
      }).join('');
      const block = cfg.ready ? '' : '<div style="color:#b91c1c;font-weight:700;margin-bottom:6px">⛔ ' + escHtml(cfg.blockers.join(' · ')) + '</div>';
      el.innerHTML = '<details' + (cfg.ready ? '' : ' open') + '><summary class="nv-lbl" style="cursor:pointer">Đối chiếu trường với form '
        + (cfg.ready ? '✅' : '⛔') + '</summary>' + block
        + '<div style="max-height:220px;overflow:auto;border:1.5px solid #e5e7eb;border-radius:10px">'
        + '<table style="width:100%;border-collapse:collapse;font-size:12px">'
        + '<tr style="background:#f7f7f7;text-align:left"><th style="padding:4px 8px">Dữ liệu</th><th style="padding:4px 8px">Nhãn trên form</th><th style="padding:4px 8px">Command</th><th style="padding:4px 8px">Khớp</th></tr>'
        + rows + '</table></div></details>';
    }

    function refreshRunBtn() {
      const n = parsedRows.filter(r => r.selected && r.status === 'ok').length;
      const btn = document.getElementById('nv-run');
      btn.disabled = n === 0;
      btn.textContent = n ? ('Tạo ' + n + ' phiếu nghỉ việc') : 'Tạo phiếu các dòng đã lọc';
    }
    function log(msg, type) {
      const el = document.getElementById('nv-log');
      const line = document.createElement('div');
      if (type) line.className = type;
      line.textContent = msg;
      el.appendChild(line); el.scrollTop = el.scrollHeight;
    }
    function setProgress(done, total) {
      const pct = total ? Math.round(done / total * 100) : 0;
      document.getElementById('nv-prog-bar').style.width = pct + '%';
      document.getElementById('nv-prog-cnt').textContent = done + ' / ' + total;
    }

    // ─── SỰ KIỆN ───
    fab.addEventListener('click', () => {
      overlay.classList.add('open');
      fireTokenChange(); verifyToken(); renderTokenBadge('nv');
      renderBook();
    });
    document.getElementById('nv-close').addEventListener('click', () => overlay.classList.remove('open'));
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.classList.remove('open'); });

    document.getElementById('nv-paste').addEventListener('input', () => invalidateFilter('Nội dung đã đổi — bấm Lọc dữ liệu lại.'));

    document.getElementById('nv-filter').addEventListener('click', async () => {
      if (!tok() || !(await verifyToken())) { alert('Token chưa hợp lệ! Vào mục Form trên noibo (mở 1 phiếu bất kỳ) để đăng nhập, rồi bấm "Kiểm tra lại".'); return; }
      if (!getMe()) { alert('Nhập Mã NV của bạn ở mục 👤 trước — tool dùng để kiểm tra NV có thuộc quyền quản lý không.'); return; }
      const myToken = ++filterToken;
      const btn = document.getElementById('nv-filter');
      btn.disabled = true; btn.textContent = 'Đang lọc...';
      const sum = document.getElementById('nv-filter-sum');
      sum.textContent = '';
      try {
        const cfg = await loadProps();
        if (myToken !== filterToken) return;
        lastCfg = cfg;
        if (!cfg.ready) {
          parsedRows = []; renderRows(); renderMapping(cfg);
          sum.innerHTML = '<b style="color:#b91c1c">⛔ ' + escHtml(cfg.blockers[0]) + '</b>';
          return;
        }
        const { records, ignored } = parseText(document.getElementById('nv-paste').value);
        if (!records.length) { parsedRows = []; renderRows(); sum.textContent = 'Không thấy dòng ID. Mỗi nhân viên cần một dòng ID:'; return; }
        const seen = new Set();
        const book = loadBook();
        records.forEach(rec => localPrepare(rec, cfg, seen, book));
        renderMapping(cfg);
        parsedRows = records;
        renderRows();
        sum.textContent = 'Đang đối chiếu hồ sơ...';

        for (const rec of parsedRows) {
          if (myToken !== filterToken) return;
          if (rec.errors.length) continue;
          try {
            const emp = await resolveEmployee(rec.id);
            if (myToken !== filterToken) return;
            rec.emp = emp;
            const errs = identityErrors(rec, emp);
            if (errs.length) rec.errors.push(...errs);
            else rec.verified = true;
            if (rec.nameFromSys) rec.name = emp.name;
          } catch (e) {
            rec.errors.push(e.message);
          }
          recomputeStatus(rec);
          renderRows();
        }
        const ok = parsedRows.filter(r => r.status === 'ok').length;
        const needAddr = parsedRows.filter(r => r.status === 'addr').length;
        sum.textContent = 'Hợp lệ ' + ok + (needAddr ? ' · ⚠ ' + needAddr + ' NV cần chọn địa chỉ' : '')
          + ' · loại ' + (parsedRows.length - ok - needAddr) + ' / ' + parsedRows.length
          + (ignored.length ? ' · bỏ qua ' + ignored.length + ' dòng không nhận ra' : '')
          + (cfg.creatorOptions && cfg.creatorOptions.length ? ' · Người tạo: ' + cfg.creatorOptions.map(o => o.label).join(' / ') : '');
      } catch (e) {
        alert(e.message);
      } finally {
        btn.disabled = false; btn.textContent = 'Lọc dữ liệu';
      }
    });

    document.getElementById('nv-run').addEventListener('click', async () => {
      const todo = parsedRows.filter(r => r.selected && r.status === 'ok');
      if (!todo.length) return;
      const preview = todo.slice(0, 10).map(r => r.id + ' · ' + r.emp.name + ' → nghỉ ' + fmtVN(r.startDate)
        + '\n     📍 ' + (findAddr(r.addrId) ? addrLabel(findAddr(r.addrId)) : 'theo text') + ': ' + addrLine(r)).join('\n');
      const more = todo.length > 10 ? '\n... và ' + (todo.length - 10) + ' người nữa' : '';
      let sample = '';
      try {
        const cfg = await loadProps();
        const items = buildItems(cfg, todo[0]);
        sample = '\n\nKiểm tra dòng đầu (' + todo[0].id + ') — nhãn trên form = giá trị:\n'
          + items.filter(it => !['employee', 'dept', 'job'].includes(it._fill))
            .map(it => '• ' + (it._formLabel || it._label) + ' = ' + it.value[0][0]).join('\n');
      } catch (e) { alert(e.message); return; }
      if (!confirm('Tạo ' + todo.length + ' phiếu nghỉ việc?\n\nNgày bắt đầu nghỉ = ngày làm việc cuối cùng + 1 ngày.\n\n' + preview + more + sample)) return;

      const runBtn = document.getElementById('nv-run');
      runBtn.disabled = true;
      document.getElementById('nv-prog-sec').style.display = 'block';
      document.getElementById('nv-log').innerHTML = '';
      setProgress(0, todo.length);
      let success = 0, failed = 0;
      for (let i = 0; i < todo.length; i++) {
        const rec = todo[i];
        document.getElementById('nv-prog-txt').textContent = 'Đang tạo phiếu ' + rec.id + '...';
        log('━━ [' + (i + 1) + '/' + todo.length + '] ' + rec.id + ' - ' + rec.name + ' ━━', 'wrn');
        log('  Bắt đầu nghỉ ' + fmtVN(rec.startDate) + ' · vào làm ' + (rec.emp.joinDate || '') + ' · người tạo: ' + rec.creatorLabel
          + ' · 📍 ' + (findAddr(rec.addrId) ? addrLabel(findAddr(rec.addrId)) : 'theo text'), 'inf');
        try {
          const code = await createForm(rec);
          rec.status = 'done'; rec.selected = false; rec.note = 'Mã phiếu: ' + code;
          log('  Thành công — mã phiếu: ' + code, 'ok');
          success++;
        } catch (e) {
          rec.status = 'bad'; rec.selected = false; rec.errors = [e.message];
          log('  Thất bại: ' + e.message, 'err');
          failed++;
        }
        renderRows();
        setProgress(i + 1, todo.length);
        if (i < todo.length - 1) await new Promise(r => setTimeout(r, 500));
      }
      document.getElementById('nv-prog-txt').textContent = 'Hoàn thành';
      log('Kết quả: ' + success + ' thành công, ' + failed + ' thất bại / ' + todo.length, failed ? 'wrn' : 'ok');
      runBtn.disabled = false;
      refreshRunBtn();
    });
  }
})();
