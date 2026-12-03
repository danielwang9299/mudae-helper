# Mudae 小助手

網頁版 Discord（discord.com）的 Mudae 輔助介面，用 Tampermonkey 執行。

## 功能

- **抽卡（首頁）**：選女角／男角／我全都要、動漫／遊戲，單抽或連抽（依剩餘次數）。最近抽到的卡用大圖展示，可以一鍵結婚、領取 kakera
- **倒數計時**：Claim、rt 冷卻、Kakera、抽卡次數、每日獎勵、每日 Kakera，時間到會變成按鈕
- **背包**：私訊讀取整個後宮，顯示圖片、中文名、作品、kakera 價值，可以依價值、排名、名稱、編號排序
- **交易／贈送**：從背包點卡片發起交易、贈送角色或送 kakera，對象選單有頭像，會自動 @ 到對的人
- **好友**：可以從成員名單一鍵匯入好友，看好友的背包、標出他手上有哪些是你 Wish／Like 的，點他的卡就能帶去交易
- **祈願**：Wish／Like 清單，單筆刪除、一鍵刪除已被抽走的角色
- **排行榜**：全 Mudae 角色人氣排名，可疊上這個伺服器的擁有者資料
- **角色頁**：點角色名字就會打開中文的角色資料，可以翻圖片、把喜歡的圖設為封面
- **能力提升**：徽章等級與升級花費
- **通知**：有人找你交易、送你卡時，鈴鐺會通知，可以直接確認或拒絕

## 安裝

1. 瀏覽器安裝 [Tampermonkey](https://www.tampermonkey.net/)。
2. 點這個連結安裝腳本：
   **https://raw.githubusercontent.com/danielwang9299/mudae-helper/main/mudae-helper.user.js**
3. Tampermonkey 詢問是否允許連線到 `mudae.net`、`api.bgm.tv` 時，選「總是允許」。
4. 打開 discord.com，右下角會出現小助手的按鈕（快捷鍵 Alt+M）。

之後有新版本時，Tampermonkey 會自動更新。

## 第一次使用

- 到「設定」按「把目前頻道設為大廳」，之後面板送出的指令都會在這個頻道送。
- 到「背包」按「讀取」，照提示打開一次 Mudae 的私訊，之後就會全自動讀取並回到頻道。
- 想用好友功能，到「設定」的好友名單加入「名字 Discord ID」（Discord 設定 → 進階 → 開發者模式，再對朋友按右鍵 → 複製使用者 ID）。

每個人的資料都只存在自己的瀏覽器裡，不會上傳到任何地方。

## 注意

- **連抽、一鍵結婚、一鍵刪除這類功能屬於自動化操作**，Discord 的服務條款和 Mudae 的規則都可能把它視為違規，使用前請自行評估風險。
- 只支援網頁版 Discord，桌面版程式無法安裝 Tampermonkey。

## 資料來源

- 角色圖片、作品、排名：[mudae.net](https://mudae.net)
- 中文名、中文作品名：[Bangumi 番組計劃](https://bgm.tv) 的公開資料包（[bangumi/Archive](https://github.com/bangumi/Archive)），整理成 `bgm_index.js`
- 簡轉繁：[opencc-js](https://github.com/nk2028/opencc-js)
