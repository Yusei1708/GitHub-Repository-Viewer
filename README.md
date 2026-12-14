# GitHub Repository Viewer — Chrome Extension (Manifest V3)

Một tiện ích mở rộng (Chrome Extension) hiện đại, gọn gàng, sử dụng **Manifest V3** giúp bạn xem nhanh thông tin tài khoản GitHub và danh sách repository (cả công khai và riêng tư) trực tiếp từ popup của trình duyệt mà **không cần bất kỳ máy chủ backend nào**.

---

## 📑 Mục lục
1. [Tính năng nổi bật](#-tính-năng-nổi-bật)
2. [Cấu trúc thư mục](#-cấu-trúc-thư-mục)
3. [Bảo mật & Quyền hạn](#-bảo-mật--quyền-hạn)
4. [Hướng dẫn tạo GitHub Personal Access Token (PAT)](#-hướng-dẫn-tạo-github-personal-access-token-pat)
5. [Hướng dẫn cài đặt Extension vào Chrome ("Load unpacked")](#-hướng-dẫn-cài-đặt-extension-vào-chrome-load-unpacked)
6. [Hướng dẫn sử dụng](#-hướng-dẫn-sử-dụng)

---

## ✨ Tính năng nổi bật

- 👤 **Xem nhanh tài khoản**: Hiển thị ảnh đại diện (avatar), tên tài khoản GitHub (hỗ trợ click mở trang profile) và tổng số repository.
- 🟩 **Biểu đồ đóng góp GitHub (Contributions Heatmap)**: Hiển thị tổng số đóng góp trong năm qua kèm bảng nhiệt 53 tuần với 5 sắc độ màu Dark Mode chuẩn GitHub, nhãn tháng & ngày trong tuần, tooltip tự căn mép chi tiết từng ngày (hỗ trợ cả bàn phím) và cuộn ngang mượt mà.
- 📦 **Danh sách Repository đầy đủ**: Hiển thị tất cả repository bạn có quyền truy cập (Public, Private, Internal — tự động phân trang khi tài khoản có trên 100 repo, hiển thị dạng `owner/repo` với các repo thuộc tổ chức/người khác).
- 🏷️ **Thông tin trực quan**: Tên repo, huy hiệu trạng thái (Public/Private/Internal), nhãn `Fork`/`Archived`, mô tả repo, ngôn ngữ lập trình kèm màu chuẩn GitHub Linguist, số sao (`★`), số fork và thời gian push/cập nhật gần nhất.
- 🔍 **Tìm kiếm & Lọc tức thì**: Lọc repository theo tên, `owner/repo`, mô tả hoặc ngôn ngữ lập trình; lọc nhanh theo `All` / `Public` / `Private` và sắp xếp theo `Recently pushed`, `Recently updated`, `Most stars` hoặc `Name (A–Z)`.
- 🔄 **Làm mới dữ liệu**: Nút tải lại (Reload) bỏ qua HTTP cache cũ, hiển thị mốc thời gian đồng bộ gần nhất và giữ nguyên bộ nhớ đệm nếu gặp sự cố mạng.
- 🚨 **Xử lý lỗi thông minh**: Thông báo rõ ràng khi token hết hạn/sai (401 kèm nút **Reconnect**), thiếu quyền (403), giới hạn lượt gọi GitHub API (Rate Limit kèm thời gian reset/Retry-After) hoặc mất kết nối mạng.
- 🔌 **Ngắt kết nối an toàn (Disconnect)**: Hủy ngay các tác vụ mạng đang chạy, xóa sạch toàn bộ token, dữ liệu đệm và DOM khỏi trình duyệt, đưa extension về màn hình thiết lập ban đầu.
- ⚡ **Thuần Vanilla + Zero-dependency Tests**: Viết bằng HTML5, CSS3 và ES Modules, không cần build step, kèm bộ test tự động chạy trực tiếp bằng `node --test`.

---

## 📂 Cấu trúc thư mục

```text
├── manifest.json              # File cấu hình Manifest V3 (quyền storage, action popup)
├── popup.html                 # Giao diện chính của popup (tuân thủ chuẩn bảo mật CSP)
├── popup.css                  # Giao diện phong cách GitHub hiện đại, dark mode
├── popup.js                   # Logic điều khiển giao diện popup, tương tác người dùng
├── storage.js                 # Module quản lý lưu trữ an toàn bằng chrome.storage.local
├── api.js                     # Module kết nối GitHub API (REST & GraphQL), phân trang & đóng góp
├── icons/                     # Bộ icon ứng dụng cho Chrome
│   ├── icon16.png             # Icon kích thước 16x16 px
│   ├── icon48.png             # Icon kích thước 48x48 px
│   └── icon128.png            # Icon kích thước 128x128 px
├── tests/                     # Bộ kiểm thử tự động thuần Node.js (node --test)
│   ├── api.test.mjs
│   ├── storage.test.mjs
│   └── popup.test.mjs
└── README.md                  # Hướng dẫn sử dụng & giới thiệu
```

---

## 🔒 Bảo mật & Quyền hạn

1. **Nguyên tắc quyền tối thiểu (Least Privilege)**:
   - `manifest.json` chỉ xin duy nhất quyền `"storage"` (để lưu token trên máy bạn) và `"host_permissions": ["https://api.github.com/*"]` (để gọi trực tiếp GitHub API).
   - Tuyệt đối không xin quyền đọc lịch sử duyệt web, không chèn content script vào các trang web khác.
2. **Không gửi dữ liệu sang bên thứ ba**: Toàn bộ quá trình gọi API diễn ra trực tiếp từ trình duyệt của bạn tới máy chủ GitHub (`https://api.github.com`).
3. **Lưu trữ bảo mật**:
   - Token chỉ lưu trong `chrome.storage.local` của Chrome, không lưu vào `chrome.storage.sync` (tránh đồng bộ token qua tài khoản Google).
   - Ô nhập token sử dụng `type="password"` chống nhìn trộm (shoulder-surfing).
   - Token không bao giờ được ghi ra `console.log`, không hiển thị lại dưới dạng plain text trên giao diện sau khi lưu.

---

## 🔑 Hướng dẫn tạo GitHub Personal Access Token (PAT)

Extension hỗ trợ cả **Fine-grained PAT** (khuyến nghị vì bảo mật theo quyền tối thiểu) và **Classic PAT** (chọn scope `repo` hoặc `public_repo` + `read:user`).

Để xem được thông tin tài khoản và danh sách repository cá nhân với Fine-grained PAT, bạn chỉ cần tạo một token có quyền **chỉ đọc (Read-only)**:

1. Đăng nhập vào GitHub trên trình duyệt.
2. Bấm vào ảnh đại diện của bạn ở góc trên bên phải → chọn **Settings**.
3. Ở menu bên trái, cuộn xuống dưới cùng và chọn **Developer settings**.
4. Chọn **Personal access tokens** → chọn **Fine-grained tokens**.
5. Nhấp nút **Generate new token**.
6. Điền các thông tin như sau:
   - **Token name**: Ví dụ `chrome-repo-viewer`.
   - **Expiration**: Chọn thời hạn bạn muốn (ví dụ 30 days hoặc 90 days).
   - **Repository access**:
     - Chọn **All repositories** (nếu muốn xem tất cả repo cá nhân của bạn, cả public và private).
     - Hoặc chọn **Only select repositories** (nếu chỉ muốn xem một số repo cụ thể).
   - **Permissions (Quyền hạn)**:
     - **Repository permissions**: Tìm mục **Metadata** → Đảm bảo trạng thái là **Read-only** (mặc định đã được chọn).
     - **Account permissions**: Tìm mục **Profile** (hoặc **Email**) → Chọn **Read-only** (để extension lấy được tên và ảnh đại diện).
7. Cuộn xuống cuối trang và nhấn **Generate token**.
8. Sao chép chuỗi token vừa tạo (bắt đầu bằng `github_pat_...`). *Lưu ý: GitHub chỉ hiển thị token này một lần duy nhất.*

---

## 🚀 Hướng dẫn cài đặt & Chạy Extension ("Load unpacked")

### 1. Chuẩn bị mã nguồn:
Nếu bạn tải mã nguồn về máy tính mới:
```bash
git clone https://github.com/Yusei1708/GitHub-Repository-Viewer.git
cd GitHub-Repository-Viewer
```
> **Lưu ý**: Extension sử dụng mã nguồn thuần (Vanilla JavaScript Manifest V3), **không cần** `npm install` hay `npm run build`.

### 2. Nạp vào Google Chrome (hoặc Edge, Brave, Cốc Cốc):
1. Mở trình duyệt Chrome, truy cập vào thanh địa chỉ: `chrome://extensions` rồi nhấn **Enter**.
2. Ở góc trên bên phải, bật công tắc **Developer mode** (Chế độ dành cho nhà phát triển).
3. Ở góc trên bên trái, nhấp vào nút **Load unpacked** (Tải tiện ích đã giải nén).
4. Chọn thư mục chứa mã nguồn extension (thư mục có tệp `manifest.json`).
5. Tiện ích **GitHub Repository Viewer** sẽ xuất hiện ngay lập tức trong danh sách tiện ích.
6. Bấm vào biểu tượng mảnh ghép (🧩) trên thanh công cụ của Chrome và ghim tiện ích để sử dụng nhanh.

---

## 💡 Hướng dẫn sử dụng

### 1. Kết nối tài khoản lần đầu:
- Nhấp vào biểu tượng extension trên thanh công cụ Chrome.
- Cửa sổ popup sẽ hiển thị màn hình **Connect GitHub**.
- Dán mã token `github_pat_...` bạn đã tạo vào ô nhập.
- Bấm **Connect Account**. Tiện ích sẽ xác thực với GitHub, tải ảnh đại diện và toàn bộ danh sách repository của bạn.

### 2. Xem danh sách & Mở Repository:
- Cửa sổ hiển thị ảnh đại diện và tên người dùng của bạn ở phía trên cùng.
- Bên dưới là danh sách các thẻ repository. Mỗi thẻ bao gồm:
  - Tên repo (liên kết màu xanh).
  - Huy hiệu **Public** (xanh lam) hoặc **Private** (vàng đồng).
  - Mô tả tóm tắt của repository.
  - Ngôn ngữ lập trình và thời gian cập nhật gần nhất.
- Nhấp chuột vào tên repository bất kỳ sẽ mở trang GitHub của repository đó trong một tab mới.

### 3. Tìm kiếm repository:
- Gõ từ khóa vào ô **Find a repository...**.
- Danh sách sẽ lọc tức thì theo tên và mô tả repository mà không cần gọi lại mạng.
- Nhấp vào nút `✕` ở bên phải ô tìm kiếm để xóa nhanh từ khóa và xem lại toàn bộ danh sách.

### 4. Tải lại danh sách (Reload):
- Bấm vào biểu tượng xoay `↻` ở góc trên bên phải để cập nhật dữ liệu mới nhất từ GitHub.
- Nếu bạn gặp sự cố mạng hoặc bị giới hạn số lượt gọi API, extension sẽ hiển thị thanh thông báo lỗi màu đỏ kèm nút **Retry**, đồng thời vẫn giữ nguyên danh sách repo đã tải trước đó để bạn tiếp tục tra cứu.

### 5. Ngắt kết nối (Disconnect):
- Bấm vào nút **Disconnect** màu đỏ ở góc trên bên phải.
- Toàn bộ token bí mật, ảnh đại diện và danh sách repository đã lưu trong `chrome.storage.local` sẽ được xóa hoàn toàn khỏi trình duyệt.
- Giao diện lập tức quay về màn hình nhập token ban đầu.

---

## 🧪 Chạy kiểm thử tự động

Dự án sử dụng `node:test` tích hợp sẵn trong Node.js (v20+), không cần cài đặt thêm gói `npm`:

```bash
node --test tests/*.test.mjs
```

