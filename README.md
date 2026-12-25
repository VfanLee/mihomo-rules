# mihomo-rules

适用于 3X-UI 的 Mihomo 分流规则配置。

## 使用

1. 打开面板设置中的 **Clash / Mihomo**，开启“启用路由”，在“全局路由规则”中填入：

   ```text
   https://raw.githubusercontent.com/VfanLee/mihomo-rules/main/routing.yaml
   ```

   > 也可以复制 [routing.yaml](./routing.yaml) 的内容，直接粘贴到输入框。

2. 保存并按提示重启面板。
3. 在 Clash Verge Rev 中更新面板的 Mihomo 订阅，使用规则模式。

规则来自 [MetaCubeX/meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat)，每天更新。
