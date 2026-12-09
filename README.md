# Favour — 网址收藏

一个 Chrome 扩展，把散落在浏览器里的网页收藏整理成可检索的资料库。

不用打开书签管理器翻文件夹：点一下图标就收下当前页面，标题、封面和结构化信息自动填好，之后在独立的管理页里搜索、筛选、补全。

**所有数据默认只保存在本机浏览器**，不上传任何服务器。

## 功能

- **一键收藏**：点工具栏图标或右键菜单，自动抓取标题、封面和页面上的结构化字段
- **管理页**：独立标签页，卡片视图、详情面板、分页、关键词搜索
- **多版本合并**：同一个编号的不同版本合成一张卡片，详情里切版本，快捷播放按优先级自动选版本
- **页面角标**：目标站点的列表卡片和详情页标出「已收藏 / 已收藏部分」
- **整理**：标签、最爱、已看标记、集合视图、按人物或系列聚合
- **解析规则**：规则是纯 JSON，可为不同站点分别配置；同一个字段支持多条来源按顺序回退
- **重新刮削**：对已有条目重新跑一遍解析，补齐缺失字段
- **自动备份**：可指定本地文件夹，每天自动导出一次，失败 15 分钟后重试
- **网页播放**：详情面板与卡片上的「播放」用扩展自带的播放器起播，传原网页地址自行解析 HLS；支持本地字幕、时间偏移与样式、雪碧图预览、高光时刻（见下方「网页播放」）
- **可选同步**：把整份收藏推送到自建服务，供移动端读取（见下方「同步」）

## 安装

未上架商店，以开发者模式加载：

1. 下载或克隆本仓库
2. 打开 `chrome://extensions/`，右上角开启「开发者模式」
3. 点「加载已解压的扩展程序」，选择仓库根目录
4. 首次安装会自动打开管理页

需要 Chrome 111 或更高版本（用到 MV3 的 offscreen 文档）。

## 使用

### 收藏

在页面上点扩展图标即可。如果当前站点不在允许范围内，会跳到管理页并提示，可在「收藏范围」里把它加进白名单。

白名单写法：

| 写法 | 含义 |
| --- | --- |
| `example.com` | 该域名及其所有子域名 |
| `example.com/docs` | 仅该路径前缀 |
| `example.com:8080` | 指定端口 |
| `*` | 任意站点 |

### 去重

收藏时先按完整 URL 匹配已有条目；匹配不到时再尝试按解析出的编号字段匹配。所以同一部作品换个镜像地址再收一次，会更新原条目而不是新增一条。

### 多版本

同一个编号的不同版本是**不同的条目**（播放地址不同），但在列表里合并成一张卡片。编号末尾的后缀会被识别成版本标记：

| 编号 | 识别结果 |
| --- | --- |
| `ABC-123` | 默认版本 |
| `ABC-123-SUB` | 带字幕版本 |
| `ABC-123-4K` | 其它版本（4K） |

- 后缀从末尾往前按内置词表剥离，只有全部命中才算版本；`ABC-123-2` 这种末尾是数字的仍然当作独立条目
- 卡片只显示基础编号，版本不额外标注（避免挤占版面）；喜爱、已看、删除都按条目生效，删一张卡片会删掉它的全部版本（可撤销）
- 详情页顶部可以切换版本，标「默认」的那一版是快捷播放会打开的一版
- 快捷播放按优先级选版本：带字幕 > 未删减版 > 默认版本 > 其它（4K 之类）

词表在 `shared/versions.js`，同步网页端和 Android 播放器各有一份等价实现，调整时三处一起改。

## 解析规则

规则通过管理页的「导入规则 JSON…」载入，本仓库不分发站点规则，需要自行准备。也可以在「解析规则」里直接粘贴 JSON 追加。

一条规则由 `matches`（生效范围）和 `fields`（要抓的字段）组成：

```json
{
  "schemaVersion": 1,
  "id": "example-site",
  "name": "Example",
  "version": "1.0.0",
  "matches": ["example.com"],
  "fields": [
    {
      "key": "code",
      "label": "编号",
      "sources": [
        { "type": "label", "rows": ".meta > div", "labels": ["编号", "Code"], "value": "text" },
        { "type": "meta", "property": "og:title", "regex": "^\\s*([A-Za-z0-9]+-\\d+)" },
        { "type": "url", "regex": "/([a-z0-9]+-\\d+)/?$", "upper": true }
      ]
    },
    {
      "key": "cover",
      "label": "封面",
      "sources": [
        { "type": "css", "selector": ".poster", "value": "backgroundImage" },
        { "type": "meta", "property": "og:image" }
      ]
    }
  ]
}
```

### 来源类型

