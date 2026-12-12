## gfe-login-fix

## 作者:GOBYFOX1225

## 作者联系方式 : gobyfox1225@outlook.com

## 作者B站: https://bilibili.com/space/1044391482

## 工具演示视频 : https://bilibili.com/video/BV1U5ywz2Egv

## 工具介绍

修复 GeForce Experience 3.18.x 内嵌 Chromium 67 因缺少现代 JS API ,导致登录页不显示问题

本地启动 HTTPS 反代并通过 hosts 将 login.nvgs.nvidia.cn / login.nvgs.nvidia.com 指向 127.0.0.1,原样转发登录流量至 NVIDIA 官方服务器,仅在 text/html 响应中注入 shim.js 补齐缺失接口

gfe-login-fix_amd64.exe 自带运行环境,不用装 Node.js,注意 gfe-login-fix_amd64.exe 和 shim.js 要放在同一个文件夹里用

## 问题是如何形成?

因为内嵌的旧版浏览器内核缺少现代 JS API (如 globalThis queueMicrotask Array.prototype.flat Object.fromEntries Promise.allSettled 等)

导致登录页脚本一执行就报错崩溃,网络或缓存调整也无济于事

用本地HTTPS反代

通过 hosts 将 login.nvgs.nvidia.cn/login.nvgs.nvidia.com 指向 127.0.0.1 接管请求

在本机 443 端口配置受系统信任的对应证书搭建 HTTPS 转发,经公共 DNS 查出真实服务器 IP 并保留原始 Host 头把流量转给 NVIDIA 官方服务器(遇异常或不通时换下一个 IP 重试)

同时向上游禁用压缩,仅对 text/html 响应在 `<meta charset>` 之后注入补齐缺失接口的兼容脚本以避免挤出编码探测导致乱码,其余请求和资源原样转发

让登录页脚本正常跑通,从而解决问题

## 如何使用?

右键 gfe-login-fix_amd64.exe 选择 以管理员身份运行

选 1 安装 安装 gfe-login-fix 相关内容,需要 Administrator 权限

选 2 启动代理 平时不用管,装完开机自启后代理开机就自己在后台跑着,只有在自启没跑起来或被手动关掉时才需要用它启动,登录 GeForce Experience 期间保持它开着

选 3 自检 检查有没有装好

选 4 卸载 把与 gfe-login-fix 的相关内容删除,需要 Administrator 权限

选 0 退出 退出工具

自检会输出这些内容:

- 两个登录域名分别用 系统 dns 和 公共 dns 解析出来的 ip
- 代理返回的 http 状态码和响应大小
- 补丁有没有注入成功,对应提示为 补丁注入正常 / 补丁没有注入进去
- 代理没在运行时会提示 先在菜单里选 2 启动它

安装会生成一个自签证书并加入系统信任 写入 hosts(会先备份一份 hosts.gfe-login-fix.bak) 再建一个开机自启的计划任务 装完以后代理开机就在后台跑着 登录 GeForce Experience 时直接登录就行 平时不用管

如果开机自启创建失败(装的时候会提示) 以后每次登录前手动选 2 启动代理 登录完再关掉

## 如何编译?

main.js 是主程序 shim.js 是注入用的补丁脚本 去 https://bun.sh 下载安装 Bun 装完在这个文件夹打开 cmd 输入 `bun build main.js --compile --outfile gfe-login-fix_amd64.exe`,这样就会生成新的 gfe-login-fix_amd64.exe

shim.js 不用编译,和 gfe-login-fix_amd64.exe 在同目录下即可

## 有无注意事项?

代理软件规则:Clash / v2rayN 等的 TUN / Fake-IP 模式可能劫持登录域名或返回 198.18.x.x,需将 `*.nvgs.nvidia.cn` / `*.nvidia.com` 设为直连,或登录时暂时关闭 TUN

443 端口冲突:本地反代需占用 443 端口,若启动报错请排查占用 443 的程序

HTML 注入位置与编码:shim.js 须放在 `<meta charset>` 之后,且上游请求禁用压缩(accept-encoding: identity),避免挤出编码探测窗口导致乱码

Host 头不可丢:转发必须保留原始 Host 头,否则 CDN 会返回 403

安全边界:仅改写 text/html 的 shim.js 注入部分,凭据直达 NVIDIA 官方服务器;证书仅覆盖上述两个域名并限本机使用

## 有无成功先例?

已验证:GeForce Experience 3.18.0.94(简体中文,login.nvgs.nvidia.cn) + GeForce GTX 770M 3GB / Windows 10 22H2 AMD64;理论适用内嵌 Chromium < 71 的 3.16~3.19 版本
