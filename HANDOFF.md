# Shopee Video Script Tool — Handoff

## 2026-12-01 LINE 貨號查詢與免費方案訂單同步

使用者已在自己的 LINE 私訊實測 A826、A842，兩個貨號點「查儲位」都能看到商品。遇到明確的 Durable Objects 免費寫入超限時，貨號選單可繼續讀取既有快照。臨時數字選單若無法安全儲存，訂單明細改以完整出貨單號查詢。私人訂單查詢仍會檢查授權與 30 分鐘資料時效。

舊正式版的訂單資料停在 11/27 13:31。12/1 上午 Cloudflare 正式紀錄顯示訂單同步超過 CPU 上限。NAS 持續保有完整快照。正式處理改為每筆訂單分行讀取，固定分組重用訂單與索引，並分批寫入有變動的資料。NAS 照每 10 分鐘傳送完整 90 天快照，Cloudflare 沿用免費方案。

- Worker 程式提交為 `36f50c1`，正式版本為 `e629ea40-8524-4ad6-a995-5a12166b6488`，流量 100%。部署時比對了程式 SHA-256 與既有綁定、執行設定。正式建置以 `ai-worker/wrangler.jsonc` 啟用穩定分組。
- NAS 修正在 [profit-analysis-cloud 的 main 分支](https://github.com/jachou123-afk/profit-analysis-cloud/commit/18cebf41430e3e7d71e6cf6c32a9c655cd8f30d8)。與 NAS 原有客製程式三方合併，保留備份並回讀正式檔，SHA-256 為 `59d56fdcee864444371ba564261b9fb4621c2546672b5d5a363de8bf1fba70b7`。
- 本機通過 154 項 Worker 單元與回歸測試、3 項 workerd 整合測試及 149 項 NAS 測試。模擬寫入額度用盡時，A826、A842 可開啟選單並讀出測試儲位。正式帳號的每日寫入額度仍受 [Cloudflare 免費方案限制](https://developers.cloudflare.com/durable-objects/platform/pricing/)。
- 台灣時間 11:44:05，首次格式移轉接收 32,571 筆，與 NAS 保存筆數一致，不完整 0 筆。獨立讀回訂單資料時間 11:41:55、保留 90 天、儲存格式 3。該輪建立 1,977 個資料區塊，清理 1,635 個舊區塊，清理失敗 0。區塊數與 Cloudflare 計費列數的計算單位不同。
- 11:53:50，分批寫入版本的第一輪接收 32,571 筆，不完整 0 筆，正式資料時間 11:51:51。訂單重寫 13 個區塊，重用 1,963 個，另清理 1,687 個舊區塊，清理失敗 0。主倉同步接收 3,849 項。
- 12:06:30，分批寫入版本的第二輪接收 32,572 筆，與 NAS 保存及雲端獨立讀回相符。正式資料時間 12:04:35，不完整 0 筆。訂單重寫 42 個區塊，重用 1,934 個，清理 18 個，清理失敗 0。首次移轉後合計連續三輪成功。驗收截至 12/1 中午，完整一天的帳號計費用量仍待觀察。

## 2026-11-30 ERP 訂單分組與寫入額度訊號

- 訂單、單號與貨號狀態索引按固定雜湊分組。滿 96 KiB 時只將該組分成兩組，沿用既有快照切換及舊版備援。交易內容、查詢資料、品項順序和 90 天保留規則沿用既有行為。NAS 仍每 10 分鐘送完整快照。
- 讀取支援舊版與 `orderStorageFormat=3`。預設使用舊版寫入，`ERP_ORDER_STABLE_STORAGE=true` 或編譯預設 `__ERP_ORDER_STABLE_DEFAULT__=true` 啟用新版寫入。關閉新版寫入時仍可查新版快照，並保持真正的更新時間。已發布新版快照後，回退應使用支援兩種格式的程式。關閉寫入只能短暫使用，既有資料過期規則持續適用。
- 明確的 SQLite Durable Objects 每日寫入超限回應 `429 / CF_DO_ROW_WRITE_LIMIT`，適用訂單與主倉儲位同步供 NAS 延後重送。原子切換成功後的舊區塊清理若失敗，成功回應仍反映已發布的完整快照。
- 離線驗證：152 項 Node 單元與回歸測試、3 項真正 workerd 整合測試通過。24,000 筆合成訂單在新版逐筆雜湊與舊版一致；移除一筆後，23,999 筆餘下訂單也逐筆一致。首次寫入 1,434 個資料／索引區塊，其後移除一筆共改寫 9 塊並重用 1,425 塊，該輪也回收 992 個舊版區塊／引用頁。這些是測試環境的儲存操作統計。
- 帶簽章的 LINE webhook 驗證舊、新格式的完整出貨單回覆一致，新版熱門貨號查得 600 筆並正常分頁，未授權回覆拒絕，已到期單號查無。新版寫入停用後仍可讀取現有資料。正式 LINE 與自然排程待部署回讀。
- 正式上線前先核對當前 Cloudflare 版本、設定、資料快照與寫入額度。先部署雙格式讀取及錯誤分類，再驗證自然輪。確認首次移轉有足夠額度後才啟用新版寫入，等原排程寫入完整快照。回讀筆數、來源時間、90 天保留、LINE 代表查詢，以及完整度及寫入統計。

## 2026-10-29 訂單同步 CPU 超時修復（已正式部署，連續兩輪自然排程驗收通過）

- Cloudflare 正式紀錄確認 15:56:23.964 的 `/erp-orders/sync` 為 `exceededCpu`，CPU 32,500 ms、wall 75,550 ms，部署 version `2505cae5-8855-4d7a-a86d-641c61170c4d`；外部 `/erp/orders/push` 15:56:42 回 HTTP 500。不是因為訂單格式或既有 20,000 筆限制。
- 重用兩個排序 Collator；每筆訂單的 alias 共用查詢位置；完成階段後清除中間 Map／索引桶。單筆大小檢查併入分塊，每筆只序列化一次，仍在任何寫入前完成全量驗證。
- 完整保留 90 天訂單、所有業務欄位、alias／SKU 查詢、原 413 契約、原子 active 切換及舊快照。未加額外 NAS 重送或改庫存排程。
- 驗證：138 項單元測試、2 項真實 workerd 整合測試均通過。實際 63,479,206 bytes／23,946 筆／519,160 aliases，修改前後完整快照雜湊、儲存位元組與同步統計一致；測試業務資料只留在私人工作區。
- 本機 CPU 含 GC 與假儲存開銷，不能當成正式節省率。以下正式數字來自 Cloudflare 事件，屬不同自然快照的觀測，不能解讀為固定節省率或永久不觸及上限的保證。
- API 已確認本帳戶 Free plan 不允許設定 CPU limit（400／100328）；嘗試未套用，沒有升級方案，正式設定保持原狀。
- 修正提交 `002e75b3727fcdc82b3361c2c3f60e97f53f1ca2` 已推送 `agent/line-schedule-handoff`。17:04:10 content-only 部署 version `08555286-a169-4f24-bc18-a5001f9790ac`、deployment `086e535a-4835-4b1d-b137-f5ffa18f36a0`，100% 流量。正式程式 SHA-256 `d4a4480496e23be032b8fb62e464208bbd0b66d7fcac30af086efad67ab11b8b` 與測試包一致；完整 settings 部署前後相同。
- 第一輪 17:10 自然排程：17:13:23 內部 `/erp-orders/sync` 與外部 `/erp/orders/push` 均 HTTP 200／outcome=ok，使用上述新 version；CPU `19,340 ms`、wall `35,857 ms`，requestId `7018848e26f3acb48b6a5ef91897a337`。修正前 16:53 成功輪 CPU `29,358 ms`、wall `60,155 ms`。本輪 accepted=received=`23,960`、incomplete=`0`、aliasCount=`519,504`，63,512,965 bytes；17:13:26 NAS 整輪 success。
- 同輪 LINE 庫存 3,783 貨號通過。17:15:24 獨立 GET 讀回訂單 active=true／23,960 筆／90 天保留／updatedAt=17:11:54；清貨庫存 updatedAt=17:10:59，兩筆代表商品存在、missingSkus=[]。
- 17:17:16 另外核對完整 NAS checkpoint：原基線 23,943 筆、第一個失敗輪待重送的 23,944 筆均全數保留，缺少 0 筆；最新 23,960 筆較基線新增 17 筆。此為交易保留驗證，與雲端 ACK／唯讀回查共同判斷完整性。
- 第二輪 17:20 自然排程：17:23:27.867 內部同步 outcome=ok，CPU `18,918 ms`、wall `39,380 ms`，requestId `b0ca525ef56e29d7098655d93f002e80`。17:23:28 NAS ACK accepted=received=`23,962`、incomplete=`0`、63,521,476 bytes；17:23:31 整輪 success。17:28:46 獨立 GET 讀回 active 訂單 23,962 筆／alias 519,536／90 天保留；庫存 updatedAt=17:21:00，代表商品 missingSkus=[]。
- 採購網站的 180 秒逾時是另一項未完成問題：NAS 已增加完整庫存 ACK 驗證與安全傳輸階段診斷，採購仍按自然排程更新；Sites 工具本會話不可用，尚未取得該站正式來源與失敗日誌，未用舊 Git 副本覆蓋。請接續 `profit-analysis-cloud/docs/ERP_SYNC_LOAD_REDUCTION_2026-10-29.md`，不要盲目補 POST 或宣稱逾時已根治。

## 2026-10-20 群組一般聊天不再自動搜尋 ERP（已正式部署）

- 使用者回報「蝦皮 影片群」一般聊天「影片多拍點3q」被長頸鹿超級小幫手誤當商品關鍵字，要求不要在群組插話。目標服務為 @059hdfyo 的 shopee-video-script-ai；此次群組／多人聊天室共用相同規則，另一帳號 @037vajci 不在範圍內。
- 根因為 parseWarehouseSearchCommand() 原本將幾乎所有自由文字當成商品關鍵字。現群組／聊天室未 @小幫手時，只接受以「查／查詢／搜／搜尋／儲位」加空白或分隔符號開頭的商品關鍵字指令，例如「查 洗衣袋」、「查詢：洗衣袋」。一般聊天與單獨品名保持靜默；「查好了，謝謝」也不會誤判。@小幫手加關鍵字與私訊裸關鍵字仍可使用。
- 貨號直查、完整儲位、既有廣告影片排程／完成／取消完成、訂單權限、ERP 同步與儲位寫入確認流程維持原行為。LINE 使用說明同步更新群組查詢用法。未代傳群組或私訊測試訊息，未執行 ERP 寫入。
- 修改前即時 fetch 確認 agent/line-schedule-handoff 與 upstream 為 0/0、工作樹乾淨，HEAD 5b2d8063de19983d3013d198e622f118930fe78c。正式基底 version 9c5e8285-7b3d-4230-a91e-61bfc660a6fa，原程式 SHA-256 d716328ec0a1473124a8935eb6bdbf71ae1527f5ce3cc3274b411378fe3c9391 與交接相符。
- 驗證：137/137 單元與回歸測試、node --check、git diff --check、Wrangler 4.151.1 dry-run 通過；回歸覆蓋兩類群聊共 16 次靜默、8 次明確搜尋、@關鍵字與私訊裸關鍵字，既有貨號與排程測試保留。
- 2026-10-20 22:28:33（Asia/Taipei）以 content-only API 正式部署 version 2505cae5-8855-4d7a-a86d-641c61170c4d，deployment 1bde84e9-5286-4707-b2a0-9ea5d065bacf，100% 流量。回讀正式程式 SHA-256 5e186347614e274eb0e066f4a0deb4112306ff2d48992d8cc3dae94cb4762f3f 與本機測試打包檔一致；完整 settings 部署前後完全相同。公開根 GET 405；未認證 reader/status、erp/writeback/status、erp/orders/status 均為 401。
- 程式與部署已完成，真實 LINE 畫面尚待使用者自然聊天驗收；本輪測試均為本機模擬，沒有代發 LINE 訊息。

## 2026-10-17 訂單 413 根因修正（已部署；訂單／庫存／NAS 正式驗收通過）

- 23:12:37 台灣正式自然訂單推送共 53,851,665 bytes、20,276 筆，內部明確回 ORDER_LIMIT_EXCEEDED（limit=20000、received=20276）。並非 duration quota、單筆大小或索引問題；不能刪掉超過的 276 筆或縮短 90 天保留期處理。
- 同輪受認證 /reader/status 與 /erp/writeback/status 都 HTTP 200、connected=true，reader browser.started=true；Tailscale NAS 在線與管理埠可達另有獨立確認。庫存 23:11 自然同步 3,776 貨號成功，詳見下節。
- 外層不再 request.text() + JSON.parse() 後複製整包本文，改直接串流轉送 DO；新增 order-stream.js，以鎖定 @streamparser/json 0.0.26 逐筆解析並即時套原白名單，不保留完整原始 orders 陣列。正規化業務資料仍需記憶體，既有排序、96 KiB 分塊、索引與原子快照均保留。
- 移除造成事故的固定 20,000 筆限制，依 100 MiB 輸入位元組界線保護；完整 JSON 與每筆驗證結束前不寫入快照；錯誤格式在位元組界線內讀完上傳再回覆，避免主動取消合法大小請求造成連線重置。空、無效、重複交易、重複頂層欄位、半截／錯誤 JSON、超過整包或原單筆限制均拒絕並保留舊版。沒有截去訂單，NAS 原始 CSV、索引、90 天保留、匯出與排程不變，也沒有 ERP 寫入或 LINE 訊息。
- 回應及安全日誌新增 receivedOrderCount 與 incompleteOrderCount（既有明細截斷旗標計數），正式驗收需 receivedOrderCount=orderCount 且 incompleteOrderCount=0 才可宣稱這輪完整。
- 驗證：137/137 單元／回歸測試、語法、Wrangler 4.151.1 dry-run；官方 Miniflare/workerd 大容量與休眠整合測試 2/2。容量測試輸入 59,043,778 bytes、20,276 筆，逐筆核對貨號／品名／規格／數量／單價／小計／儲位／出貨單與平台單號；共 60,828 件、金額 800,902（20,276 × 39.5）均一致。第二次相同內容 writtenBlocks=0，錯誤串流保留前版。測試資料為本機合成，不接觸正式 NAS/ERP/LINE；測試用讀取入口未進正式來源。
- 功能提交 41e217065f3ab640760f0c5fe1774ddc03d9aa6f 已推送交接分支並回讀遠端 SHA 相符。2026-10-17 23:24:39（台灣）content-only 正式部署 version 9c5e8285-7b3d-4230-a91e-61bfc660a6fa，deployment 14e7697c-c02d-4add-8685-e7eb2e444a61，100%。回讀正式來源 SHA-256 d716328ec0a1473124a8935eb6bdbf71ae1527f5ce3cc3274b411378fe3c9391 與測試打包一致；完整 settings 部署前後相同。公開根 GET 405；未認證訂單與兩條 NAS 狀態入口 GET 401。正式自然同步驗收已通過，證據如下。
- 23:32:41 開始的自然 /erp/orders/push 與內部 /erp-orders/sync，於 23:34:26 查核時均已完成 HTTP 200、outcome=ok、exceptionCount=0，承接上述正式 version。NAS 本文 53,877,546 bytes；receivedOrderCount=20285、orderCount=20285、incompleteOrderCount=0，aliasCount=440808、skuStatusEntryCount=2778。沒有截去超過原門檻的 285 筆，也沒有縮短保留期。
- 同輪訂單 changed=true、writtenBlocks=578、reusedBlocks=579、writtenManifestPages=3、writtenGarbagePages=1、deletedBlocks=350、cleanupFailed=0。這是原增量快照機制只寫變動內容並安全清理退休區塊的操作計數；不能換算成帳號整日額度節省率。
- 新版 23:31:13 自然 /erp/locations/push 及 /warehouse-locations/sync 均 HTTP 200，itemCount=3776；changed=false、reusedBlocks=299、writtenBlocks=0、cleanupFailed=0，本文 1,341,805 bytes。庫存同步在訂單修正後仍正常。
- 新版同輪背景查核正確兩個獨立 broker：readerStatus=200、readerConnected=true、browserStarted=true；writebackStatus=200、writebackConnected=true。沒有送出 ERP 回寫工作或 LINE 訊息；連線正常不等於已檢查 NAS RAID／硬碟、Shopee CAPTCHA 或所有其它 NAS 工作。
- 本次訂單 413、庫存同步及兩條 NAS 應用連線的驗收已完成。整日 Durable Objects duration 統計／節省百分比仍未取得，本次成功不能代替該統計；不要宣稱已量得 80% 或保證日後不會達其它平台上限。


## 2026-10-17 23:12 訂單 413 診斷進行中；庫存自然同步已成功

- 使用者已明確授權查清並修正訂單 413、完整保留訂單資料、不影響作業，同時驗證庫存與 NAS。目標僅 @059hdfyo；本輪不送 LINE、不執行 ERP 寫入、不變更認證或付費方案。
- 在原有認證後記錄 ERP_SYNC_DIAGNOSTICS，僅包含錯誤碼、限制值與計數；不記錄交易號、內容或認證。訂單推送另以 waitUntil 背景唯讀查詢既有兩個 broker 的受保護狀態，NAS_BROKER_HEALTH 僅記錄連線布林值、browser.started 與 HTTP 狀態。沒有新公開診斷入口、資料庫寫入或定時器。
- 127/127 測試及 Wrangler 4.151.1 dry-run 通過。診斷部署先為 5de3e883-fb73-4d83-8ac3-253dc1d1837b，整合正確 broker 健康讀取後為 4a8dfe45-76b0-4515-95e2-7ae148f32c0d，deployment 06f5fc1f-6713-424c-90cd-fbc56c54896c，100%。正式來源 SHA-256 f222cbd7f4c30581d83d083419f1550ba26d29c73498f18ff462c589866474c3；部署前後完整 settings 相同。此為診斷部署，尚未完成 413 根因修復。
- 23:11:15 台灣自然庫存 /warehouse-locations/sync HTTP 200，itemCount=3776，changed=false、reusedBlocks=299、writtenBlocks=0、cleanupFailed=0；外部 /erp/locations/push HTTP 200，1,341,805 bytes，無 quota exception。這是當輪庫存成功證據。
- 本機 Tailscale 正常執行，NAS_D224 在線且 100.105.238.51:5001 可達；192.168.1.126 LAN 位址不可達。SMB 設定區尚無可用存取，瀏覽器建立 DSM tab 逾時。網路可達不能代替兩條應用連線驗收；等待下一輪自然訂單推送的受認證健康結果。不要將 global snapshot DO 的空 socket 欄位當成兩個獨立 broker 的狀態。
- 尚待：自然訂單 413 具體 error code、對應修復、正式訂單發布成功及兩條 NAS broker 健康結果。本輪不縮短 90 天、不丟棄訂單、不改 NAS 排程。


## 2026-10-17 重置後查核：訂單同步 HTTP 413；整體驗收尚未完成

- 本輪依使用者「狀況如何」進行正式唯讀驗收；未修改程式、重新部署、ERP 資料、認證或付費方案。修改前 fetch 確認既有交接分支與 GitHub 一致、工作樹乾淨。
- 2026-10-17 22:41 起（台灣）即時確認 Cloudflare 正式 deployment 仍為 55185999-db43-4f96-b227-9d34daea340e，version 9f95bcf5-0a7a-4bb3-890a-9418be6d0b06 承接 100% 流量。
- Gmail 查詢沒有發現指向下一次重置的新一輪額度警告。今日 08:08:41 到達的信仍寫 2026-10-17 00:00 UTC 重置，不能單靠到信時間判定重置後又耗盡。沒有新信本身也不能證明同步成功。
- 22:45:19 的自然 POST /erp/orders/push 及 22:45:21 的內部 POST /erp-orders/sync 均承接上述新版、HTTP 413、outcome=ok、exceptionCount=0；本次觀察沒有 duration quota exception。這只證明請求能進入應用程式，該輪訂單未成功發布。
- 原程式 publishErpOrders() 的 413 分支包含：訂單總數超過 20,000、單筆 alias 超過 500、單筆正規化訂單超過 96 KiB、單個索引項目超過 96 KiB。這些檢查在切換 active snapshot 前拒絕，保留上一版。本輪尚未取得 NAS HTTP 回應本文，不能斷定是哪一個分支，也不能以放寬上限或截斷資料當作修復。
- Cloudflare GraphQL 統計 API 22:43 回覆 budget depleted、要求等 5 分鐘；22:48 等候後只重查一次仍被相同限制拒絕。既有 Wrangler OAuth 呼叫 Workers Observability 歷史查詢回 HTTP 403；本輪未擴大權限。瀏覽器驗證也未能取得可讀的新用量頁面，因此當日 duration 與節省百分比仍未知。
- 仍待驗收：庫存自然 /erp/locations/push 成功、兩條 NAS 連線及真實查貨／圖片行為，以及完整當日 duration 比較。下一步先從 NAS 同步程式的 413 回應取得 error code 與限制數值，再決定訂單分塊／索引調整；不要省略原始訂單、品項或數量。


## 2026-10-16 NAS 待命連線改為可休眠（已部署；額度重置後正式驗收）

- 使用者已授權本次修改；目標為長頸鹿超級小幫手 @059hdfyo 的 shopee-video-script-ai，另一帳號 @037vajci 不在範圍內。
- 10/14、10/15 的 Cloudflare 通知原文均為 duration 額度耗盡，與 9/25 的 rows-written 事件不同。查核時帳號只有 LineActivation 一個 namespace；原版兩條一般 accept() NAS WebSocket 會持續消耗執行時間。
- 修改前即時 fetch：agent/line-schedule-handoff 與 upstream 一致、工作樹乾淨，HEAD 4621350714f2b5067ae0a9d255256bd62b27ae9e。Cloudflare 正式版本仍為 c7aa1fc0-71df-4d24-8869-bd2b62f2d326；下載原程式 SHA-256 b6983703f9abaff7d7a70c2b7fc2dedcffb97074054ef2b1cf19bd8b07423e7c 與既有基準相符。
- NAS 讀取與 ERP 回寫以 acceptWebSocket() 接受並分別標記 nas-reader／erp-writeback；建構時由 getWebSockets() 恢復有效連線。reader hello 放入小於 2 KiB 的連線 attachment，不新增資料庫寫入。
- 收訊、關閉、錯誤改由 Durable Object 事件處理；只接受目前連線的回覆。既有工作編號、等待中 HTTP 請求、有限逾時、斷線拒絕、確認流程與不自動重送回寫保留。閒置不建立保活計時器。每 600 秒的 NAS HTTP 同步、增量快照及 30 分鐘失效限制均不變。
- 驗證：語法、git diff --check、125/125 單元／回歸測試通過，Wrangler 4.151.1 dry-run 成功；另 1/1 官方 Miniflare/workerd 整合測試強制真正休眠，確認兩類連線建構子重跑、客戶端不斷線、喚醒後各完成一次本機模擬工作、延遲重複回覆不重送。測試沒有連線正式 NAS、ERP 或代送 LINE。
- 功能提交 c57ed2d711ac808961492a3b9690c48aa36ece90 已推送目前交接分支，回讀 GitHub SHA 相符。2026-10-16 22:32:17（台灣）以 content-only API 正式部署，deployment 55185999-db43-4f96-b227-9d34daea340e、version 9f95bcf5-0a7a-4bb3-890a-9418be6d0b06 承接 100% 流量；正式程式回讀 SHA-256 44511a53d474ab470e12d5166798fbd9062b52861b4676d505240362da852e07 與本機測試打包檔一致。部署前後完整 settings 比對相同，未修改任何 binding、Secret、相容日期、observability、placement 或 usage model。
- 正式根網址 GET 為預期 HTTP 405；未授權 /reader/status、/erp/writeback/status、/erp/orders/status GET 均為 HTTP 401，Live Logs 確認這些請求承接新版本。此電腦沒有可用的正式 NAS 同步金鑰，未冒用其它服務金鑰或代送 LINE／ERP 寫入。
- 重要限制：本輪讀到 Cloudflare 2026-10-16 22:27:49（台灣）的新信，原版在修正發布前已再次耗盡 duration；通知指定 2026-10-17 00:00 UTC（台灣 08:00）重置。部署不會恢復免費額度。不能以部署成功或本機整合測試宣稱正式同步、NAS 連線或節省率已通過。
- 發布後 Live Logs 證據：22:39–22:41 兩條 /reader/connect、/erp/writeback/connect 均有 NAS 自動重連請求；22:41:11 自然 /erp/locations/push 亦抵達新版。這些請求承接 version 9f95bcf5-0a7a-4bb3-890a-9418be6d0b06，均回 HTTP 500，exception 明確屬於 duration 配額限制，不能誤報連線或自然同步成功。觀察只保存路徑、狀態、版本與錯誤分類，未保存認證標頭或業務內容到 Git。
- 重置後接手驗收：查看新版本自然 /erp/orders/push、/erp/locations/push 與內部快照同步成功紀錄，確認兩條 NAS 連線重新接上、查貨／圖片正常，最後比較完整閒置時間窗與整日 duration。ERP 回寫先以本機模擬驗證，真實寫入仍遵守既有使用者確認流程。未建立額外排程或調升付費方案。


## 2026-09-26 同步寫入節省（已部署；自然同步待免費額度重置驗證）

- 使用者確認先做「內容相同不重寫」與「只寫變動區塊」，NAS 仍每 600 秒檢查 ERP，推送格式與 NAS 程式維持相容。
- 本次先由 Cloudflare 正式 Worker `shopee-video-script-ai` 取回目前承接 100% 流量的 `0159b0ad-6657-4cee-a635-5cdf33b0f745`（2026-09-17 部署）完整程式。GitHub 舊 HEAD `36e3a60` 不含現行訂單分頁索引與儲位寫回功能；已以正式部署內容重建 `src/index.js` 基底，避免舊版覆蓋。取回原始 JS 的 SHA-256 為 `c872d516ca1eb7701c7eecefe8d52d528d82600dfb09223c690394f83090132f`。打包產生的格式差異屬來源復原，不能據此刪除既有功能。
- `snapshot-blocks.js` 以業務內容雜湊共用不可變資料區塊，變動區塊與引用表寫完才切換 active；完全相同時保留資料版本，只更新成功檢查時間。訂單 `lastSeenAt` 只供 NAS 90 天保留期使用，Worker 不再把它寫入業務區塊；新增、刪除或過期移除的訂單仍會觸發變動。
- 引用表每頁小於 48 KiB，active metadata 不內嵌大型引用表；清理佇列也分頁。保留 active 與前一版所有共用資料，清理失敗可於後續同步重試；互斥發布與時間檢查避免舊請求覆蓋新快照。
- 既有舊格式與 `indexFormat:2` 訂單分頁皆可讀；直接貨號、關鍵字、儲位反查、圖片清單與訂單查詢均透過引用表讀取。保留原有 LINE 權限、30 分鐘失效限制、PII 白名單及正式儲位寫回保護；本次不執行 ERP 寫回或代送 LINE 訊息。
- 新增 `SYNC_SNAPSHOT_SAVINGS` 結構化紀錄與推送回應 `syncStats`，僅包含區塊寫入／重用／清理數量，不含商品、訂單或個資。這些是本同步的 storage 操作計數，不等於帳號總計費 rows；圖片快取、LINE 使用者選單等其他寫入仍存在。
- 驗證：`node --check src/index.js`、`node --check src/snapshot-blocks.js`、`node --test test/*.test.mjs` 共 113/113 通過，Wrangler 本機 dry-run 打包通過。涵蓋無異動兩類同步各只 1 次 active put、單品異動三種查詢、大於 496 KiB 訂單重新分塊、失敗回復、三代共用回收、4,000 塊的引用表、並行拒絕與旧格式升級。獨立複核未見 P0/P1。
- 功能提交 `b91bde675489c62989cd0612dc6281949f3f14c7` 已推送 `agent/line-schedule-handoff` 並回讀遠端 SHA 相符。2026-09-26 00:39:19（台灣）透過 content-only API 正式部署 `c7aa1fc0-71df-4d24-8869-bd2b62f2d326`，deployment `235c9605-0a2d-4822-9fb7-e012058474a6` 承接 100% 流量。回讀正式程式 SHA-256 `b6983703f9abaff7d7a70c2b7fc2dedcffb97074054ef2b1cf19bd8b07423e7c` 與本機測試打包檔一致；部署前後 bindings（含 Secret 名稱）、compatibility、observability、placement、usage_model 完全一致。
- 部署後公開根網址 GET 為預期 HTTP 405；未授權 `/erp/orders/push`、`/erp/locations/push` POST 與 `/erp/orders/status` GET 均為 HTTP 401。沒有傳送正式測試資料或 LINE 訊息。本機同步設定不含可用的正式 Worker token，NAS SMB 設定檔亦無法取得，因此沒有宣稱已完成授權狀態端點或真人 LINE 畫面驗收。
- 00:40:42（台灣）Cloudflare Live Logs 已確認自然 NAS `/erp-orders/sync` 承接版本為 `c7aa1fc0-71df-4d24-8869-bd2b62f2d326`，仍回報 `Exceeded allowed rows written in Durable Objects free tier.`；00:40:45 外部 `/erp/orders/push` 亦同。這證明自然排程已接新版，但不代表新快照已成功發布；須於 08:00 額度重置後再核對 `SYNC_SNAPSHOT_SAVINGS`，不可先宣稱 LINE 或同步已恢復。
- 實際節省率需等自然 NAS 同步驗證。先前免費 rows-written 額度已耗盡，部署不會重置額度；UTC 00:00（台灣 08:00）後才能驗證自然寫入。若 staging 寫入失敗且 rollback delete 同時因配額失敗，未發布的孤兒 block 可能殘留；本次不掃描或刪除未知舊資料。
- 認證：使用者明確核准官方 Wrangler 僅 `account:read`、`workers_scripts:write`、`offline_access`；憑證由本機 Wrangler 管理，不進 Git。

## 下一台電腦開始工作前（必須先執行）

下一位 Codex 在公司電腦讀到本文件後，必須先同步本交接分支，再進行任何修改；不需要使用者自行輸入指令：

```powershell
git status -sb
git fetch origin
git switch agent/line-schedule-handoff
git pull --ff-only origin agent/line-schedule-handoff
```

- 同步後確認 `git rev-parse HEAD` 至少包含本次交接提交，並重新讀取完整 `HANDOFF.md`。
- 如果 `git status -sb` 顯示公司電腦有未提交或未追蹤的內容，不可覆蓋、重設或刪除；先檢查差異並向使用者回報，再安全整合。
- 工作目標帳號是 `@059hdfyo`。`@037vajci` 是使用者另外使用的帳號，不可修改。
- 正式功能以本文件最上方最新交接及已核對部署為準。2026-09-26 已復原線上既有且受白名單、備份、使用者確認與回讀驗證保護的儲位寫回流程；不得以舊演練版覆蓋。同步維護任務本身不得執行 ERP 寫回。

## 交接文件維護規則（永久執行）

- 每次修改程式、設定、測試、LINE 選單、Cloudflare Worker、NAS、ERP 整合或操作流程，都必須在同一次工作中主動更新本 `HANDOFF.md`，不需要等待使用者另外下指令。
- 交接更新至少記錄：台北時間日期、修改內容與原因、影響帳號／服務、安全限制、測試結果、是否已部署、部署版本或提交，以及尚未完成或被阻擋的事項。
- 如果修改尚未發布，必須明確寫「尚未部署」；如果已發布，必須記錄可核對的部署版本。不可讓交接文件把本機修改誤寫成正式上線。
- 修改完成後應將交接文件與相關程式一起提交並推送到目前的雲端交接分支，除非使用者明確要求不要提交或不要推送。
- 不得把密碼、Token、Cookie、登入狀態、私鑰或其他秘密值寫入交接文件或 Git。

## LINE 私訊查 ERP 訂單（2026-08-28 起；2026-08-29 子貨號／儲位版已正式部署並完成 LINE 畫面驗收）

### 2026-09-02 指定 5 位私訊使用者直接授權（已完成）

- 使用者在 LINE Official Account Manager 畫面指定 5 位聯絡人後，已於正確帳號 `@059hdfyo` 逐一核對聊天室名稱與唯一 user ID；沒有修改另一個帳號 `@037vajci`，也沒有授權其他聯絡人。
- 5 個 user ID 已直接寫入正式 Durable Object 的訂單查詢授權紀錄，寫入後即時回讀為 `requested=5`、`authorized=5`。Durable Object 只保存 user ID 的 SHA-256 雜湊與授權時間，不保存原始 ID；原始 ID、聯絡人名稱與一次性密鑰都未寫入程式碼、Git 或本文件。
- 授權範圍只包含既有的一對一 ERP 訂單查詢：狀態、出貨單號、平台單號、品項、規格、數量、單價、金額與出貨資訊；既有 PII 白名單仍會排除收件人／買家姓名、電話與地址，群組與聊天室仍不回傳訂單資料。
- 寫入前先部署一次性 Bearer 管理入口；未帶密鑰的正式請求實測為 HTTP 401。5/5 寫入完成後，已刪除 `LINE_ORDER_ADMIN_TOKEN` Cloudflare Secret、移除一次性入口並重新部署乾淨來源；一次性程式碼沒有提交到 GitHub。
- 驗證：最終來源 `git diff --check` 通過，Worker 測試 84/84 通過；最終 Cloudflare Worker version `a98ab30e-2e7c-4466-a859-e22662269989` 已正式部署。待真人驗收：上述任一已授權使用者在 `@059hdfyo` 私訊輸入貨號，例如 `K119` 或 `A817`，應可選 `查訂單` 並取得三種狀態結果。

### 2026-09-01 貨號導向的訂單狀態查詢（已正式部署，待 LINE 畫面驗收）

#### 狀態清單 10 秒數字直達（由 5 秒延長；已正式部署，待 LINE 畫面驗收）

- 在 `A817 → 查訂單 → 新訂單／可出貨／出貨中` 的結果清單出現後，已授權的一對一 LINE 使用者可於 10 秒內直接輸入畫面上的編號，Worker 會優先精確查詢該張完整出貨單，不會把數字交給既有廣告影片排程。第 2 頁沿用畫面上的 `11～20`，不是重新從 1 開始。
- 選單只保存 ERP 快照版本、貨號、狀態、頁碼、畫面編號範圍與完整訂單查詢鍵；LINE user ID 仍只以 SHA-256 雜湊作儲存鍵，不保存商品、買家或收件資料。成功選取後立即刪除；超過 10 秒、ERP 快照換版或換頁／切換狀態都不沿用舊對應。
- 驗證：`node --check ai-worker/src/index.js`、84/84 項 Worker 測試與 `git diff --check` 通過；涵蓋 10 秒有效期、逾時拒絕、第 2 頁 `11～12` 範圍、一次性選取、數字路由優先、完整訂單明細與 PII 不回覆。功能 commit `6d4d8b2170ec5ede4643a580e388a04c02155769` 已推送到正式 `agent/line-schedule-handoff` 分支；Cloudflare Worker version `2e63d014-e275-4b48-8ead-7c264d89a82b` 已於 2026-09-01 17:52（Asia/Taipei）正式部署並承接 100% 流量。部署後公開根網址為預期 HTTP 405，未授權 `/erp/orders/push` POST 為 HTTP 401。待驗收：在 `@059hdfyo` 私訊依序輸入 `A817`、選 `查訂單` 與一個狀態，再於 10 秒內輸入畫面編號，應直接顯示該張完整訂單。

- 目標帳號僅 `@059hdfyo`。一對一私訊只輸入貨號（例如 `A817`）時，先顯示 `查儲位`／`查訂單`；選 `查訂單` 後再顯示 `新訂單`／`可出貨`／`出貨中`，選完直接列出符合的完整出貨單號、符合貨號的品名／規格／數量，每頁 10 張並可翻頁或切換狀態。
- `儲位 A817`、`完整儲位 A817` 保留既有直接查儲位行為；群組的裸貨號也維持原本查儲位，不顯示訂單選項。訂單查詢仍只允許已授權的一對一 LINE user，按鈕只帶貨號、狀態及頁碼，不保存新的使用者選單狀態。
- ERP 訂單同步新增 128 個 `status + SKU` bucket，只索引上述三種狀態；子貨號（例如 `A817-01`）同時索引 parent `A817`，所以查主貨號會包含其子貨號，查子貨號仍維持精確。既有 active 快照在下一次 NAS 同步前會使用有界 chunk 掃描相容，不需先改 NAS 程式或重建資料。
- 回覆不包含收件人、姓名、電話、地址或金額；Worker 原有 PII 白名單、30 分鐘快照失效保護及一次性訂單授權均保留。這版依使用者最後指定只做 ERP 訂單狀態篩選，不宣稱是列印時間篩選，也沒有寫入 ERP、修改 Secret、D1／KV schema、NAS 程式或 `@037vajci`。
- 驗證：`node --check ai-worker/src/index.js` 與 84/84 項 Worker 測試通過；涵蓋私人貨號兩段式按鈕、三種狀態、未授權拒絕、parent／child SKU、舊快照相容、PII 不回覆、既有群組與直接儲位指令回歸。功能 commit `270700842f34b967135fdb22ee0b3b2f582dd69b` 已推送到正式 `agent/line-schedule-handoff` 分支；Cloudflare Worker version `3797b587-83df-4be7-856d-7b246f0739d5` 已於 2026-09-01 17:29（Asia/Taipei）正式部署並承接 100% 流量。部署後公開根網址為預期 HTTP 405，未授權 `/erp/orders/push` POST 為 HTTP 401。待驗收：在 `@059hdfyo` 一對一私訊重新輸入 `A817`，應先看到 `查儲位`／`查訂單`，再確認三種訂單狀態按鈕與結果。

### 2026-08-29 完整出貨單精準查詢／同尾號分流（已部署，待新版 LINE 畫面驗收）

#### 清單後直接輸入序號（已部署，待 LINE 畫面驗收）

- 使用者實測 `10745966` 正確列出 16 張後，直接輸入 `11` 卻被既有「蝦皮廣告影片排程」數字路由接走。原因是出貨單清單原本只顯示編號、沒有保存本次待選脈絡。
- 正式版現會在已授權的一對一私訊中，把多張出貨單清單保存為 5 分鐘短效待選狀態；輸入 `11` 會優先精準查詢第 11 張 `0350010-10745966`。選取成功即刪除；輸入超出範圍會提示 `1～16` 且保留本次選單。
- 待選狀態只保存快照版本、交易序號與完整出貨單號，不保存商品或買家資料；LINE user ID 僅以 SHA-256 雜湊作儲存鍵。不同使用者、過期狀態、ERP 快照換版、待更新／截斷清單都不能沿用；選取時仍重新走 exact ERP 訂單查詢，不回放舊明細。
- 沒有有效出貨單待選狀態時，裸數字仍交由原廣告影片排程處理；手動輸入另一個訂單號，或切換到廣告排程新增／列表／完成／取消流程時，都會先清除舊訂單選單。過期或 ERP 快照換版則明確要求重新輸入交易尾號，不會落入廣告回覆。
- 新訂單選單採 fail closed：儲存前先刪除上一筆；若新選單驗證、儲存或清除失敗，就不顯示可能造成誤選的新編號清單，避免數字指向上一筆交易。
- 驗證：`node --check ai-worker/src/index.js`、81/81 項測試與 `git diff --check` 通過；測試包含實際 16 張清單輸入 `11`、數字選取優先序、廣告流程切換、使用者隔離、五分鐘失效、快照換版、儲存失敗清舊、超出範圍、一次性選取、手動查詢清除及原始 user ID 不落地。功能 commit `8e8e3e2`，跨流程安全修正 commit `6b9bc0a`；複核未發現剩餘 P0／P1。
- Cloudflare Worker version `93768856-f1e9-4f2b-8b89-b5e7660d8de3` 已於 2026-08-29 10:49（Asia/Taipei）正式部署；部署後公開根網址為預期 HTTP 405，未授權 `/erp/orders/push` POST 為 HTTP 401。本次只改 Worker，NAS 程式與同步格式不需變更。
- 待驗收：在 `@059hdfyo` 私訊重新輸入 `10745966`，收到 16 張清單後於 5 分鐘內輸入 `11`；預期直接顯示 `0350010-10745966` 的出貨單內容，不再出現蝦皮廣告回覆。

- 使用者已確認查詢規則：完整 `前綴-尾號` 只回該張出貨單；只輸入尾號時，唯一命中直接顯示，多張命中則以自然數字順序列出完整號碼並分頁（每頁 20 張），絕不跨張合併；`全部 {尾號}` 才顯示整筆交易彙總。完整號碼查無資料時不可退回尾號搜尋。
- 回覆改為先列完整出貨單號、平台、平台單號、狀態與出貨方式，再依商品分組；每個規格固定保留 `貨號｜款式｜×數量`，下一行顯示 `儲位｜單價｜小計`。本張商品小計與整筆交易總計分開呈現；缺少 ERP 欄位一律顯示「未提供」，不猜值。
- Worker 會以 30 分鐘內主倉快照的 exact 唯一子貨號補儲位，不覆蓋訂單原值；長訊息保留 ERP 更新時間。舊快照若沒有逐張明細，只會提示等待新版同步，不會偽造或拆分結果。
- 安全界線：NAS／Worker 皆重套 PII 白名單；空、無效、重複交易或明細小計矛盾時停止發布並保留上一版。alias 超量、單 bucket／單訂單超過儲存上限或逐張明細遭截斷時也整批拒絕，避免部分索引被設為 active。
- 驗證：Worker `node --check`、79/79 項測試與 `git diff --check` 通過；來源功能 commit `e3dc5df`。Cloudflare Worker version `cabced97-b532-412b-be31-ce2f5451bdb4` 已正式部署；公開根網址為預期 HTTP 405，未授權 `/erp/orders/push` POST 為 HTTP 401。
- 2026-08-29 10:20:30（Asia/Taipei）Cloudflare 即時記錄確認正式 NAS 對 `/erp/orders/push` 與內部 Durable Object `/erp-orders/sync` 的 POST 均為 HTTP 200，承接版本即 `cabced97-b532-412b-be31-ce2f5451bdb4`，請求長度 6,792,641 Bytes。
- 最新正式快照含 2,595 筆交易、5,061 張完整出貨單。核對：`10747956` 唯一命中 `0354000-10747956`；`10745966` 有 16 張，依序為 `0350000-10745966` 至 `0350015-10745966`；其中 `0350000-10745966` 本張 1 件／NT$25，整筆交易總計 NT$400；`全部 10745966` 彙總為 16 件／NT$400。
- 待新版 LINE 畫面驗收：請依序私訊 `10747956`、`10745966`、`0350000-10745966`、`全部 10745966`。本節的新精準分流尚未以真實 LINE 畫面驗收；下方 02:08 驗收紀錄只代表前一版子貨號／儲位格式。

- 目標帳號仍是 `@059hdfyo`。一對一私訊可直接輸入出貨單右上角列印號碼（例如 `0350000-10747554`），也支援 `訂單 {編號}`、ERP 交易序號與平台訂單編號；群組及聊天室不回傳訂單資料。
- NAS 以 ERP「訂單管理／匯出訂單」內既有的 `codex抓資料` 設定，唯讀抓最近 7 個台北日。每次先把 Big5/CP950 原始 CSV 與 SHA-256 manifest 保存到 NAS 私有設定區，再解析；去識別化訂單索引累積保留 90 天，原始匯出保留 30 天。
- 傳到 Worker 的欄位只含交易／平台單號、狀態、出貨資訊、品項、樣式、數量、單價、總計與儲位區；收件人姓名、買家姓名、電話及地址不會進入 payload。Worker 會再次白名單化欄位，陌生欄位即使被送入也不會保存。
- 訂單查詢由 `LINE_ORDER_ALLOWED_USER_IDS` Cloudflare Secret 控制，只允許指定 LINE user ID 的私訊。使用者已明確允許設定，Secret 已上傳正式 Worker 且值未寫入 Git 或交接文件。資料更新超過 30 分鐘時停止回覆明細，避免回傳舊訂單。
- NAS 新增 `/erp/orders/push` 推送，沿用既有 `ERP_SYNC_TOKEN`；Worker Durable Object 以版本化 chunk 與 128 個 alias bucket 原子發布，空資料可代表查詢期間沒有訂單，但失敗同步不覆蓋前一版。
- 驗證：Worker `node --check` 與 67/67 項測試通過；NAS `py_compile` 與 61/61 項測試通過。測試包含列印號碼正規化、平台單號別名、PII 丟棄、30 分鐘失效保護、Big5 CSV、原始雜湊 manifest、90 天索引及 ERP 官方匯出參數。
- Worker 來源 commit `abf0936cd322e1e260be35fdbb76c6dc2f6b89dd` 已推送 `agent/line-schedule-handoff`；Cloudflare Worker version `488a766f-3e1d-456f-8ac0-e1676433abe5` 已承接 100% 流量。正式根網址與 `/erp/orders/push` 的 GET 均為預期 HTTP 405，未授權 POST 為 HTTP 401。
- NAS 來源已推送 `profit-analysis-cloud/main`，最新程式 commit `c7f4515`。正式 `/volume1/docker/erp-sync/erp_sync.py` 為 93,819 Bytes，DSM MD5 `17763FE78A471994AE90AFEDCEADCEC8` 與交付檔相同；更新前備份為 `/volume1/docker/erp-sync/backups/erp_sync.py.before-line-order-20260828-225432`，容器未停止或重建。
- 第一次隔離正式同步於 23:15:55（Asia/Taipei）完成，ERP 原始匯出先進暫存封存、隱私清洗後推送 Worker，共建立 2,511 筆訂單索引。另已把訂單同步移到每輪最前面，舊庫存／相簿報表逾時不再阻擋訂單更新。
- 23:20 自動排程也已自然通過：23:20:18 在 NAS 產生 15.9 MB 原始 CSV 與 SHA-256 manifest，23:20:25 寫入 10 MB 去識別化索引；23:22:19 完整日誌為 `success`，正式 Worker 收到 2,513 筆 LINE 訂單。
- 23:26、23:37 兩次真實 LINE 測試均成功辨識訂單指令但回覆未授權。複核後發現 Chrome LINE Chat 當時實際停在另一個官方帳號 `@037vajci`，前兩次候選 ID 都不屬於目標帳號。已切換到正確的 `@059hdfyo`，選取含上述兩次測試訊息的同一位私訊者對話，再把該對話的私訊者 ID 覆寫到 Cloudflare Secret；值仍未進 Git。Secret Change version `f277ec13-1521-4565-9d4f-e778dd3e1228` 於 23:40:18（Asia/Taipei）承接 100% 流量。
- 23:40 修正後真實測試仍未授權，確認 LINE Official Account Manager 的聊天網址 ID 不能可靠取代 Messaging API webhook 實際送入的 user ID。已改為私訊一次性 `綁定訂單 {授權碼}`：只有正確 Cloudflare Secret 授權碼可把該次 webhook 的真實 user ID 綁定，授權碼只能使用一次；Durable Object 僅保存 user ID 與授權碼的 SHA-256 雜湊，不保存原值。語法與 70/70 項測試通過，程式 commit `85b3adb`；Worker upload version `87416285-2f61-4536-bd0e-a31b9c4405bb`、Secret Change version `70f6bf79-fcd6-4774-b227-c9d085ae6504` 於 23:57:43（Asia/Taipei）承接 100% 流量。一次性授權碼只存在 Cloudflare Secret 與本次使用者指示，不進 Git 或交接文件。
- 2026-08-29 使用者針對真實訂單回覆中的「糖果化妝包」顏色明細提出版面改善，確認一次性綁定後已能取得實際訂單資料。依使用者要求，同品名改為只顯示一次，再把 `顏色 × 數量` 合併在同一行；只有單價與儲位一致時才共用資料，不一致時仍逐規格保留。摘要改為「款／規格／件」。語法與 71/71 項測試通過，程式 commit `98ff8aa`；Worker version `0f625584-5a32-4976-8557-82b31fc19f75` 於 00:03:58（Asia/Taipei）承接 100% 流量。
- 使用者進一步指定顏色數量採最精簡格式 `粉x100 玫瑰紅x80`，已統一改用半形 `x`、不留前後空格，規格之間只留一個空格。71/71 項測試通過，程式 commit `5e33f36`；Worker version `36b7167f-e198-43d0-bce3-30d8dbb07069` 於 00:08:35（Asia/Taipei）承接 100% 流量。
- 2026-08-29 以使用者重新授權並重登的 ERP `codex` 帳號唯讀驗證 `codex抓資料`：最近 7 日正式匯出 47,753 列，必要欄位齊全；`0350000-10747554` 為 `A032-03／粉-1／100 件` 與 `A032-09／玫瑰紅-1／80 件`，商品單價均為 NT$7。訂單匯出的 `倉庫儲位區` 仍為空白，不能宣稱儲位直接來自訂單匯出。
- 正式版本已在 NAS 依子貨號、品名、款式、單價及儲位合併逐件列，再由 Worker 白名單化；Worker 也改成先合併再套 100 規格上限，避免 180 列先被截斷成 100 列。舊 90 天索引會安全壓縮，陌生欄位與 PII 不保留。
- 儲位只允許從 30 分鐘內、`warehouseId=1` 且名稱為「主倉」的快照補值；有訂單子貨號時必須與主倉 variant barcode 完全一致，永遠保留訂單匯出的子貨號及既有儲位。同名但條碼不同、主倉過期或不唯一時不補，避免誤揀貨。
- 預期 LINE 版面為品名一行、每個子貨號一行：`A032-03 粉x100`、`A032-09 玫瑰紅x80`，共用 `儲位 02-L09-03/T2｜單價 NT$7` 只顯示一次；有意義的尺寸不會被刪除，只有 ERP generic size `1` 會折疊成顏色。
- 驗證：Worker `node --check` 與 72/72 項測試通過，包含 180 個逐件 rows 走正式 sync、同名錯誤條碼不可補值、既有訂單儲位不得覆蓋、主倉快照新鮮度及 PII 白名單；NAS `py_compile` 與 63/63 項測試通過。
- Worker 來源 commit `49cda26a2e647bdfff51abdd0d4cee27ff499509` 已推送 `agent/line-schedule-handoff`，Cloudflare Worker version `6be578f0-6639-4da4-8e74-8fccbbc508a0` 已正式部署。NAS 來源 commit `3d4b468a215205c84833ab687afbb066917912f0` 已推送 `profit-analysis-cloud/main`。
- NAS 正式 `/volume1/docker/erp-sync/erp_sync.py` 為 97,627 Bytes，DSM MD5 `51047B36FC139883BCE7B3D39DBC8AF2` 與本機相同；本機 SHA-256 為 `F87A4A2C825DEF77EA28CAB651815FD91D88570A2BEB3A870C382E3CC243DE0A`。上傳前備份為 `/volume1/docker/erp-sync/backups/erp_sync.py.before-line-order-sku-location-20260829-012834`；容器未停止或重建。
- 02:00 自然排程已由新版接手：02:00:25 去識別化訂單索引由約 10 MB 壓縮為約 3.5 MB；目標單 `0350000-10747554` 已成為 2 筆規格、共 180 件，內容為 `A032-09／玫瑰紅-1／80／NT$7` 與 `A032-03／粉-1／100／NT$7`。此輪沒有 `LINE order sync failed/skipped`，且流程已進入後續相簿步驟，證明前段訂單索引與 Worker 推送已完成。
- 同一輪後段於 02:04:49 記錄 `failed: The read operation timed out`；這是訂單推送完成後的既有後段讀取逾時，未回滾訂單索引。下一輪 02:10 排程已於 02:12:15 完整 `success`，同步 3,708 個 LINE 主倉儲位及 2,538 筆 LINE 訂單，確認一般完整同步已恢復。
- 02:08 使用者以真實 LINE 私訊訂單 `0354000-10747956` 完成畫面驗收：回覆正確顯示每個規格的子貨號、`款式x數量`、共用儲位與單價；同品名多子貨號正確合併。畫面摘要為 4 款／5 規格／9 件，逐項數量加總也是 9 件。配合 `0350000-10747554` 新版索引已確認為 2 筆規格／180 件，本功能驗收完成。

## LINE 私訊查貨號顯示 ERP 售價（2026-08-27，已正式部署，待 LINE 私訊驗收）

- NAS ERP 主倉快照現在會為每個貨號帶入所有正數 `售價` 的最低值與最高值；同貨號各款式價格相同時顯示單一價格，不同時顯示區間，未設定或 0 顯示「未設定」，不修改 ERP 資料。
- `@059hdfyo` 一對一私訊查貨號、品名關鍵字卡片與 `完整儲位 {貨號}` 會顯示「ERP 售價：NT$…／個」。群組／聊天室回覆、依實體儲位反查的品項清單仍不顯示售價或成本。
- 原 G／K 私訊存貨成本顯示與其他查詢規則均保留；沒有 D1／KV schema、環境變數或密鑰變更，也沒有修改 `@037vajci`。
- 驗證：Worker `node --check` 通過且 `63/63` 項測試通過；NAS ERP 同步端 `57/57` 項測試通過。回歸測試涵蓋單一價格、價格區間、未設定價格、所有貨號系列、群組隱藏與舊快照相容。
- GitHub 正式來源已推送：本儲存庫 `agent/line-schedule-handoff` commit `b8efc5b4b330c61b1040660c01d63ee959592dd1`；NAS 同步來源已快轉至 `profit-analysis-cloud/main` commit `cac70041a60ac8f2cec2ebecec9e7108ccbe7291`。
- Cloudflare Worker version `b2c7cf17-3c48-4027-8e25-c669237da3e8` 已於 2026-08-27 21:59:36 +08:00 部署並確認承接 100% 流量；公開根端點回讀為預期 HTTP 405。
- NAS 正式檔已先備份為 `/volume1/docker/erp-sync/backups/erp_sync.py.before-line-sale-price-20260827-221057`，再更新 `/volume1/docker/erp-sync/erp_sync.py`。正式檔為 79,324 Bytes，DSM MD5 `B080AE1CD2AD1F17375D90A5F525683D` 與本機交付檔完全一致；容器維持運作、未停止或重建。
- NAS 更新後的新一輪主倉快照已於 2026-08-27 22:32:07 +08:00 由 `Synology-ERP-Sync/1.0` 推送；正式 `/erp/locations/push` 與 Durable Object `/warehouse-locations/sync` 均回 HTTP 200，承接版本為 `b2c7cf17-3c48-4027-8e25-c669237da3e8`，請求內容長度為 1,320,854 Bytes。
- 待完成：請使用者於 `@059hdfyo` 一對一私訊實查貨號及 `完整儲位 {貨號}`；真實 LINE 畫面完成前不標為最終驗收完成。

## 儲位反查「先詢問／明確指令直查」（2026-08-27，已正式部署，待 LINE 私訊驗收）

- `@059hdfyo` 私訊只輸入 ERP 已知儲位（例如 `AR03-03` 或 `儲位 AR03-03`）時，現在先詢問「是否顯示無庫存品項？」並提供 `只看有庫存`／`顯示無庫存` 兩個 LINE 快速按鈕。
- 明確指令不再詢問，直接回覆：支援 `AR03-03 顯示無庫存`、`AR03-03 只看有庫存`、`儲位 AR03-03 不顯示無庫存`，並保留全形字元與大小寫正規化。
- `只看有庫存` 排除可用量 `0` 與負數；回覆的貨號數、品項數及總頁數均依篩選後資料重新計算。上一頁／下一頁 postback 會攜帶同一篩選條件，不會翻頁後恢復顯示無庫存。
- 詢問按鈕直接攜帶正規化儲位與篩選選項，不保存待處理使用者狀態。實體儲位清單仍只限一對一私訊、仍不顯示成本或售價、仍只讀 Cloudflare 的 ERP 主倉快照，沒有寫入 ERP、沒有 D1／KV schema 或密鑰變更，也沒有修改 `@037vajci`。
- 驗證：`node --check ai-worker/src/index.js` 通過；Worker `63/63` 項測試通過，涵蓋明確指令、先詢問按鈕、正／零／負庫存篩選、正確總數與分頁、舊快照相容及群組不回傳實體儲位清單。
- 功能與交接文件已提交並推送到正式 `agent/line-schedule-handoff` 分支，來源 commit 為 `279cc5724de8f10d2c533fc2d28c5ddfacf79cb0`。
- Cloudflare Worker version `5a68527f-e6e0-4ded-8ee7-3502e2f4b324` 已於 2026-08-27 21:45:38 +08:00 部署並確認承接 100% 流量；21:46 正式公開端點回讀為預期的 HTTP 405 JSON `Method not allowed`，證明新 Worker 可連線且路由正常。
- 尚待使用者在 `@059hdfyo` 一對一私訊分別測試 `AR03-03`、`AR03-03 只看有庫存`、`AR03-03 顯示無庫存`，確認實際 LINE 問句、兩個快速按鈕與結果內容；完成這項使用者端驗收前，不把 LINE 畫面流程標成最終驗收完成。

## Location-to-items lookup deployed (2026-08-26)

- Source commit `2643a9f1cd2d5597d118fde7a9390defb9b4cd35` adds a read-only private-chat lookup from an exact main-warehouse location to every item stored there. The user approved production release on 2026-08-26, and the commit was fast-forwarded to the formal `agent/line-schedule-handoff` branch before deployment.
- Accepted forms include `04-R05-02/T5`, `05-R04-03`, and `儲位 04-R05-02/T5`. Parsing happens before SKU parsing so a no-tray location is not mistaken for a SKU.
- The NAS snapshot sync now builds a chunked 64-bucket reverse index before switching the active version; row chunks are capped at 50 records to stay below either Durable Object storage backend's per-value limit. Each LINE reply shows 10 rows per page, preserves zero/negative availability with a warning, omits cost and price, and warns after 30 minutes. Group and room messages are ignored for this reverse inventory list.
- The Worker remains compatible with the currently active pre-index snapshot by scanning the bounded 64 SKU buckets only until the next normal NAS sync creates the reverse index.
- Validation: all 62 Worker tests pass and `node --check ai-worker/src/index.js` passes. Cloudflare Worker version `e0a87ea9-dcdd-415a-a56b-047ec39cf475` was deployed at 2026-08-26 12:15:54 +08:00 with 100% traffic; the public endpoint returned the expected HTTP 405 JSON response for a root GET after deployment.
- A fresh private-chat LINE query still needs to be sent by the user to confirm the final user-facing reply with live warehouse data. The pre-index compatibility scan means the exact-location query can work immediately; the next normal NAS snapshot sync will replace that fallback with the reverse index.

### ERP-driven location recognition deployed (2026-08-26)

- The user confirmed that any normalized input exactly present in the current ERP main-warehouse `倉庫儲位` values must be treated as a storage location, rather than relying only on the original numeric pattern. This covers `AR01-03`, `A區-01`, and future ERP-defined shapes without adding one regular expression per format.
- The Worker probes the exact reverse index before SKU and keyword routing. A matching ERP location wins; a miss falls back to the existing SKU or keyword behavior, preserving commands such as `儲位 A725` and ordinary product searches. Pagination postbacks now accept the normalized ERP location value instead of reapplying the old numeric-only parser. Physical-location lists remain private-chat only.
- Validation: all 62 Worker tests and `node --check ai-worker/src/index.js` pass. Regression coverage includes bare and prefixed `AR01-03`, two-page results, the AR-format pagination postback, group suppression, and fallback of an unknown location-like value to the SKU flow.
- Source commit `02aacf28d9cab2b9b2914e909d7dd61b31130714` was fast-forwarded to the formal `agent/line-schedule-handoff` branch and deployed as Cloudflare Worker version `5db64fd9-51fa-4a07-b21b-f6372c62fbac` at 2026-08-26 12:39:06 +08:00 with 100% traffic. The public endpoint returned the expected HTTP 405 JSON response for a root GET after deployment.
- The last confirmed NAS cycle before deployment completed at 12:34:44 with 3,694 LINE main-warehouse locations. This routing-only release reuses that existing reverse index and does not require a new schema or index rebuild. The NAS share became unavailable during the 12:40 post-deployment readback, so a later successful cycle has not yet been confirmed. A fresh private-chat `AR01-03` query is still required for final user-facing verification.

### Complete-location blank-row fix deployed (2026-08-26)

- A live read-only ERP main-warehouse export confirmed that A856 has four variants totaling 3,870 available units. The 55*80 / F variant has 990 units but a blank `倉庫儲位`; the other three variants have W2-1 and total 2,880 units. No ERP data was changed.
- `formatWarehouseLocation` previously removed every blank-location variant whenever at least one located variant existed. `完整儲位 A856` therefore showed only three rows even though its product total included all four.
- Source commit `fb049627d3d04f40d16874be36d7f96fa010ecab` now lists every ERP variant and renders a blank location as `未設定儲位` with the original available quantity. The 40-row safety cap now counts all variants consistently.
- Validation: all 62 Worker tests and `node --check ai-worker/src/index.js` pass. Regression coverage reproduces A856 with all four variants and verifies `55*80／F：未設定儲位（可用 990）` while preserving the 3,870 product total.
- Cloudflare Worker version `e371c6ea-cfd6-448d-a63c-9c261a1033e5` was deployed at 2026-08-26 13:03:46 +08:00 with 100% traffic. The public endpoint returned the expected HTTP 405 JSON response for a root GET after deployment. A fresh private-chat `完整儲位 A856` query is still required for final user-facing verification.

## Current production state

- Frontend: <https://jachou123-afk.github.io/shopee-video-script-tool/>
- Cloudflare Worker: <https://shopee-video-script-ai.jachou123-afk.workers.dev>
- Latest feature source: `6d4d8b2170ec5ede4643a580e388a04c02155769` (`fix(line): extend SKU order selection to ten seconds`).
- Latest production deployment: `2e63d014-e275-4b48-8ead-7c264d89a82b` on 2026-09-01, containing the ten-second SKU order-number shortcut plus all earlier formal-branch changes.
- LINE bot commands and schedules are implemented in `ai-worker/src/index.js`.
- The authenticated Shopee reader source is in `nas-shopee-reader/` and runs separately on the NAS. Its `.env`, browser profile, login session, and token are intentionally not committed.
- Validation status: `node --check ai-worker/src/index.js`, all 84 Worker tests, and all 12 NAS reader tests pass on the integrated formal source.

## Shopee reader restart repair deployed (2026-08-28)

- The user-visible LINE failure said the NAS read service might be offline or the Shopee account might no longer be signed in. Production diagnosis found two restart defects rather than a newly configured password problem.
- In the Worker Durable Object, replacing a reader WebSocket left the old socket's delayed `close` or `error` listener active. That stale event could clear the new live reader reference, so `/reader/status` incorrectly returned `connected: false` even though the NAS log showed a successful new connection. `clearReaderIfCurrent` now clears state only when the event belongs to the current socket. A regression test reproduces replacement followed by the stale close.
- On the NAS, an unclean container restart could leave `/tmp/.X99-lock` or `/tmp/.X11-unix/X99`. Xvfb then exited with `Server is already active for display 99`, causing the container restart loop. `docker-entrypoint.sh` removes only those display-99 stale runtime files before starting Xvfb. `.gitattributes` forces LF for shell scripts because an intermediate CRLF copy was rejected by Linux as `bash\r`.
- Cloudflare Worker version `79388504-63eb-4c2d-a1b8-2f2339c8be31` first restored reader connectivity, but it was built from a branch four commits behind the formal source. It was superseded by integrated production version `3ace1805-96de-4027-97dd-42cc1429b72e` at 2026-08-28 16:17 +08:00 after the combined source passed 64/64 Worker tests. The later version preserves the ERP price and storage-location filter features. The NAS source and deployed entrypoint were verified with matching SHA-256 `63758AAF0987107BFD28334E050260E78FCA2EE16DE69CE0515FF5BD9E1AF7F2`.
- The successful NAS rebuild ran from 2026-08-28 16:08:50 to 16:09:38 +08:00 and produced image `sha256:c04db3f3eb48eef474d2de3efbeb97a62f0a6c21a29b5a93e89c7725a9f9cd34`. Existing `.env`, browser profile, and Shopee session data were preserved.
- Post-deployment production verification returned public root HTTP 405 as expected, `connected: true`, and `browser.started: true`. The new reader hello captured a Shopee CAPTCHA URL, so reader transport is healthy but a fresh schedule-number reply from the user's personal LINE account remains the final content-read acceptance check. If that reply still fails, the user must complete Shopee's CAPTCHA in the NAS noVNC session; automation must not solve or bypass it.
- The one-off DSM task `codex-shopee-reader-rebuild-20260828` was disabled after the successful repair and DSM readback confirmed its checkbox state as false, so it will not rebuild again at the next scheduled time. It remains as a recoverable audit artifact; delete it only after receiving separate action-time confirmation. Do not delete either NAS source backup.

## Persistent product-image cache (2026-08-13)

- Shopee first images are now copied into a dedicated Cloudflare Workers KV namespace (`PRODUCT_IMAGES`, namespace ID `a3dd5675565242ab939fc138030dba5f`) and served by the Worker at `/product-images/{sku}`. LINE cards use this stored copy, so an already-cached image does not depend on the NAS browser, Shopee login state, or the Shopee image URL remaining available at query time.
- A successful ERP main-warehouse sync reconciles all SKUs that have a Shopee product mapping in the pure-profit dashboard. A LINE keyword search can also add the displayed uncached SKUs to the priority queue, but never waits for a live image fetch.
- The image worker is a Durable Object alarm queue: exactly one product is processed per alarm, the randomized interval is 45-75 seconds, every 20 attempts is followed by a 15-minute pause, and the Taipei-day cap is 100 attempts. Errors use exponential backoff up to six hours; a single product is skipped after three failures so it cannot block the entire queue forever. A later ERP sync queues failed products again.
- When the dashboard already exposes a Shopee image ID/URL, the Worker downloads that image without using the NAS. When it does not (for example A235 at diagnosis time), the alarm asks the authenticated NAS reader for the first image and then copies the resulting bytes into Cloudflare KV.
- While a dashboard image is waiting for its persistent Cloudflare copy, LINE cards continue showing the dashboard-provided Shopee image immediately. The background queue still caches it, and subsequent cards prefer the Cloudflare copy. This prevents existing image cards (for example a `洗衣袋` search) from temporarily losing their image during cache warm-up.
- The protected queue status endpoint is `GET /erp/images/status` and uses the existing `X-Erp-Sync-Token` header. It reports queue progress, priority count, daily attempt count, and the last cache error/success.
- R2 was intentionally not used because the Cloudflare account returned API code `10042` (R2 not enabled). Workers KV was already available, supports binary values, and avoids requiring a new Cloudflare billing/storage activation for this feature.

### NAS-local G/K images deployed (2026-08-13)

- The NAS `shopee-reader` container was rebuilt from the checked-in G/K image source and is healthy with `workerConnected: true`. Its read-only mounts are `/volume1/圖片區/G類-娃娃機吊飾` and `/volume1/圖片區/K類-娃娃機吊飾2`.
- Production selection chose `G041爆米花吊飾/圖片_20230306172853.jpg` from 3 candidates (source 3000×3000) and `K017鴻圖大展吊飾/01.jpg` from 8 candidates (source 1200×1680).
- Both selected files were converted in memory to 1200×1200 JPEG derivatives and uploaded successfully to `PRODUCT_IMAGES`. The public endpoints `/product-images/G041` and `/product-images/K017` both returned HTTP 200 and were independently decoded as 1200×1200 JPEG files. The original NAS materials were not modified or exposed.
- The temporary root SSH public key was removed from `/root/.ssh/authorized_keys` after verification, and the recovered local private-key file was deleted.
- A final visual check still requires sending `G041` and `K017` from a personal LINE account; LINE Official Account Manager can only send outbound operator messages and does not invoke the webhook.

### G/K LINE image-index repair deployed (2026-08-13)

- Worker version `2a251c55-84dd-4c0b-a29f-0e46c9d5736e` fixes the case where a NAS image existed in `PRODUCT_IMAGES` but LINE exact-SKU and keyword cards still had no image because the Durable Object image index was missing.
- A new NAS upload now stores the binary in KV and immediately records its public URL in the global Durable Object index. If an older G/K image is already in KV, an exact SKU query or image-cache request repairs the missing index automatically without asking the NAS to upload again.
- The regression test covers immediate indexing and recovery from a deliberately cleared Durable Object cache. Production checks after deployment returned HTTP 200 `image/jpeg` for both `/product-images/G041` (115068 bytes) and `/product-images/K017` (238557 bytes).
- Final LINE rendering must still be confirmed from a personal LINE account by sending `G041` and `K017`; that inbound message is what invokes the production webhook and also backfills any older missing index record.
- Worker version `ccea41a2-2ba1-4529-9b88-522721017da8` fixes a second G/K on-demand bug: uncached local-image jobs were previously sent to the global schedule Durable Object, while the NAS WebSocket belongs to `shopee-reader-broker-v1`. This made every uncached SKU (for example `G045`) fail with `SHOPEE_READER_OFFLINE` even when `/reader/status` reported connected. On-demand work is now dispatched through the reader broker and the resulting image record is copied into the global schedule index.
- Production evidence before the fix: `G045` at 16:52:49 and `G101` at 16:53:06 both logged `WAREHOUSE_NAS_IMAGE ... SHOPEE_READER_OFFLINE`. NAS File Station confirmed `G045重機吊飾+掛繩` exists with five JPG candidates. The new cross-Durable-Object regression test verifies a `G045` LINE query reaches the broker, returns the image card, and persists the global index.

### G/K full precache queue started (2026-08-13)

- Worker version `4b261311-1537-4ceb-8c9f-647c0a93a68a` adds a dedicated NAS-local image precache queue inside `shopee-reader-broker-v1`, the same Durable Object that owns the live NAS WebSocket. It reads the active ERP main-warehouse snapshot, filters only G/K SKUs, processes one SKU per alarm, and waits a randomized 45-75 seconds between every success or non-connectivity failure. Reader-offline failures wait five minutes without advancing the item.
- Existing `PRODUCT_IMAGES` objects are skipped in small groups of at most 20 KV reads per alarm. A missing NAS folder or unusable material is counted as failed and the queue proceeds, so one SKU cannot stop the whole run. Re-running the protected start endpoint retries failures while immediately skipping images already cached.
- The protected control endpoint is `POST /reader/precache`; `GET /reader/precache` reports progress. Both use the existing NAS reader bearer token and do not expose it. The production queue was started from the current ERP snapshot with 1,488 G/K SKUs. Initial verification advanced from `G001` to `G002`; both were correctly recorded as `NAS_IMAGE_SKU_FOLDER_NOT_FOUND`, proving missing folders do not block progress.

## LINE rich menu (updated 2026-08-14)

- A 2500 x 1686 six-button rich menu is active as the Messaging API default for `@059hdfyo` (`廣告文案小幫手`). Its LINE ID is `richmenu-26f08e00e3f4df577a775f9b7622bee6`.
- The six message actions are `查`, `要拍什麼`, `改儲位`, `已拍完`, `產生文案`, and `使用方法`. The top-right action displays `改儲位` and sends exactly `改儲位`, which opens the eight-second SKU reply window.
- The deployed image source is `line-assets/rich-menu-059.png`. Regenerate it deterministically with `line-assets/build-rich-menu.ps1` after setting `RICH_MENU_OUTPUT_FILE=rich-menu-059.png`, `RICH_MENU_THIRD_LABEL=改儲位`, and `RICH_MENU_THIRD_SUBTITLE=問答選擇新儲位` in the PowerShell process environment. With no overrides, the script still regenerates the previous `rich-menu-v2.png` asset.
- The previous menu `richmenu-4e7e2a8351c483b285c2d8b0a1038473` remains in the `@059hdfyo` Messaging API account as a non-default rollback copy. The excluded account `@037vajci` was not changed.
- `使用方法` and a mention-only message return six quick-reply shortcuts. `產生文案` asks for a Shopee product URL instead of falling through to ERP keyword search.
- Rich menus appear in the LINE mobile app, not LINE for PC. After a change, reopen the chat; LINE may take up to one minute to refresh the default menu.
- The menu was created through the official Messaging API, so LINE Official Account Manager does not list it under its native rich-menu editor. The temporary Cloudflare setup route and `RICH_MENU_SETUP_TOKEN` secret were removed immediately after activation.

## LINE workflow

- `@文案小幫手`: show all commands and open the 10-second single-link window.
- `廣告影片排程` plus one or more Shopee URLs: add items to the global queue.
- `要拍什麼`: list the global pending queue.
- A number such as `2`: generate the stored item's default 40-second script without asking for the URL again.
- `完成2`: move pending item 2 to completed.
- `已拍完`: list completed details, employee, and completion time.
- `取消完成1`: move completed item 1 back to pending.
- `A12345`: in a private chat, ask `查儲位` or `查訂單`; order lookup then asks for `新訂單`, `可出貨`, or `出貨中`. In groups, a bare SKU keeps the original direct warehouse-card behavior. Lowercase input is normalized to uppercase.
- `儲位 A12345`: remains supported for backward compatibility.
- `完整儲位 A12345`: return the full text location details for every variant. Product-card buttons emit this command so exact-SKU cards do not loop back into themselves.
- A bare product keyword such as `洗衣袋`: search the ERP catalog without mentioning the bot and return up to ten Flex cards with product image (when available), SKU, name, stock, primary locations, a full-location button, and a Shopee product button.
- Single-character keywords are supported, so `襪`, `搜 襪`, and `查 襪` all search the existing ERP catalog index.
- `查 洗衣袋` and `儲位 洗衣袋`: explicit keyword-search forms with the same result. These forms work in private chats and groups.

All groups and private chats share one global schedule. When an older chat first uses a schedule command, its previous per-chat records are merged into the global queue.

Pending and completed schedule lists extract the Shopee product ID from `/product/{shopId}/{productId}` and query the current pure-profit dashboard data. When a match is available, the item is displayed as `【貨號】商品名稱`, for example `【A725】水垢魔力擦`. Existing schedule records do not need to be re-added.

The pure-profit lookup uses the `PROFIT_DASHBOARD_BYPASS_TOKEN` Cloudflare Worker secret. The value is intentionally not committed. Lookup failures fall back to the original product name so schedule listing remains available.

ERP keyword search is backed by the same atomic Durable Object snapshot as direct SKU lookup. New location syncs publish compact search chunks; the deployed Worker can also search the existing 64 legacy location buckets immediately, so no forced ERP re-sync is required for this release. Product IDs, Shopee URLs, and available image fields are enriched from the private pure-profit dashboard. Missing images use the authenticated NAS reader as a best-effort fallback, and cards still render without an image when Shopee blocks the fallback.

## LINE schedule generation concurrency

Sending two schedule numbers almost simultaneously previously overloaded the single authenticated NAS browser. Reproduction showed one request taking 36.8 seconds and returning 503 while another took 28.3 seconds, exceeding or approaching Cloudflare's 30-second `waitUntil()` window. Production now uses a Durable Object generation lock: one schedule script runs at a time, a concurrent number receives an immediate busy reply, and a 24-second abort deadline returns a retry message instead of silently losing the LINE reply.

## Script-generation latency

- Worker version `9f027c84-c0a8-41d3-ad4a-8344c661bdf5` sends `reasoning: { effort: "none" }` to `gpt-5.6-luna`, while retaining the same structured 40-second script schema and full-product-content requirement.
- A production request after the Worker change completed successfully with `pageContentRead: true` in 27.76 seconds. This showed that the remaining bottleneck was primarily the NAS browser path.
- `nas-shopee-reader/src/browser.mjs` now checks a six-hour in-memory product cache, then calls Shopee's authenticated product API through the already-open control page, and opens a full product page only as a fallback.
- The NAS fast path was deployed on 2026-08-12. The host source and running container both had SHA-256 `aa7e0733d92545546a4cb47033690d077dcf029d2bae5945aaad4b7204939ad8`; `.env` and `data/profile` were preserved. Because rebuilding the full Playwright base image exceeded ten minutes on the NAS, production uses a safe incremental image layer based on the existing image. A future normal full build from the committed source will contain the same code.
- Production benchmarks after deployment all returned HTTP 200 with `pageContentRead: true`: 7.17 seconds for the first request, 5.43 seconds for the repeated cached request, and 5.50 seconds for a different uncached product. Before the NAS fast path, the same workflow took 27.76 seconds.
- The pre-deployment reader source is retained on the NAS as `src/browser.mjs.bak-20260812-173917`. The temporary root SSH key and temporary build context were removed after verification.
- The keyword-card image update was deployed to the NAS on 2026-08-13. The host source and running container both match SHA-256 `f5de4f3527471bb66909446371701e92208efbe0d5d230eb5b120c1ad9b9b138` for `browser.mjs` and `b3df5e3ff9625daa04bb32aa61de3e4d47a212cc0a0c71db7bf4125d75a20544` for `shopee.mjs`. Backups are `src/browser.mjs.bak-20260813-130701` and `src/shopee.mjs.bak-20260813-130701`; `.env` and `data/profile` were preserved. The temporary root SSH key and incremental build context were removed after verification.
- The 2026-08-28 repair restored the NAS transport and the Worker now reports an active connection and started browser. The latest reconnect hello captured a Shopee CAPTCHA URL, so current authenticated content access still needs one fresh user-driven LINE request and, if necessary, manual CAPTCHA completion through the NAS noVNC page.

## Continue from another computer

1. Clone this repository.
2. Install Node.js 22 or newer and Wrangler.
3. Run `node --test ai-worker/test/index.test.mjs`.
4. Run `node --test nas-shopee-reader/test/*.test.mjs`.
5. Authenticate with `wrangler login`.
6. Deploy from `ai-worker` with `wrangler deploy`.

Required Worker secrets are listed in `ai-worker/wrangler.jsonc`. Secret values, NAS browser state, logs, and local Wrangler caches are not stored in GitHub.

Recent handoff changes on `agent/line-schedule-handoff` include LINE generation concurrency protection, direct SKU warehouse lookup, pure-profit SKU labels, and ERP main-warehouse location sync.

The separate NAS ERP project downloads both `InventoryId=-1` (不分倉, used by the existing calculations) and `InventoryId=1` (主倉, used for `倉庫儲位`) during one authenticated run. It retains the previous Worker snapshot whenever the main-warehouse export or location push fails.

## `@059hdfyo` warehouse-position dry run (button workflow, 2026-08-13)

- Warehouse-position work is scoped only to `@059hdfyo` (`廣告文案小幫手`). `@037vajci` is a separate official account and must not receive this workflow.
- Private-chat command: `改儲位 A861`. It opens LINE quick-reply buttons; the older full command `改儲位 A861 02-R04-01/T3` remains a read-only shortcut.
- The `@059hdfyo` help/function quick reply previously labeled `➕ 新增排程` is now `📦 改儲位` and sends the bare command `改儲位`. The bot then accepts one bare SKU reply for exactly eight seconds. The one-time per-user activation timestamp is kept in a separate Durable Object and consumed on reply; expiry produces a safe timeout message. This does not change the independent `@037vajci` rich menu.
- A multi-variant product such as `A823` first reads the current ERP snapshot and shows its real child SKUs (for example `-01` through `-06`) plus `全部`. A single child preview selects exactly one matching barcode. `全部` is offered only when there are at most 10 children and lists every old-to-new location line in the final preview. Missing or duplicate child IDs stop the entire flow.
- A倉 remains visible but returns an unavailable notice. B倉 supports zone `01`-`06`, direction `L`/`R`, shelf `01`-`05`, level `01`-`04`, and tray `T1`-`T4` or `無 T`. For example, B倉 → `02` → `R` → `R04` → `01` → `T1` builds `02-R04-01/T1`; choosing `無 T` builds `02-R04-01` without a tray suffix.
- The wizard is stateless: each LINE postback carries the already-selected values, every value is checked against an allowlist, and no selection is written to KV, Durable Object storage, or ERP.
- The Worker calls LINE `GET /v2/bot/info` and refuses the command unless the active channel token reports Basic ID `@059hdfyo`. Group and room commands are refused.
- This phase reads only the existing ERP main-warehouse cloud snapshot with image lookup disabled. It does not create a confirmation transaction, call an ERP write endpoint, or change Durable Object storage.
- The preview fails closed unless the snapshot is `InventoryId=1`, is no more than 30 minutes old, and every requested child SKU still resolves uniquely when the final button is pressed. Missing, duplicate, or changed variants are never guessed.
- The reply shows product, variant, stock, old location, proposed location, snapshot time, and states that only `DepotPosition` would be allowed to change in a later write phase.
- Worker validation is 57/57 tests passing after this change, including the exact eight-second one-time window, timeout handling, single-child, `全部`, complete button paths, and assertions that warehouse data remains unchanged.

### Current ERP snapshot blocker (checked 2026-08-14)

- LINE accepted the eight-second SKU reply correctly, but the dry run stopped because the latest main-warehouse snapshot was `2026-08-14T00:01:43+08:00`, older than the 30-minute safety limit.
- The snapshot comes from the separate NAS `nas-erp-sync` project, which directly signs in to uSale and exports `商品管理／商品資料` for `InventoryId=1`; no browser workbench needs to remain open.
- The most likely fault is that the NAS container/scheduler stopped after midnight or later ERP login, main-warehouse export, or location push attempts failed. The NAS DSM/QuickConnect session was not available during the external check, so container logs remain unverified.
- Do not weaken or remove the 30-minute fail-closed check to work around this outage. Restore and verify the NAS sync first.

## Planned LINE-to-ERP warehouse-position writeback (investigated 2026-08-13; not implemented)

The requested future workflow is a LINE command such as `改儲位 A861 02-R04-01/T3`. It must update the actual uSale ERP product inventory record, not the exported workbook or the Cloudflare lookup snapshot. The example currently resolves to product `A861`, item UID `A861-01`, main warehouse `InventoryId=1`, and current `DepotPosition=02-R04-01/T4`.

Read-only inspection was performed while the ERP page showed `Hi ! codex`; no form was submitted and no data was modified. The product detail UI exposes `編輯庫存資料`. The published uSale frontend implementation in `Component/GoodDetailDialog/GoodDetailDialog.js` shows that it loads the product with `Mallbic.U.Sale.Ajax.GoodUtil.GetGoodData(aGoodId)` and saves inventory details through `Mallbic.U.Sale.Ajax.GoodUtil.SaveInventoryDetail(aData)`. The AjaxPro proxy is `/ajaxpro/Mallbic.U.Sale.Ajax.GoodUtil,uSale.ashx`.

Important safety finding: `SaveInventoryDetail` is not a narrow `set location` call. The UI packs every product specification and every warehouse into `SubGoodList`; each warehouse entry contains `GKey { ID, StyleIdx, InventoryId }`, `DepotPosition`, `Inventory`, `SafetyStock`, and `OrigInventory`. The same payload also contains item UID, sale mode, price, firm information, costs, dimensions, lead time, expiry, and `BaseMD5=m_current_good_data.GoodMD5`. Therefore an incomplete or stale payload could overwrite unrelated product or inventory fields. uSale uses the MD5/original-inventory values to detect concurrent changes and can return an `InconsistList`; automation must fail closed on any such response.

Do not implement the LINE command by export/edit/import. The ERP batch importer (`Good_BatchImporter.aspx`) requires `overwrite_existed`, optionally `update_inventory`, and `target_warehouse`. It is intended for batch product creation/overwrite and creates an unnecessarily large blast radius for a one-field LINE update: a malformed workbook or wrong option can affect item UIDs, styles, sizes, price, cost, stock, or the wrong warehouse. Mouse-coordinate automation is also not recommended because dialogs, horizontal scrolling, loading delay, and multiple specifications make it fragile.

Recommended implementation for the next session:

1. Accept write commands only from an explicit LINE user-ID allowlist, initially in private chat only.
2. Resolve the exact ERP product, item UID/specification, and `InventoryId=1`. If a product has more than one specification, require the user to select the exact item; never update all variants implicitly.
3. Use the NAS `codex` ERP session to call `GetGoodData` immediately before presenting confirmation. Show product/item, main warehouse, old position, and requested new position.
4. Store a short-lived confirmation transaction. After `確認修改`, call `GetGoodData` again and reject the request if `GoodMD5`, current position, item mapping, or any expected identifier changed.
5. Clone the complete latest ERP payload and change only the matched main-warehouse entry's `DepotPosition`; preserve every other field byte-for-byte/semantically identical. Send `SaveInventoryDetail` with the fresh `BaseMD5` and `OrigInventory` values.
6. Treat any ERP error, inconsistency response, timeout, or ambiguous item match as failure. Never retry a write blindly.
7. Re-read with `GetGoodData` after success. Report success only if the selected `DepotPosition` exactly matches and non-position fields remain unchanged. Then trigger a main-warehouse snapshot refresh so LINE reads the new value immediately instead of waiting for the normal sync.
8. Write an immutable audit record containing LINE user/group, product, item UID, warehouse ID, old/new position, request time, confirmation time, ERP result, and verification result. Provide undo only after re-reading and confirming that the current value still equals the value written by that audit record.

No writeback code or credential changes were made during this investigation.
