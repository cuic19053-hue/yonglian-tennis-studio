# 底线制片室 · MT02 网球海报发布前审片

[打开底线制片室](https://cuic19053-hue.github.io/yonglian-tennis-studio/)

选择发球或底线正手样片，或导入获准使用的 JPG / PNG。编辑活动标题、日期、配色后即可导出 1500 × 1000 的海报。导入的照片可选填摄影署名与使用许可，文字会写入 PNG 页脚和审片 JSON。

点击「分析当前照片」查看完整原片上的人体关节及关节缺失、低分和靠近边缘的提示。审片人可标记球拍、肢体或技术动作，修改位置和意见，再确认通过或退回。更改署名、版面、人工标记或审片意见后，需要重新确认。JSON 包含原片信息、模型证据、人工记录及原图左上角起算的归一化坐标。

## 本机运行

使用 Node.js 22.12 或更新版本。开发服务直接读取源文件，编辑后刷新页面即可。

```sh
npm ci
npm run dev
```

打开 [本机工作台](http://127.0.0.1:4188/)。构建和启动发布版使用下列命令。两个服务默认使用 4188 端口，可通过环境变量 PORT 单独设置。

```sh
npm run build
npm start
```

## 识别与静态发布

- 本机回环地址优先调用同源接口 `POST /api/tennis-review`。安装 Swift 的 macOS 使用系统 Vision。接口不可用时，工作台尝试浏览器推理。
- 静态 HTTP(S) 域名从同源目录按需加载 MediaPipe，在浏览器工作线程处理照片。导入的图片和识别结果留在设备上。浏览器需要支持 Worker、OffscreenCanvas 和 WebGL。
- 发布仓库根目录的 `index.html`、`vision-pose/`、`.nojekyll` 和 `SOURCES.md` 即可运行。服务器需以 JavaScript 和 WebAssembly 对应的 MIME 类型提供文件。根目录模型位置也适用于仓库子路径。双击构建的 HTML 可离线手工审片及导出。
- 关节位置只作为审片证据，球拍、动作技术与最终发布决定由人工核对。两张样片的署名与许可随页脚和记录导出。[照片及运行时来源](SOURCES.md)

## 验证

```sh
npm test
npm run build
npm run test:browser
```

浏览器测试使用 Playwright 和 Chromium，可用 CHROME_PATH 指定 Chrome 可执行文件。覆盖上传署名、PNG 导出、原片标记、决策失效、JSON 和真实姿态推理。
