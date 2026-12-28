# LR film 安裝指南（給朋友）

LR film 是在自己 Mac 上執行的 RAW 瀏覽、挑片與修圖網頁服務。照片留在原本的資料夾或 NAS，不會上傳到任何雲端。
目前**完整支援 Sony A7CR（ILCE-7CR）與 A7C II（ILCE-7CM2）**的 RAW 相機風格與精準預覽；其他相機的 JPG 可以瀏覽、挑片，RAW 相機風格要另外加支援。

> **伺服器一定要是 Mac。** LR film 的伺服器只能裝在 Apple Silicon Mac（macOS 14 以上）上，**Windows 和 Linux 電腦不能當伺服器**，用 WSL、Docker 或 Windows 虛擬機也不行。原因是縮圖、預覽和 RAW／DNG 轉檔都靠 macOS 內建的 `sips`；人像磨皮的臉部與姿勢偵測用 macOS 的 Vision；打包匯出用 macOS 的 `ditto`；開機自動執行用 macOS 的 LaunchAgent。
>
> **但 Windows 電腦可以當「使用端」。** 伺服器裝在一台 Mac 上（Mac mini 就夠），Windows 電腦、iPhone、iPad、Android 手機都用瀏覽器（Chrome、Edge、Safari）連進來使用，不用另外安裝 LR film（見第 5 步）。只有 Windows 電腦的話，需要先準備一台 Mac 當伺服器。

> 這份 kit **不附 Adobe 的相機風格檔（DCP）與鏡頭描述檔**。它們屬於 Adobe，請從你自己安裝的 Adobe 軟體取得（見第 3 步）。

---

## 0. 系統需求

| 項目 | 最低 | 建議 |
|---|---|---|
| 伺服器作業系統 | **只支援 macOS**（Windows、Linux 不能當伺服器） | — |
| 電腦 | Apple Silicon Mac（M1 以上） | M2 Pro／M3 以上 |
| macOS | 14 以上 | 最新版 |
| 記憶體 | 16 GB | 32 GB 以上（6100 萬像素 RAW 的精準預覽與輸出較吃記憶體） |
| 主機 SSD 可用空間 | 20 GB | 50 GB 以上（見下方「SSD 空間怎麼算」） |
| 照片存放 | 本機資料夾、外接硬碟或 NAS 都可以 | NAS 用有線網路（1 GbE 以上） |
| 網路（外部連線時） | — | Tailscale 帳號（免費方案即可） |

實際用量參考（約 2 萬張照片）：
- 服務本身常駐約 300 MB 記憶體；做精準預覽或輸出時，RawTherapee 每個工作會再用掉數 GB。
- 索引與設定資料約 0.5 GB。
- 預覽快取預設上限 4 GB，影片代理快取預設上限 2 GB，都可以調整（`LR_FILM_CACHE_MAX_MB`、`LR_FILM_VIDEO_CACHE_MAX_MB`）。
- 第一次掃描整個圖庫要花一段時間；萬張以上的圖庫，從 NAS 讀取可能要幾十分鐘到數小時。

### SSD 空間怎麼算

照片原檔放在 NAS 或外接硬碟時，主機 SSD 只需要放 LR film 自己的資料：

| 用途 | 大約大小 | 可以調整嗎 |
|---|---|---|
| 程式與相機風格檔 | 0.3 GB | — |
| 索引、修圖設定、風格（`LR_FILM_DATA_ROOT`） | 每 1,000 張約 25 MB（2 萬張約 0.5 GB） | — |
| 預覽快取 | 上限 4 GB | `LR_FILM_CACHE_MAX_MB` |
| 影片代理快取 | 上限 2 GB | `LR_FILM_VIDEO_CACHE_MAX_MB` |
| 精準預覽、輸出時的暫存 | 2–5 GB（6100 萬像素的 RAW 每個工作可達數百 MB） | 工作結束會清掉 |
| 輸出的 JPG（`LR_FILM_OUTPUT_ROOT`） | 全尺寸每張約 15–30 MB，輸出 1,000 張約 20–30 GB | 可改放外接硬碟或 NAS |

- **LR film 本身**：至少留 **20 GB**；常輸出照片的話建議 **50 GB 以上**。
- **macOS 本身**：整顆 SSD 至少保留 **15–20% 可用空間**。剩太少時，記憶體不足要用到的交換檔、系統更新都會變慢，LR film 也會跟著卡。
- **SSD 不夠大**：用 `LR_FILM_CACHE_ROOT` 把快取放到外接 SSD，`LR_FILM_OUTPUT_ROOT` 放到外接硬碟或 NAS，主機 SSD 就只剩索引和設定（不到 1 GB）。外接碟請用 SSD，傳統硬碟做快取會明顯變慢。
- **照片原檔也放在主機 SSD**：另外加上原檔大小。A7CR 每張 ARW 約 60–120 MB，1 萬張約 0.6–1.2 TB。

