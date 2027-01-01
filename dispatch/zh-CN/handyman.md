# 怎么用 handyman（调用方指南）

岗位合同在服务的 `roles/handyman.md`，这里只写派活一方怎么用它。通用规矩见组长手册（`dispatch_guide` 不带 `role`）。

## 什么时候派

- 用排除法：先看专岗。查本地仓库是 explorer，查外网是 web_researcher，从用户视角提验收用例是 product，批准范围内实现是 coder，独立验证是 tester，写 Hwiki 是 librarian。都不是，才派 handyman。
- 按清单归类文件等通用杂活，现场材料足够时用 `fork: "fresh"`。同一 `cwd` 默认会续接 handyman。一次性改代码仍派 `coder`，无需历史时加 `fork: "fresh"`。

## brief 必须带齐（缺一样就别派）

- `cwd`：活所在目录的绝对路径。省略时只在服务临时目录接一单。Fresh Mode 仍使用同一工作目录。
- 要办成什么，什么算办成（一句话）。
- 允许读写的路径、禁止碰的路径。它不删除任何东西：要移走的，写明移到哪个目录。

## 拿到结果之后

- 它交的是做了什么、动过的路径、没办成的部分，不是验收。要紧的结果组长自己看一眼落点，或者另派 tester。
- 要独立验证网站行为，派 `tester` 并给出网址和可观察的通过标准。
