# Rocket.Chat React Native iOS 源码分析报告

> 分析日期：2026-02-27
> 分析目标：为集成 CallKit + LiveKit 提供技术依据
> 仓库：https://github.com/RocketChat/Rocket.Chat.ReactNative
> 本地路径：`/Users/cyrus/Documents/project/corp-office/projects/rc-ios-custom/`

---

## 一、项目概览

### 1.1 项目架构

Rocket.Chat React Native 是一个使用 React Native 构建的跨平台即时通讯客户端。

**技术栈**：
- **框架**：React Native 0.79.4
- **语言**：TypeScript + JavaScript
- **状态管理**：Redux + Redux-Saga
- **导航**：React Navigation
- **UI**：React Native + Expo 组件

**项目结构**：
```
rc-ios-custom/
├── app/                    # React Native 源码
│   ├── actions/            # Redux Actions
│   ├── sagas/              # Redux Sagas
│   ├── reducers/           # Redux Reducers
│   ├── views/              # 页面组件
│   ├── containers/         # 容器组件
│   ├── lib/                # 工具库
│   └── stacks/             # 导航栈
├── ios/                    # iOS 原生代码
│   ├── RocketChatRN/       # 主应用
│   ├── NotificationService/ # 通知服务
│   └── ShareRocketChatRN/   # 分享扩展
├── android/                # Android 原生代码
└── node_modules/           # 依赖包
```

---

## 二、视频会议模块分析

### 2.1 核心文件路径

| 文件路径 | 作用 |
|---------|------|
| `app/actions/videoConf.ts` | 视频/语音通话的 Redux Action 定义 |
| `app/sagas/videoConf.ts` | 视频/语音通话的业务逻辑（Saga） |
| `app/reducers/videoConf.ts` | 通话状态管理（Reducer） |
| `app/lib/methods/videoConf.ts` | 视频会议的 UI 导航逻辑 |
| `app/lib/methods/callJitsi.ts` | Jitsi 会议 URL 生成 |
| `app/views/JitsiMeetView/index.tsx` | Jitsi 会议 WebView 组件 |
| `app/containers/InAppNotification/IncomingCallNotification/` | 来电通知 UI |
| `app/containers/CallHeader/` | 通话头部组件 |

### 2.2 Redux 状态结构

**视频会议状态**（`app/reducers/videoConf.ts`）：

```typescript
interface IVideoConf {
    calls: ICallInfo[];      // 当前通话列表
    calling: boolean;        // 是否正在发起通话
}

interface ICallInfo {
    callId: string;          // 通话唯一标识
    rid: string;             // 房间 ID
    uid: string;             // 用户 ID
    action?: 'call' | 'canceled' | 'accepted' | 'rejected' | 'confirmed' | 'join' | 'end' | 'calling';
}
```

**支持的通话状态**：
- `call`: 收到来电
- `calling`: 正在呼叫中
- `accepted`: 已接受（等待对方确认）
- `confirmed`: 已确认（双方连接成功）
- `rejected`: 已拒绝
- `canceled`: 已取消
- `join`: 加入会议
- `end`: 通话结束

### 2.3 通话流程详解

#### 发起通话流程

```
用户点击通话按钮
    ↓
dispatch(initVideoCall({ mic, cam, direct, rid, uid }))
    ↓
Saga: initCall()
    ↓
调用 API: videoConferenceStart(rid)
    ↓
如果是直连通话：
    → dispatch(setVideoConfCall({ callId, rid, uid, action: 'calling' }))
    → Saga: callUser() (循环通知对方)
    → WebSocket: notifyUser(uid, { action: 'call', params: {...} })
    ↓
如果是群组会议：
    → 直接跳转 JitsiMeetView
```

#### 来电流程

```
WebSocket 收到消息
    ↓
dispatch(handleVideoConfIncomingWebsocketMessages({ data }))
    ↓
Saga: handleVideoConfIncomingWebsocketMessages()
    ↓
switch (action):
    case 'call':
        → 显示 IncomingCallNotification UI
        → 播放铃声
    case 'accepted':
        → 更新状态为 'accepted'
    case 'confirmed':
        → 跳转 JitsiMeetView
    case 'canceled':
        → 移除通话，隐藏通知
    case 'rejected':
        → 取消呼叫
```

#### 接听/挂断流程