---

## 1. 安裝必要軟體

```sh
# Homebrew（已安裝可略過）：https://brew.sh
brew install node ffmpeg exiftool
node --version   # 必須是 v26 以上
exiftool -ver    # 有印出版本號就好
```

- **ExifTool**：讀照片的拍攝時間、相機與方向，輸出時寫入 EXIF。LR film 固定從 `/opt/homebrew/bin/exiftool` 呼叫，所以請用上面的 Homebrew 安裝，不要用官網的 pkg 安裝檔。
- 安裝 Homebrew 時會一併裝好 Xcode 命令列工具；AI 遮罩第一次使用時會用它在本機編譯偵測器（約半分鐘）。

- **RawTherapee 5.13**：到 RawTherapee 官網下載 macOS 版，拖進「應用程式」。LR film 用它算精準預覽和輸出（固定路徑 `/Applications/RawTherapee.app`）。
- 下載這個 repo：

```sh
git clone <這個 repo 的網址> "LR film"
cd "LR film"
```

---

## 2. 基本設定

```sh
cp .lr-film-private.env.example .lr-film-private.env
open -e .lr-film-private.env
```

至少改這幾行（路徑有空白就保留單引號）：

```sh
LR_FILM_LIBRARY_ROOT='/Users/你的帳號/Pictures/RAW'      # 照片根目錄（唯讀，不會被改動）
LR_FILM_DATA_ROOT='/Users/你的帳號/LR film/.lr-film-data/private'   # 索引、配方、風格
LR_FILM_OUTPUT_ROOT='/Users/你的帳號/LR film/LR-film-handoff/outputs' # 輸出的 JPG
LR_FILM_BACKUP_ROOT='/Volumes/另一顆硬碟/LR-film-backup'  # 設定備份，必須在另一顆實體硬碟
```

先試跑：

```sh
set -a; source .lr-film-private.env; set +a
npm start
```

用 Safari 或 Chrome 開 `http://127.0.0.1:4173`。本機入口不需要密碼。

---

## 3. 相機風格檔（Adobe Camera Matching DCP）

FL、FL3、IN、VV 等相機風格，來自 Adobe 的 Camera Matching 描述檔。取得方式擇一：

1. **免費**：安裝 Adobe 官方的 **Adobe DNG Converter**（Adobe 官網免費下載）。安裝時會一起放好所有相機的描述檔。
2. **已有正版 Lightroom Classic 或 Photoshop（Camera Raw）**：描述檔已經在你的 Mac 上，不用另外安裝。

描述檔通常在這個資料夾（依 Adobe 版本可能略有不同）：

```text
/Library/Application Support/Adobe/CameraRaw/CameraProfiles/Camera/Sony ILCE-7CR/
/Library/Application Support/Adobe/CameraRaw/CameraProfiles/Camera/Sony ILCE-7CM2/
```

接著執行（會自動搜尋上面的資料夾，用檔案內部記錄的相機型號與風格名稱配對）：

```sh
node scripts/setup-camera-profiles.js --dry-run   # 先看找到哪些
node scripts/setup-camera-profiles.js             # 複製並產生設定檔
```

- 描述檔放在別的地方：加 `--from <資料夾>`。
- 描述檔會複製到 `LR-film-handoff/camera-profiles/`，之後 Adobe 更新也不會影響 LR film。這個資料夾不會進 git，**請不要把 DCP 上傳或轉送給別人**，每個人從自己的 Adobe 軟體取得。
- 完成後重新啟動 LR film。

### 鏡頭描述檔（選用）

- 不做任何設定時，LR film 會用 RawTherapee 內建的 Lensfun 資料。
- 有 Adobe 軟體的話，Adobe 的鏡頭描述檔（`.lcp`）通常在 `/Library/Application Support/Adobe/CameraRaw/LensProfiles/1.0/`。把需要的鏡頭 `.lcp` 複製到 `LR_FILM_ADOBE_LCP_ROOT` 指的資料夾（預設 `.lr-film-data/profile-inbox/lenses/`）即可。

---

## 4. 連接 NAS（選用）

