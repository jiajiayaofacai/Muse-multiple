---
type: bug
context: e16s01 account editing during an in-flight agent probe
bug_id: BUG-2026-12-13T174547
status: fixed-synthetic-verified
severity: medium
scope: account-probe
title: 探测期间保存的手工名称应优先于较早的探测结果
---

# 探测期间的手工改名

## Reproduce

Windows、`70d9b31`，仅使用合成账号和独立临时目录。发起账号探测，保存新的账号标识、名称和备注，随后收到有效的智能体名称、头像。重新读盘时应保留三个手工字段及新头像。

## 根因与验证

旧实现收到回执后才记录用作比较的名称，因而无法区分用户在等待回执期间做的改名。`21e70fa` 在已保存手工编辑后送达归属正确的回执：重新读盘实际得到“探测名称”，而不是“手工名称”。这是本机资料的写入顺序错误，不是登录失效。

`9842af1` 在发起探测时记录原名称；写盘时只在当前名称仍与该值一致时更新名称，头像独立处理。`cargo test --offline --locked --lib manual_rename_during_probe` 从磁盘读回手工名称、账号标识、备注以及新头像；另一账号未改变。完整 Rust 测试 107/107，格式、Clippy 和 Debug 构建通过。
