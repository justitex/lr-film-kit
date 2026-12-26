# LR film kit

在自己 Mac 上執行的 RAW 瀏覽、挑片與修圖網頁服務。照片留在原本的資料夾或 NAS，不上傳雲端；手機、平板可以經 Tailscale 連回來用。

> **伺服器必須是 Apple Silicon Mac（macOS 14 以上）**，Windows、Linux 不能當伺服器（WSL、Docker、虛擬機也不行）。Windows 電腦、手機、平板可以用瀏覽器連進來使用，原因與做法見 [docs/FRIEND_SETUP.md](docs/FRIEND_SETUP.md) 開頭。

- **相機**：Sony A7CR（ILCE-7CR）、A7C II（ILCE-7CM2）的 RAW 有完整的相機風格（FL、FL3、IN、VV…）與精準預覽；其他相機的 JPG 可以瀏覽和挑片。
- **功能**：資料夾瀏覽、星等／旗標／色標、相似照片與連拍分組、自動精選、非破壞修圖（光線、白平衡、HSL、顏色分級、裁切、鏡頭校正、降噪、人像磨皮）、風格庫（可匯出／匯入 XMP 和朋友交換）、JPG 與 iPhone 照片輸出、MP4 代理、分享連結。
- **原檔只讀**：不會修改、搬移或刪除你的照片；修圖設定存在 LR film 自己的資料庫。

## 開始

1. 看 [docs/FRIEND_SETUP.md](docs/FRIEND_SETUP.md)：系統需求、SSD 空間、安裝、相機風格檔、NAS、外部連線。
2. 也可以把該文件第 9 節的提示詞貼給 Claude Code 這類 AI 助手，讓它一步步帶你裝。

## 不包含

- **Adobe 的相機風格檔（DCP）與鏡頭描述檔**：請從自己安裝的 Adobe DNG Converter（免費）或 Lightroom Classic 取得，再用 `node scripts/setup-camera-profiles.js` 接上。請不要把 DCP 上傳或轉送給別人。
- 照片、修圖紀錄等任何個人資料。

## 測試

```sh
npm test
```