1. Finder →「前往」→「連接伺服器」（⌘K），輸入 `smb://你的NAS位址`，用自己的 NAS 帳號登入，掛載照片所在的共用資料夾（例如 `homes`）。
2. 掛載後路徑會是 `/Volumes/<共用資料夾名稱>/...`。把它填進 `LR_FILM_LIBRARY_ROOT`：

   ```sh
   LR_FILM_LIBRARY_ROOT='/Volumes/homes/你的帳號/Photos'
   ```

3. 想同時看多個資料夾（例如另一台電腦或另一個共用資料夾），用 `LR_FILM_EXTRA_SOURCES`，每個來源取一個標籤，標籤之後**不要改名**：

   ```sh
   LR_FILM_EXTRA_SOURCES='Travel=/Volumes/homes/你的帳號/Travel;Studio=/Volumes/Photo/Studio'
   ```

4. NAS 暫時斷線時，LR film 會保留索引、顯示離線，不會清空；重新連上後會自動重新掃描。
5. 設成開機自動執行（第 6 步）後，若 Finder 看得到 NAS、LR film 卻讀不到：
   - 「系統設定 → 隱私權與安全性 → 檔案與檔案夾」，找到 `node`，打開「網路卷宗」。
   - 清單沒有 `node` 的話，到「完整磁碟存取權」按 `＋`，按 ⌘⇧G 輸入 `/opt/homebrew/bin/node` 加入。
6. 建議讓 Mac 開機後自動掛載 NAS：「系統設定 → 一般 → 登入項目」，把掛載好的 NAS 共用資料夾加進去。

---

## 5. 從外面連線（手機、平板、其他電腦）

使用端不限作業系統：Windows、Mac、iPhone、iPad、Android 只要有瀏覽器就能用。Windows 電腦一樣裝 Tailscale 並登入同一個帳號，再用 Chrome 或 Edge 打開下面的網址；網址列右側的「安裝」可以把它變成獨立視窗的 App。

LR film 只監聽本機 `127.0.0.1`，**不要**在路由器開連接埠，也不要用 Tailscale Funnel 把主服務公開到網路上。

### 5-1. 用 Tailscale（建議，只有你自己的裝置能連）

1. 在 Mac 和要連進來的裝置（手機、平板、Windows 電腦）都安裝 Tailscale，用同一個帳號登入。
2. 在 Mac 上執行（把 Mac 的 4173 透過 tailnet 內的 HTTPS 提供出去）：

   ```sh
   tailscale serve --bg 4173
   tailscale serve status    # 會顯示 https://<你的Mac名稱>.<你的tailnet>.ts.net/
   ```

3. 在 `.lr-film-private.env` 填入：

   ```sh
   LR_FILM_TAILSCALE_HOSTNAME='<你的Mac名稱>.<你的tailnet>.ts.net'
   LR_FILM_TAILSCALE_ALLOWED_LOGINS='你的Tailscale登入帳號'
   ```

4. 重新啟動後，用手機開上面的 `https://…ts.net/`。第一次會要求設定密碼（至少 6 字元），之後同一台裝置保持登入 30 天。
5. 忘記密碼：刪除 `$LR_FILM_DATA_ROOT/access-password.json`，重新啟動服務，再重新設定。
6. 不想要密碼頁：加 `LR_FILM_PASSWORD_GATE=off`。這時只靠 Tailscale 帳號檢查，請一定要設好 `LR_FILM_TAILSCALE_ALLOWED_LOGINS`，只列你自己的帳號。

### 5-2. 分享連結給沒有 LR film 的人（選用，需要自己的網域）

LR film 可以產生有期限、可撤銷的照片分享連結（已移除拍攝資訊與 GPS）。這部分另開一個只回應分享頁的小服務，經 Cloudflare Tunnel 連到你自己的網域：

1. 網域交給 Cloudflare 管理，安裝 `cloudflared`（`brew install cloudflared`），依 Cloudflare 文件建立一條 Tunnel，例如 `share.你的網域`，指向 `http://127.0.0.1:4176`。
2. 在 `.lr-film-private.env` 加：

   ```sh
   LR_FILM_SHARE_PORT=4176
   LR_FILM_SHARE_BASE_URL='https://share.你的網域'
   ```

3. 只有分享頁經過這條通道，主服務（4173）仍然只走 Tailscale。沒有設定時不會啟動分享服務。

---

## 6. 開機自動執行（選用）

`deploy/com.lr-film.private.plist.example` 是範本。把裡面的 `REPO_PATH` 改成你的 repo 位置、存成 `com.lr-film.private.plist` 後：

```sh
cp deploy/com.lr-film.private.plist ~/Library/LaunchAgents/   # 先改好 REPO_PATH
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.lr-film.private.plist
# 之後要重新啟動：
launchctl kickstart -k gui/$(id -u)/com.lr-film.private
```