**接听**：
```
用户点击"接听"
    ↓
dispatch(acceptCall({ callId }))
    ↓
Saga: acceptCall()
    ↓
WebSocket: notifyUser(uid, { action: 'accepted', params: {...} })
    ↓
等待对方确认
    ↓
收到 'confirmed' 消息
    ↓
跳转 JitsiMeetView
```

**挂断**：
```
用户点击"拒绝"或"挂断"
    ↓
dispatch(cancelCall({ callId }))
    ↓
Saga: cancelCall()
    ↓
WebSocket: notifyUser(uid, { action: 'rejected' 或 'canceled' })
    ↓
更新状态，隐藏 UI
```

### 2.4 关键代码片段

#### Saga: 发起通话（`app/sagas/videoConf.ts`）

```typescript
function* initCall({ payload: { mic, cam, direct, rid, uid } }: { payload: TCallProps }) {
    yield put(setCalling(true));

    // 检查服务器版本（是否支持新的视频会议 API）
    const serverVersion = yield* appSelector(state => state.server.version);
    const isServer5OrNewer = compareServerVersion(serverVersion, 'greaterThanOrEqualTo', '5.0.0');

    if (isServer5OrNewer) {
        const videoConfResponse = yield* call(videoConferenceStart, rid);

        if (videoConfResponse.success) {
            if (direct && videoConfResponse.data.type === 'direct') {
                // 直连通话：循环呼叫用户
                yield call(callUser, {
                    rid,
                    uid: videoConfResponse.data.calleeId,
                    callId: videoConfResponse.data.callId
                });
            } else {
                // 群组会议：直接进入 Jitsi
                videoConfJoin(videoConfResponse.data.callId, cam, mic);
            }
        }
    } else {
        // 旧版本：使用 Jitsi
        const sub = yield* call(getSubscriptionByRoomId, rid);
        if (sub) {
            callJitsi({ room: sub, cam });
        }
    }

    yield put(setCalling(false));
}
```

#### Saga: 呼叫用户（`app/sagas/videoConf.ts`）

```typescript
function* callUser({ rid, uid, callId }: { rid: string; uid: string; callId: string }) {
    yield put(setVideoConfCall({ rid, uid, callId, action: 'calling' }));

    // 循环呼叫，最多尝试 10 次，每次间隔 3 秒
    for (let attempt = 1; attempt <= CALL_ATTEMPT_LIMIT; attempt++) {
        if (attempt < CALL_ATTEMPT_LIMIT) {
            const calls = yield* appSelector(state => state.videoConf.calls);
            const currentCall = calls.find(c => c.callId === callId);

            if (!currentCall || currentCall.action !== 'calling') {
                break; // 通话已取消/接受/拒绝
            }

            // 通过 WebSocket 通知对方
            yield call(notifyUser, `${uid}/video-conference`, {
                action: 'call',
                params: { uid: userId, rid, callId }
            });

            yield delay(CALL_INTERVAL); // 等待 3 秒
        } else {
            // 超时取消
            hideActionSheetRef();
            yield call(giveUp, { uid, rid, callId });
            break;
        }
    }
}
```

#### Action: 通话操作（`app/actions/videoConf.ts`）

```typescript
// 发起通话
export function initVideoCall(payload: TCallProps): TInitCallAction {
    return {
        type: VIDEO_CONF.INIT_CALL,
        payload: { mic, cam, direct, rid, uid }
    };
}

// 接受通话
export function acceptCall(payload: { callId: string }): TAcceptCallAction {
    return {
        type: VIDEO_CONF.ACCEPT_CALL,
        payload: { callId }
    };
}

// 取消通话
export function cancelCall(payload: { callId?: string }): TCancelCallAction {
    return {
        type: VIDEO_CONF.CANCEL_CALL,
        payload: { callId }
    };
}
```

---

## 三、UI 组件分析

### 3.1 JitsiMeetView 组件

**文件路径**：`app/views/JitsiMeetView/index.tsx`

**实现方式**：
- 使用 `react-native-webview` 加载 Jitsi 会议页面
- 设置 Cookie 进行身份验证（`rc_uid`, `rc_token`）
- 监听导航状态变化，处理会议结束
- 支持 iOS 的 Jitsi 原生 App 跳转

**关键代码**：