| `type` | 取值位置 |
| --- | --- |
| `meta` | `<meta property="…">` 或 `<meta name="…">` 的 content |
| `label` | 键值对行，按标签文字匹配后取同行的值 |
| `css` | CSS 选择器，可取值 `text` / `attr` / `href` / `linkText` / `backgroundImage` |
| `url` | 当前页面地址 |
| `title` | 页面 `<title>` |
| `derive` | 引用同一条规则里已解析出的其他字段 |
| `constant` | 固定值 |

### 字段处理

- `regex` + `group`：从原文里抽取分组
- `regex` + `replace`：先测试匹配再替换
- `date`：把 `2024/1/5`、`2024年1月5日` 之类统一成 `2024-01-05`
- `upper` / `lower`：大小写转换

`title` 和 `cover` 是保留字段，会单独存；其余字段进入 `extras` 数组，在管理页和客户端按 `key` 展示。

### 收藏角标

规则里可以带一段 `badges`，让扩展在站点的列表卡片和详情页标出收藏状态：

```json
{
  "badges": {
    "list": { "card": ".thumbnail", "anchor": "a[href]", "overlay": ".relative" },
    "detail": { "target": "h1" }
  }
}
```

| 字段 | 含义 |
| --- | --- |
| `list.card` | 列表里的每张卡片 |
| `list.anchor` | 卡片里取播放地址的链接，默认 `a[href]` |
| `list.overlay` | 角标挂在卡片里的哪个元素上，省略则挂到卡片本身 |
| `detail.target` | 详情页把角标插到这个元素后面 |

- 列表卡片左上角显示角标：收藏里有**同一版本**显示「已收藏」，只有**同一编号的其他版本**显示「已收藏部分」
- 版本按 `shared/versions.js` 的规则判断，所以 `ABC-123` 和 `ABC-123-SUB` 都收藏了时，两边的页面都会显示「已收藏」
- 编号从地址末段解析，镜像域名之间也能对上
- 只有带 `badges` 的规则才会注入角标脚本；注入需要该站点的主机权限（和弹窗守卫同一份授权）

### 弹窗守卫

有些站点在开始播放时会弹广告窗。扩展会在**命中任意一条解析规则的站点**上注入 `shared/popup-guard.js`，把这些弹窗挡掉——域名只写在规则里，代码中不写死任何站点。

规则里可以带一段 `guard` 做精确配置：

```json
{
  "guard": { "popPath": "/pop", "blockCrossOrigin": true, "detectForeignUrlWrapper": true }
}
```

| 字段 | 含义 |
| --- | --- |
| `popPath` | 站点把广告包成同域跳板路径（如 `/pop?url=…`）时填它，命中即拦截；留空则不判断 |
| `blockCrossOrigin` | 拦截跨域弹窗，默认 `true` |
| `detectForeignUrlWrapper` | 启发式：同域跳转但参数里塞了外站绝对地址 → 当广告跳板拦掉，默认 `true` |

- **没写 `guard` 也能用**：默认配置就是「拦跨域弹窗 + 广告跳板启发式」，所以老规则导入进来照样生效
- 守卫靠动态注入，需要该站点的常驻主机权限（`activeTab` 只在点击当下有效）：
  - 收藏时会顺手申请一次；
  - 也可以在「更多 → 解析规则」里看到每条规则的守卫状态，点「授权并启用」当场授权并立刻注入到已打开的页面
- 页面加载完成、切回标签页、扩展启动或更新后各补一次注入，重复注入不会重复挂钩
- 自测：`node tools/test-guard.mjs`

`label` 类型支持多语言标签并存，站点改版时通常只需要补一条 `labels`。

## 网页播放

管理页详情面板现在有两个入口：「前往原网页」保持原来的隐私标签页行为；「播放」在扩展自己的标签页里打开播放器。卡片上的播放按钮同样直接起播，点封面/标题仍是打开详情。多版本作品按详情里当前选中的版本播放，卡片按钮按字幕版 > 无码 > 默认的优先级选版。

播放器只接收收藏的**原网页地址**，解析出 HLS 地址后播放。解析规则写在站点 JSON 的 `playback` 段：

```json
{
  "playback": {
    "sourcePatterns": ["([A-Za-z0-9.-]+\\.[A-Za-z]{2,})[^0-9a-fA-F]{0,4}([0-9a-fA-F-]{32,36})[^0-9a-fA-F]{0,4}playlist\\.m3u8"],
    "hostGroup": 1,
    "uuidGroup": 2,
    "masterUrlTemplate": "https://{host}/{uuid}/playlist.m3u8",
    "refererMode": "page-origin",
    "sprite": {
      "enabled": true,
      "anchor": "pic_num",
      "window": 700,
      "frameCountKey": "pic_num",
      "widthKey": "width",
      "heightKey": "height",
      "colsKey": "col",
      "rowsKey": "row",
      "urlTemplate": "https://{host}/{uuid}/seek/_{sheet}.jpg"
    }
  }
}
```