---

## 7. 匯入朋友分享的風格

- 編修面板「風格」→ 選一個風格 →「匯出 XMP」：存成 `.xmp` 檔，可以傳給朋友。
- 收到 `.xmp`：按「匯入 XMP…」選檔；或直接放進風格收件資料夾（預設 `$LR_FILM_DATA_ROOT/profile-inbox/styles/`），LR film 會自動建立風格。
- 風格只包含相機風格、光線、白平衡、HSL 和顏色分級，不會改到你照片的裁切、鏡頭、降噪和磨皮。
- 同樣是 A7CR／A7C II、也照第 3 步裝好相機風格檔的話，套出來的顏色會跟對方看到的幾乎一樣；其他相機只能套用數值部分，顏色會有差異。

---

## 8. 偏好設定與真的清掉淘汰照片

- 第一次打開時會出現簡短的**新手教學**（5 頁，可略過）；之後想再看：設定 →「顯示與操作」→「新手教學」→ 重新開啟。
- 頁首「設定」（手機上是 ⚙︎；或按 ⌘,）打開設定：
  - **顯示與操作**：縮圖、排序、操作說明、自動跳下一張、直方圖、裁切參考線、影片靜音等，只影響這台裝置。
  - **手勢與快捷鍵**：所有手勢和鍵盤快捷鍵（按 `?` 會直接開這一頁）。
  - **快取**：預覽與影片快取上限，存在主機上。
  - **照片來源、連線與安全、相機風格**：只顯示狀態。這些要在主機的 `.lr-film-*.env` 裡改，改完重新啟動。
- **LR film 不會刪除、搬移或改名任何原始照片。**照片按 × 是「淘汰候選」，再確認一次是「已刪除（隔離中）」，只是在 LR film 裡隱藏，30 天內可以復原。
- 要真的清掉：
  1. 設定 →「淘汰照片」→ 選範圍（建議「只含隔離已滿 30 天的」）→ 勾「我了解」→ 下載待刪清單。下載清單不會刪任何東西。
  2. 在主機的終端機、LR film 資料夾裡執行：

     ```sh
     node scripts/trash-rejected.js ~/Downloads/lr-film-trash-list-日期.json
     ```

  3. 腳本會先列出檔案和總大小。第一次確認輸入 `yes`，第二次確認輸入確切張數，才會開始搬移。
  4. 檔案會搬到照片資料夾旁邊的 `_LR-film-待刪/<時間>/`，保留原本的資料夾結構，並留下 `搬移紀錄.json`。**這一步不是刪除**：NAS 上的檔案沒有 Mac 垃圾桶，所以改成搬到同一顆磁碟上的待刪資料夾。確定不要之後，再自己在 Finder 刪掉那個批次資料夾。
  5. 反悔了：`node scripts/trash-rejected.js --restore <批次資料夾>`，會全部搬回原位，原位置已有檔案時不會覆蓋。
- 腳本的防呆：
  - 只能在終端機手動執行，不能被其他程式呼叫。
  - 清單超過 7 天就要重新下載，一次最多 500 張。
  - 只處理照片來源裡、副檔名是照片或影片的一般檔案，捷徑（symlink）不處理。
  - 檔案大小或修改時間跟下載清單時不同，就跳過不搬。

### 讀入 Lightroom Classic 的星等與色標

- 設定 →「LRC 匯入」→ 打開「讀取 LRC 的 XMP 星等與色標」（預設關閉，關著時無法掃描或套用）。
- LRC 要先把資料寫進 XMP：選取照片按 ⌘S，或在「目錄設定 → 中繼資料」勾選自動寫入。RAW 會有旁邊的 `.xmp`；JPEG 和 DNG 寫在檔案裡。
- 按「掃描 XMP」只會讀取並列出數字，確認後勾「我了解」再按「套用」。只補 LR film 還沒標的星等和色標，已標過的保留；可按「復原上次匯入」整批還原。
- LRC 的留用／排除旗標不會寫進 XMP，所以讀不到；匯入也不會改到 LR film 的旗標或任何原始檔。

### 修圖面板的小工具

