# 素材清单

- `ledger-source.json`：由 `D:/ajly-shared-data/accounts.json`（账号身份/状态/企微 userid）与 `D:/ajly-shared-data/grants.json`（角色/维度/范围/战区）按 account 合并导出，共 58 行。每行字段：id、name、status、active、role、dimension、zone、scope（门店/合同/部门范围，顿号分隔）、wecom_userid、userid_verified、dept、note。用于生成「店长门店台账」主表。无公式、无特殊数字格式；所有值均为文本。