没写 `playback` 时内置一条通用兜底规则（`host + UUID + playlist.m3u8/seek`），和安卓播放器默认规则一致。`refererMode` 支持 `page-origin`（默认）、`page-url`、`none`。

拉流的防盗链头由扩展的 `declarativeNetRequest` session 规则按播放器标签页注入 Referer 与解析规则里的 UA：浏览器禁止脚本直接写这两个头，`fetch` 的 `referrer` 选项对跨源地址也会被忽略。首次播放需要授予站点与 CDN 两个主机的访问权限；错误面板的「授权并重试」可以一次补齐。

播放器支持播放/暂停、进度拖动、音量、倍速、全屏、画中画、本地字幕（srt/vtt/ass/ssa，可设偏移、字号、颜色、背景、位置、加粗）和雪碧图拖拽预览。hls.js 随扩展一起打包，不依赖外网；字幕只存在本机。

控制条上的灯泡按钮是**高光时刻**：没记录时点一下把当前位置记为高光，已经有记录时点一下直接跳过去。同一作品的不同版本共用这一条记录，进度条上会显示琥珀色刻度。顶栏「设置」里可以查看这条高光的时间并删除；要换一个高光，先删除再点灯泡重新记录。

高光会**跨设备同步**到已配置的中间服务：记录/删除后立即推送到所有目标，打开播放器时拉取并按改动时间裁决，离线操作下次打开会补传。服务端 key 是 `SHA256(作品基础编号)` 前 24 位，只存时间点，不存番号原文。

## 同步（可选）

扩展可以把整份快照推送到自建服务，方便手机端或浏览器读取。默认不开启。

- 「同步设置」里可以配置多个目标（地址 + 访问令牌），最多 8 个
- 收藏变化后 1.2 秒防抖自动推送，也可手动点「立即同步」
- 「测试连接」只发 GET，不写入任何数据
- 每个目标独立显示成功/失败，互不影响

服务端只保存最新一份快照，不做版本历史，也不会回写扩展到本地。

## 备份

「备份设置」里选定一个本地文件夹（File System Access API），授权句柄存在 IndexedDB。

- 每天自动导出一次，条目变化不影响触发时间
- 失败后 15 分钟重试
- 导出文件是纯 JSON，可在「导入备份」里恢复

## 目录结构

```
manifest.json          扩展清单
background.js          Service Worker：收藏、菜单、通知、同步调度
background/
  phone-sync.js        推送与连接测试
  actress-avatars.js   按规则补全人物头像
  backup-schedule.js   每日备份定时
manager/               管理页
  manager.html
  manager.js           入口与事件绑定
  views.js             视图切换
  items.js             列表与分页
  pager.js             分页控件
  cards.js             卡片渲染
  detail.js            详情面板
  editor.js            字段编辑
  collections.js       集合视图
  actresses.js         人物视图
  sync.js              同步设置与状态
  backup.js            备份导入导出
  backup-settings.js   备份目录与周期
  scrape.js            重新刮削
  dialogs.js           通用弹窗
  list-tools.js        批量操作
  store.js             本地存储封装
  dom.js / meta.js / selectors.js / keys.js / actions.js
  styles/              样式
shared/                公共模块：字段提取引擎、编号版本解析、弹窗守卫（guard.js + popup-guard.js）、收藏角标（badges.js + badge-index.js + page-badges.js）、白名单匹配、同步目标、备份句柄
icons/
tools/make-icons.mjs   生成图标
tools/test-guard.mjs   弹窗守卫自测（node 直接跑）
```

## 权限

| 权限 | 用途 |
| --- | --- |
| `storage` / `unlimitedStorage` | 保存收藏与规则，收藏量大时不至于写满配额 |
| `scripting` / `activeTab` | 注入解析脚本、页面弹窗守卫与收藏角标（守卫和角标按已授权的主机范围注入） |
| `tabs` | 读取当前标签页地址以完成收藏 |
| `contextMenus` / `notifications` | 右键收藏入口与保存提示 |
| `alarms` | 每日备份与同步重试 |
| `downloads` / `offscreen` | 导出备份文件 |
| `optional_host_permissions` | 按需申请访问范围，默认不预先索取 |

扩展不读取浏览历史。解析脚本只在你主动收藏或重新刮削时注入；弹窗守卫和收藏角标按解析规则在页面加载后注入。

## 隐私与安全

- 收藏、规则、备份元数据都保存在 `chrome.storage.local`，扩展本身没有任何远端服务
- 只有在你配置了同步目标之后，数据才会以整份快照的形式发往你填写的地址
- 访问令牌以明文形式保存在 `chrome.storage`，与他人共用电脑时请注意
- 备份文件夹的访问权限由浏览器授予，可随时在管理页撤销

## 说明

本扩展只负责页面信息的整理与本地存储，不提供、不托管、不代理任何第三方内容。

请仅用于整理你有权访问的页面，并遵守所访问站点的服务条款与所在地法律。使用者需自行承担使用风险。