```typescript
const JitsiMeetView = () => {
    const { url, rid, videoConf } = route.params;

    // 设置身份验证 Cookie
    const setCookies = async () => {
        await CookieManager.set(serverUrl, {
            name: 'rc_uid',
            value: user.id
        });
        await CookieManager.set(serverUrl, {
            name: 'rc_token',
            value: user.token
        });
    };

    // 监听 WebView 导航状态
    const onNavigationStateChange = useCallback((webViewState: WebViewNavigation) => {
        const roomId = getRoomIdFromJitsiCallUrl(url);

        // 会议结束或关闭时返回
        if (webViewState.url.includes('close') ||
            (roomId && !webViewState.url.includes(roomId))) {
            goBack();
        }
    }, [goBack, url]);

    return (
        <WebView
            source={{ uri: callUrl }}
            onNavigationStateChange={onNavigationStateChange}
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={isIOS}
        />
    );
};
```

### 3.2 IncomingCallNotification 组件

**文件路径**：`app/containers/InAppNotification/IncomingCallNotification/index.tsx`

**功能**：
- 显示来电 UI（头像、名字、接听/拒绝按钮）
- 播放铃声（使用 `Ringer` 组件）
- 处理接听/拒绝操作
- 支持无障碍访问

**关键代码**：

```typescript
const IncomingCallHeader = ({ callId, avatar, uid, roomName }) => {
    const dispatch = useDispatch();

    const handleAccept = () => {
        setAudio(!audio);
        hideNotification();
        dispatch(acceptCall({ callId })); // 接听
    };

    const handleDecline = () => {
        setAudio(!audio);
        hideNotification();
        dispatch(cancelCall({ callId })); // 拒绝
    };

    return (
        <View style={styles.container}>
            <CallHeader
                title="Incoming_call_from"
                avatar={avatar}
                name={roomName}
                uid={uid}
            />
            <View style={styles.row}>
                <Touchable onPress={handleAccept} style={styles.acceptButton}>
                    <Text>accept</Text>
                </Touchable>
                <Touchable onPress={handleDecline} style={styles.cancelButton}>
                    <Text>decline</Text>
                </Touchable>
            </View>
            {audio && <Ringer ringer={ERingerSounds.RINGTONE} />}
        </View>
    );
};
```

---

## 四、React Native 原生模块桥接

### 4.1 桥接机制

Rocket.Chat 使用以下方式与 iOS 原生代码交互：

1. **React Native 原生模块**：
   - Swift/ObjC 类继承 `NSObject`
   - 使用 `RCT_EXPORT_MODULE()` 导出模块
   - 使用 `RCT_EXPORT_METHOD()` 导出方法

2. **示例**（ReplyNotification）：

```swift
// ios/ReplyNotification.swift
@objc(ReplyNotification)
class ReplyNotification: NSObject, UNUserNotificationCenterDelegate {
    @objc
    public static func configure() {
        let instance = ReplyNotification()
        let center = UNUserNotificationCenter.current()
        center.delegate = instance
    }

    @objc
    func handleReplyAction(_ response: UNNotificationResponse) {
        // 原生逻辑
    }
}
```

3. **JS 端调用**：

```javascript
import { NativeModules } from 'react-native';

const { ReplyNotification } = NativeModules;
ReplyNotification.configure();
```

### 4.2 通知处理

**文件路径**：`ios/ReplyNotification.swift`

**功能**：
- 拦截通知中心的 `REPLY_ACTION`（通知回复）
- 原生处理回复并发送消息
- 其他通知事件转发给 `expo-notifications`

**关键代码**：

```swift
func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
) {
    // 处理 REPLY_ACTION（原生处理）
    if response.actionIdentifier == "REPLY_ACTION" {
        handleReplyAction(response: response, completionHandler: completionHandler)
        return
    }

    // 转发给 expo-notifications
    if let originalDelegate = originalDelegate {
        originalDelegate.userNotificationCenter?(
            center,
            didReceive: response,
            withCompletionHandler: completionHandler
        )
    }
}
```

---

## 五、CallKit 集成方案

### 5.1 现状分析

**当前状态**：
- ✅ Rocket.Chat 已有完整的视频会议框架
- ✅ 已有来电 UI（IncomingCallNotification）
- ✅ 已有 Redux Saga 处理通话逻辑
- ❌ 未集成 CallKit（使用的是自定义 UI）
- ❌ 未集成 LiveKit（当前使用 Jitsi）

### 5.2 集成方案

#### 方案 A：在现有 Jitsi 基础上增加 CallKit

**优点**：
- 最小化改动
- 保留现有 Jitsi 功能
- 用户使用习惯不变

**缺点**：
- Jitsi 和 CallKit 会有冲突（都管理通话）
- Jitsi 使用 WebView，无法完全控制音频会话

