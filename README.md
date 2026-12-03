# Mudae 小助手

網頁版 Discord（discord.com）的 Mudae 輔助介面，用 Tampermonkey 執行。

## 功能

- **抽卡**：單抽、連抽（依 `$tu` 剩餘次數）、抽卡紀錄（圖片、中文名、作品、一鍵結婚）
- **背包**：私訊讀取整個後宮，顯示圖片、中文名、作品、kakera 價值
- **祈願**：Wish／Like 清單，單筆刪除、一鍵刪除已被抽走的角色
- **排行榜**：全服角色人氣排名，可疊上伺服器的擁有者資料
- **能力提升**：徽章等級與升級花費
- **倒數計時**：Claim、抽卡、每日獎勵、每日 Kakera、`$rt`，到時間會變成按鈕
- **查詢**：`$im` 查角色、作品角色清單

## 安裝

1. 瀏覽器安裝 [Tampermonkey](https://www.tampermonkey.net/)。
2. 點這個連結安裝腳本：
   **https://raw.githubusercontent.com/danielwang9299/mudae-helper/main/mudae-helper.user.js**
3. Tampermonkey 詢問是否允許連線到 `mudae.net`、`api.bgm.tv` 時，選「總是允許」。
4. 打開 discord.com，右下角會出現 🎴 按鈕。

之後有新版本時，Tampermonkey 會自動更新。

## 第一次使用

- 到「背包」按「私訊讀取背包」，照按鈕指示前往 Mudae 私訊，會自動讀取。這一步也會讓腳本認得你的 Mudae 名稱。
- 按倒數卡片右上的 🔄（送出 `$tu`）取得各種倒數。

每個人的資料都只存在自己的瀏覽器裡，不會上傳到任何地方。

## 注意

- **連抽、一鍵結婚、一鍵刪除這類功能屬於自動化操作**，Discord 的服務條款和 Mudae 的規則都可能把它視為違規，使用前請自行評估風險。
- 只支援網頁版 Discord，桌面版程式無法安裝 Tampermonkey。

## 資料來源

- 角色圖片、作品、排名：[mudae.net](https://mudae.net)
- 中文名、中文作品名：[Bangumi 番組計劃](https://bgm.tv) 的公開資料包（[bangumi/Archive](https://github.com/bangumi/Archive)），整理成 `bgm_index.js`
- 簡轉繁：[opencc-js](https://github.com/nk2028/opencc-js)
