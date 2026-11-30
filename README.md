# GHN Tools — Trợ năng noibo.ghn.vn

Userscript (Tampermonkey) thêm nút **Trợ năng** trên `noibo.ghn.vn` với 2 tính năng:

| Tính năng | Mô tả |
|---|---|
| 📋 **Miễn phạt check-in** | Tạo phiếu miễn phạt hàng loạt theo danh sách ID, dùng chung lý do + ảnh minh chứng |
| 📤 **Nghỉ việc hàng loạt** | Tạo phiếu nghỉ việc từ text dán vào, tự đối chiếu ID/họ tên/đơn vị, có **địa chỉ nhận hồ sơ mặc định** |

## 🚀 Cài đặt (2 bước)

1. Cài tiện ích **Tampermonkey** cho trình duyệt: [Chrome / Cốc Cốc / Edge](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo)
   - Chrome bản mới: vào `chrome://extensions` → bật **Developer mode** (Chế độ dành cho nhà phát triển) để userscript chạy được.
2. Bấm link dưới → Tampermonkey mở trang cài → bấm **Cài đặt / Install**:

### 👉 [CÀI ĐẶT GHN TOOLS](https://raw.githubusercontent.com/anhquanvp/ghn-tools/main/ghn-tools.user.js)

Script **tự cập nhật** khi có bản mới (Tampermonkey kiểm tra định kỳ; muốn cập nhật ngay: Dashboard → *Check for userscript updates*).

## 📖 Sử dụng

1. Đăng nhập `noibo.ghn.vn` → vào **mục Form** (mở 1 phiếu bất kỳ) để tool bắt được token.
2. Bấm nút tròn **✚ Trợ năng** góc phải dưới → chọn tính năng.
3. Dòng trạng thái trên menu: 🔑 xanh = sẵn sàng · ⛔ đỏ = chưa đăng nhập mục Form.

### Nghỉ việc — chỉ cần dán ID
```
Lý do nghỉ việc: Nghỉ việc cá nhân
Ngày làm việc cuối cùng: 30/11/2026

3154337
3170944
2038443 25/11/2026
```
Tool tự lấy tên, đơn vị, chức danh, ngày vào làm (thẻ có nhãn *tên từ hệ thống* để soát lại).
Có thể copy thẳng từ Excel: `ID <Tab> Họ tên <Tab> Ngày cuối`.

### Nghỉ việc — sổ địa chỉ nhận hồ sơ
- Lưu **nhiều địa chỉ**, đặt 1 địa chỉ **⭐ mặc định**; đã có địa chỉ thì form ẩn, bấm **➕ Thêm địa chỉ mới** khi cần.
- Sau khi lọc: chọn địa chỉ **riêng từng NV**, hoặc **Áp dụng 1 địa chỉ cho tất cả**.

## ⚠️ Lưu ý
- Nếu còn cài script cũ (*GHN Bulk Miễn Phạt Check-in*, *GHN Bulk Nghỉ Việc*) → **tắt/xoá** đi, chỉ giữ *GHN Tools*.
- Script không lưu và không gửi token ra ngoài; chỉ gọi API `online-gateway.ghn.vn` bằng phiên đăng nhập của chính người dùng.
- Luôn kiểm tra hộp xác nhận trước khi tạo phiếu hàng loạt.