**实现步骤**：
1. 创建 iOS 原生模块 `RCCallKitManager`
2. 在收到来电时，调用 CallKit 显示原生来电界面
3. 接听后继续使用 JitsiMeetView

#### 方案 B：替换 Jitsi 为 LiveKit + CallKit（推荐）

**优点**：
- LiveKit 原生支持 CallKit
- 更好的音频质量和低延迟
- 更轻量（不需要 WebView）
- 更可控的通话流程

**缺点**：
- 需要替换整个视频会议实现
- 需要适配 LiveKit 的 API

**实现步骤**：
1. 创建 iOS 原生模块 `RCCallKitManager`
2. 创建 iOS 原生模块 `RCLiveKitManager`
3. 修改 Redux Saga，集成 CallKit 和 LiveKit
4. 替换 JitsiMeetView 为 LiveKit 原生组件

### 5.3 详细集成方案（方案 B）

#### 第一步：创建 iOS 原生模块

**RCCallKitManager.swift**：

```swift
// ios/RCCallKitManager.swift
import CallKit
import React

@objc(RCCallKitManager)
class RCCallKitManager: NSObject, CXProviderDelegate {
    private var provider: CXProvider?
    private var callController: CXCallController?
    private var currentCallUUID: UUID?

    @objc
    static func requiresMainQueueSetup() -> Bool {
        return true
    }

    @objc(configure:)
    func configure(_ resolver: RCTPromiseResolveBlock) {
        let configuration = CXProviderConfiguration(localizedName: "Rocket.Chat")
        configuration.supportsVideo = true
        configuration.supportsHandleType = [.generic]

        provider = CXProvider(configuration: configuration)
        provider?.setDelegate(self, queue: nil)

        callController = CXCallController()

        resolver(nil)
    }

    @objc(reportIncomingCall:callerName:)
    func reportIncomingCall(callId: String, callerName: String, resolver: RCTPromiseResolveBlock) {
        let uuid = UUID()
        currentCallUUID = uuid

        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: callerName)
        update.localizedCallerName = callerName
        update.hasVideo = true

        provider?.reportNewIncomingCall(with: uuid, update: update) { error in
            if let error = error {
                resolver(["success": false, "error": error.localizedDescription])
            } else {
                resolver(["success": true, "callUUID": uuid.uuidString])
            }
        }
    }

    @objc(endCall:)
    func endCall(callId: String, resolver: RCTPromiseResolveBlock) {
        guard let uuid = currentCallUUID else {
            resolver(["success": false, "error": "No active call"])
            return
        }

        let endCallAction = CXEndCallAction(call: uuid)
        let transaction = CXTransaction(action: endCallAction)

        callController?.request(transaction) { error in
            if let error = error {
                resolver(["success": false, "error": error.localizedDescription])
            } else {
                resolver(["success": true])
            }
        }

        currentCallUUID = nil
    }

    // MARK: - CXProviderDelegate

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        // 接听后通知 React Native
        self.sendEvent(withName: "callAnswered", body: ["callId": self.currentCallUUID?.uuidString ?? ""])
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        // 挂断后通知 React Native
        self.sendEvent(withName: "callEnded", body: ["callId": self.currentCallUUID?.uuidString ?? ""])
        action.fulfill()
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        // 音频会话激活
    }

    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        // 音频会话停用
    }
}

// MARK: - RCTBridgeModule

extension RCCallKitManager: RCTBridgeModule {
    func methodName() -> String! {
        return "RCCallKitManager"
    }
}

// MARK: - RCTEventEmitter

extension RCCallKitManager: RCTEventEmitter {
    override func supportedEvents() -> [String]! {
        return ["callAnswered", "callEnded", "callFailed"]
    }
}
```

**RCLiveKitManager.swift**：