- **簡易／專業**：編修面板上方切換。簡易只留風格、裁切、白平衡、光線、色彩與版本；HSL、顏色分級、細節、鏡頭收在專業。收起來的工具如果有調整，會提示「專業工具裡還有調整」，照常套用。手機預設簡易，電腦預設專業，每台裝置各自記住。
- **↺ 重設**：每個區塊右上角，只把該區塊恢復成未調整；⌘Z 或提示列的「復原」可退回。
- **自動修正**：在「光線」最上面。依照片亮度分布先調曝光、對比、亮部、陰影、白色、黑色與自然飽和度，不動白平衡和風格；之後可用強度滑桿決定套用多少。
- **快照與歷程**：替目前的調整取名存成快照（每張最多 30 個），也能看到每次儲存的版本和改了哪些區塊。按「載入」只放進草稿，按「儲存」才生效。
- **AI 遮罩**：在「AI 遮罩」區塊按「＋ 人物」或「＋ 主體」，用這台 Mac 內建的 Apple Vision 選出人物（只選人）或主體（連前景道具一起選），再單獨調曝光、對比、亮部、陰影、色溫、色調、飽和度、清晰度；可以反轉（改調背景）、羽化，每張最多 3 個。「＋ 臉部」可以選皮膚、眉毛、眼睛、眼白、虹膜、嘴唇、牙齒（可多選，例如只把嘴唇加飽和、把眼白提亮）。按「點選」再點照片，可以只選其中一個人、一張臉或一個物件；也能加上線性漸層（在照片上拖曳）或放射漸層（從中心往外拖曳），或用「加入／減去／交集」把幾塊拼成一個範圍，例如「主體」減「人物」就只剩道具。「＋ 天空」會自動找出天空（室內或找不到時，按「點選」再點天空）；「＋ 筆刷」可以直接在照片上塗出範圍（可調大小、柔邊、濃度，按「擦」或按住 Option 擦掉，[ ] 調大小，按「完成」結束）。偵測在本機進行、不上傳；遮罩不存成圖片，每次精準預覽和輸出都會在成品上重新偵測，所以裁切、旋轉後也會對準。只支援 RAW；100% 細節預覽和匯出到 Lightroom 的 XMP 不含遮罩。

## 9. 請 AI 助手幫忙安裝（提示詞）

如果你用 Claude Code、Codex 這類可以在終端機操作的 AI 助手，可以在 repo 資料夾裡貼上下面這段，讓它一步步帶你完成。它每一步都應該先說明、經你同意再執行。

```text
請依照 docs/FRIEND_SETUP.md 協助我在這台 Mac 安裝 LR film。規則：
1. 每一步先說明要做什麼、改哪個檔案，經我同意才執行。
   第一步先確認這台電腦是 Apple Silicon Mac、macOS 14 以上；如果是 Windows 或 Linux，
   就停下來告訴我「伺服器必須裝在 Mac 上，這台只能當使用端」，不要嘗試安裝或改寫程式。
2. 再檢查系統需求（晶片、macOS、記憶體、可用空間）、Node 版本（需要 v26 以上）、
   RawTherapee 5.13 是否在 /Applications、ffmpeg 是否已安裝，列出缺什麼。
3. 問我照片放在哪裡（本機、外接硬碟或 NAS），幫我建立 .lr-film-private.env，
   路徑有空白要加單引號；備份位置必須在另一顆實體硬碟。
4. 相機風格檔：先執行 node scripts/setup-camera-profiles.js --dry-run，
   告訴我找到哪些、缺哪些。缺的話，請我自己安裝免費的 Adobe DNG Converter
   或用我已有的正版 Adobe 軟體，不要從網路下載來路不明的 DCP，也不要把 DCP 上傳或分享出去。
5. 要從外面連線時，只用 Tailscale Serve；不要開路由器連接埠，也不要用 Tailscale Funnel。
6. 不要讀取、上傳或複製我的照片內容；只檢查資料夾是否存在、可讀。
7. 最後執行 npm test 與 npm start，請我開 http://127.0.0.1:4173 確認。
```

---

## 常見問題

- **畫面顯示「尚未支援這台相機的精準預覽」**：這台相機的 RAW 還沒有相機風格支援，或第 3 步沒找到它的 DCP。
- **NAS 上的照片沒出現**：先確認 Finder 看得到；再檢查 `LR_FILM_LIBRARY_ROOT` 路徑（資料夾名稱尾端有空白時也要照抄）；設成自動執行的話，參考第 4 步的權限設定。
- **LR film 會改動或刪除我的原始照片嗎？** 不會。LR film 沒有任何刪除、搬移、改名或覆寫原始照片的功能；修圖設定存在 LR film 自己的資料庫，輸出的 JPG 寫到 `LR_FILM_OUTPUT_ROOT`。
  LR film 只會清理自己的快取和暫存，所以資料、快取、輸出、備份、風格收件資料夾都**不能放在照片資料夾裡面**；設錯時服務會拒絕啟動，並告訴你是哪一項。
