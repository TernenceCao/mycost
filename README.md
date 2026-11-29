# MyCost · 资产账本

MyCost 是一个可以自己部署的个人财务账本。用它记录日常收支，管理银行账户、信用账户和理财资产，并按日期查看余额和股票持仓。

## 功能

- **多账本**。分别管理各个账本的账户、流水和统计。删除后可从回收站恢复。
- **记账与统计**。记录收入、支出和账户间转账，按周、月、年或自定义范围查看收支、分类和净资产趋势。
- **资产管理**。管理银行卡、现金、信用卡、基金、公积金等账户。支持人民币、港币和美元，按币种分别汇总。
- **股票记录**。登记期初持仓、买入、卖出和现金分红，按交易日期查看持仓。
- **多设备访问**。通过私有连接或独立云端部署，在电脑和手机上使用同一份账本。

## 快速开始

需要 Node.js 22 或更新版本，以及 npm。

从 GitHub 仓库的 **Code** 菜单复制地址并克隆项目，也可以下载并解压 ZIP。在项目目录运行：

```sh
npm ci
npm run dev
```

打开 [http://127.0.0.1:3000](http://127.0.0.1:3000)。首次访问会创建一个空账本。先在「资产」页添加账户，再到「账本」页点「记一笔」。本机模式使用内置数据库，安装好依赖即可使用。

## 本地数据与备份

账本保存在当前系统用户的数据目录。

| 系统 | 默认数据目录 |
| --- | --- |
| macOS | `~/Library/Application Support/MyCost/ledger` |
| Windows | `%LOCALAPPDATA%\MyCost\ledger` |
| Linux | `$XDG_DATA_HOME/MyCost/ledger`，默认 `~/.local/share/MyCost/ledger` |

如需指定目录，按 [.env.example](.env.example) 在 `.env.local` 设置 `LEDGER_DATA_DIR`。备份时先停止服务，再复制整个数据库目录。

## 多设备访问

### 本机托管

通过 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) 可以在同一私有网络里访问本机账本。托管机器需要保持开机并运行服务。

1. 在参与访问的设备安装 Tailscale，并登录同一个账号。
2. 在托管机器上运行 `tailscale serve --bg 3000`，记下命令返回的 HTTPS 地址。
3. 按 [.env.example](.env.example) 在 `.env.local` 填写 `LEDGER_TAILSCALE_ORIGIN` 和 `LEDGER_TAILSCALE_LOGIN`，然后重启 MyCost。
4. 在其他设备打开 HTTPS 地址。iPhone 可在 Safari 中选择「添加到主屏幕」，将账本固定为网页 App。

### 云端部署

云端模式需要一个 Node.js 服务、自己的 Supabase Auth 和 PostgreSQL 实例，以及 HTTPS 访问地址。每个部署实例配置一个账本所有者账号。

1. 在 Supabase Auth 中关闭公开注册，创建并验证账本所有者的邮箱账号。
2. 在数据库中按顺序执行 [001_ledger.sql](db/001_ledger.sql)、[002_account_types.sql](db/002_account_types.sql) 和 [003_books.sql](db/003_books.sql)。备份已有数据库后再应用缺失的迁移。
3. 创建单独的应用数据库角色。将示例中的密码替换为自己的密码，并保持 `finance` schema 在 Supabase Data API 暴露列表之外。

   ```sql
   CREATE ROLE finance_runtime LOGIN NOINHERIT NOBYPASSRLS PASSWORD '<GENERATED_PASSWORD>';
   GRANT USAGE ON SCHEMA finance TO finance_runtime;
   GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA finance TO finance_runtime;
   GRANT UPDATE (name, kind, currency, opened_on, purpose, bank_name, money_market_product,
     summary_mode, monthly_dividend_from, account_version, deleted_at)
     ON finance.accounts TO finance_runtime;
   GRANT UPDATE (revision) ON finance.events TO finance_runtime;
   GRANT UPDATE (name, version, deleted_at) ON finance.books TO finance_runtime;
   ```

4. 参照 [.env.example](.env.example) 设置服务端环境变量和数据库连接。`APP_ORIGIN` 填写 HTTPS 源地址，省略末尾斜杠。数据库使用 TLS 校验证书，必要时设置 `DATABASE_CA_FILE`。
5. 运行 `npm run build` 和 `npm run start`，并用 HTTPS 反向代理访问服务。各设备使用同一账本账号登录。

## 开发

项目使用 Next.js、TypeScript 和 PostgreSQL。本机模式通过 PGlite 运行，云端模式使用 PostgreSQL 和 Supabase Auth。

```sh
npm test           # 运行测试
npm run typecheck  # 检查类型
npm run build      # 构建生产版本
npm run start      # 启动生产版本
```

欢迎提交 Issue 或 Pull Request。报告问题时请注明系统、Node.js 版本和复现步骤，并用示例数据截图。

## 许可证

MyCost 使用 [MIT 许可证](LICENSE)。