```swift
// ios/RCLiveKitManager.swift
import LiveKit
import React

@objc(RCLiveKitManager)
class RCLiveKitManager: RCTEventEmitter {
    private var room: Room?
    private var localParticipant: LocalParticipant?

    @objc
    static func requiresMainQueueSetup() -> Bool {
        return true
    }

    @objc(connectToRoom:token:resolver:)
    func connectToRoom(serverURL: String, token: String, resolver: RCTPromiseResolveBlock) {
        Task {
            do {
                room = Room()
                try await room?.connect(url: serverURL, token: token)

                localParticipant = room?.localParticipant

                resolver([
                    "success": true,
                    "roomName": room?.name ?? ""
                ])
            } catch {
                resolver([
                    "success": false,
                    "error": error.localizedDescription
                ])
            }
        }
    }

    @objc(disconnect:)
    func disconnect(resolver: RCTPromiseResolveBlock) {
        Task {
            await room?.disconnect()
            resolver(["success": true])
        }
    }

    @objc(toggleMicrophone:resolver:)
    func toggleMicrophone(enabled: Bool, resolver: RCTPromiseResolveBlock) {
        Task {
            localParticipant?.setMicrophone(enabled: enabled)
            resolver(["success": true])
        }
    }

    @objc(toggleCamera:resolver:)
    func toggleCamera(enabled: Bool, resolver: RCTPromiseResolveBlock) {
        Task {
            localParticipant?.setCamera(enabled: enabled)
            resolver(["success": true])
        }
    }
}

extension RCLiveKitManager: RCTBridgeModule {
    func methodName() -> String! {
        return "RCLiveKitManager"
    }
}

extension RCLiveKitManager: RCTEventEmitter {
    override func supportedEvents() -> [String]! {
        return ["participantConnected", "participantDisconnected", "trackPublished"]
    }
}
```

#### 第二步：修改 Redux Saga

在 `app/sagas/videoConf.ts` 中集成 CallKit：

```typescript
import { NativeEventEmitter, NativeModules } from 'react-native';

const { RCCallKitManager, RCLiveKitManager } = NativeModules;

// 监听 CallKit 事件
const callKitEmitter = new NativeEventEmitter(RCCallKitManager);

function* handleCallKitEvents() {
    yield takeEvery('callAnswered', function* (event) {
        // 用户接听来电
        const callId = event.callId;
        // 连接 LiveKit
        yield call(connectToLiveKitRoom, callId);
    });

    yield takeEvery('callEnded', function* (event) {
        // 用户挂断通话
        yield call(disconnectLiveKitRoom);
    });
}

function* onDirectCall(payload: ICallInfo) {
    const calls = yield* appSelector(state => state.videoConf.calls);

    // 调用 CallKit 显示原生来电界面
    yield call(
        [RCCallKitManager, 'reportIncomingCall'],
        payload.callId,
        payload.uid
    );
}
```

#### 第三步：创建 LiveKit 通话视图

创建新的 LiveKit 通话视图（替代 JitsiMeetView）：

```typescript
// app/views/LiveKitCallView/index.tsx
import React, { useEffect } from 'react';
import { View, Text, TouchableOpacity } from 'react-native';
import { useAppSelector } from '../../lib/hooks/useAppSelector';

const LiveKitCallView = ({ callId, serverURL, token }) => {
    const [connected, setConnected] = useState(false);

    useEffect(() => {
        // 连接到 LiveKit 房间
        RCLiveKitManager.connectToRoom(serverURL, token, (response) => {
            if (response.success) {
                setConnected(true);
            }
        });

        // 监听 LiveKit 事件
        const subscription = new NativeEventEmitter(RCLiveKitManager)
            .addListener('participantConnected', (data) => {
                console.log('Participant connected:', data);
            });

        return () => subscription.remove();
    }, [callId]);

    const handleEndCall = () => {
        RCLiveKitManager.disconnect((response) => {
            if (response.success) {
                navigation.goBack();
            }
        });
    };

    return (
        <View style={styles.container}>
            <Text style={styles.status}>
                {connected ? '通话中' : '连接中...'}
            </Text>
            <TouchableOpacity style={styles.endButton} onPress={handleEndCall}>
                <Text style={styles.endButtonText}>挂断</Text>
            </TouchableOpacity>
        </View>
    );
};
```

---

## 六、关键决策点

### 6.1 Jitsi vs LiveKit

| 特性 | Jitsi | LiveKit |
|-----|-------|---------|
| 实现方式 | WebView（浏览器） | 原生 SDK |
| CallKit 集成 | 困难（冲突） | 原生支持 |
| 音频质量 | 较好 | 更优（WebRTC） |
| 延迟 | 较高 | 更低 |
| 资源占用 | 较高（WebView） | 较低 |
| 自定义能力 | 有限 | 高 |
| AI Agent 集成 | 不支持 | 原生支持 |

**推荐**：使用 LiveKit，因为它对 AI Agent 场景有更好的支持。

### 6.2 CallKit 集成时机

| 时机 | 优点 | 缺点 |
|-----|------|------|
| 来电时立即显示 CallKit | 系统级体验 | 需要处理拒绝/超时逻辑 |
| 用户接听后再连接 LiveKit | 连接更可靠 | 有接听但连接失败的风险 |
| 先连接 LiveKit 再显示 CallKit | 用户体验好 | 后台连接可能被系统限制 |

**推荐**：来电时立即显示 CallKit，接听后再连接 LiveKit。

### 6.3 通话状态管理

**现有架构**：
- Redux Store 管理通话状态
- Saga 处理异步逻辑
- WebSocket 实时同步

**新架构建议**：
- 保留 Redux Store（用于 UI 状态）
- 增加原生模块（处理 CallKit 和 LiveKit）
- 通过事件桥接通信

---

## 七、实施路线图

### 阶段一：基础准备（1-2 天）
- [ ] 阅读完整 Rocket.Chat 源码
- [ ] 安装 LiveKit iOS SDK
- [ ] 创建测试 LiveKit 服务器环境
- [ ] 配置 Rocket.Chat 开发环境

### 阶段二：原生模块开发（3-5 天）
- [ ] 创建 `RCCallKitManager` 模块
- [ ] 创建 `RCLiveKitManager` 模块
- [ ] 实现基本连接逻辑
- [ ] 测试原生模块功能

### 阶段三：React Native 集成（3-5 天）
- [ ] 修改 `videoConf.ts` Saga
- [ ] 集成 CallKit 调用
- [ ] 创建 `LiveKitCallView` 组件
- [ ] 更新路由配置

### 阶段四：测试与优化（3-5 天）
- [ ] 单元测试（Saga、Reducer）
- [ ] 集成测试（原生模块 + RN）
- [ ] 真机测试（CallKit 来电）
- [ ] 性能优化

### 阶段五：文档与部署（1-2 天）
- [ ] 更新技术文档
- [ ] 编写集成指南
- [ ] 准备上线检查清单

---

## 八、风险与挑战

### 8.1 技术风险

| 风险 | 影响 | 缓解措施 |
|-----|------|---------|
| CallKit 冲突 | 高 | 正确处理音频会话，避免与 Jitsi 冲突 |
| LiveKit 集成复杂度 | 中 | 分阶段实施，先实现最小可行版本 |
| WebSocket 通信不稳定 | 中 | 增加重连机制和错误处理 |
| iOS 系统限制 | 中 | 充分测试后台运行和推送 |

### 8.2 业务风险

| 风险 | 影响 | 缓解措施 |
|-----|------|---------|
| 现有功能回归 | 高 | 保留 Jitsi 作为备选方案 |
| 用户体验变化 | 中 | 逐步迁移，提供设置选项 |
| 兼容性问题 | 中 | 支持旧版本，逐步淘汰 |

---

## 九、参考资料

### 9.1 官方文档
- [Rocket.Chat React Native](https://github.com/RocketChat/Rocket.Chat.ReactNative)
- [LiveKit iOS SDK](https://docs.livekit.io/client-sdk-ios/)
- [CallKit Documentation](https://developer.apple.com/documentation/callkit)
- [React Native Native Modules](https://reactnative.dev/docs/native-modules-ios)

### 9.2 关键代码位置

| 功能 | 文件路径 |
|-----|---------|
| 通话 Action | `app/actions/videoConf.ts` |
| 通话 Saga | `app/sagas/videoConf.ts` |
| 通话 Reducer | `app/reducers/videoConf.ts` |
| Jitsi 视图 | `app/views/JitsiMeetView/index.tsx` |
| 来电通知 | `app/containers/InAppNotification/IncomingCallNotification/index.tsx` |
| 通知处理 | `ios/ReplyNotification.swift` |

---

## 十、总结

Rocket.Chat React Native 拥有完善的视频会议架构，使用 Redux + Saga 管理状态，Jitsi 作为视频会议提供方。当前没有集成 CallKit，来电 UI 是自定义的 React Native 组件。

**推荐集成方案**：
1. 创建 iOS 原生模块 `RCCallKitManager` 和 `RCLiveKitManager`
2. 修改现有 `videoConf.ts` Saga，集成 CallKit 来电逻辑
3. 替换 JitsiMeetView 为 LiveKit 原生组件
4. 保留 Redux Store 管理状态，通过事件桥接与原生模块通信

**预期收益**：
- ✅ 系统级来电体验（CallKit）
- ✅ 更好的音视频质量（LiveKit）
- ✅ 支持 AI Agent 场景
- ✅ 更低的资源占用

**下一步**：开始实施阶段二（原生模块开发）。
