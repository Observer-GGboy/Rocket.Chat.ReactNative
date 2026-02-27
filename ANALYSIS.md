# Rocket.Chat React Native iOS 源码分析报告

> 分析日期：2026-02-27
> 分析目标：为集成 CallKit + LiveKit 提供技术依据
> 仓库：https://github.com/RocketChat/Rocket.Chat.ReactNative
> 本地路径：`/Users/cyrus/Documents/project/corp-office/projects/rc-ios-custom/`

---

## 一、项目概览

### 1.1 技术栈

| 技术 | 版本/类型 | 用途 |
|------|-----------|------|
| **React Native** | 0.79.4 | 跨平台框架 |
| **语言** | TypeScript + JavaScript | 开发语言 |
| **状态管理** | Redux + Redux-Saga | 全局状态和异步逻辑 |
| **导航** | React Navigation | 页面路由 |
| **UI** | React Native + Expo | 组件库 |
| **依赖管理** | CocoaPods | iOS 依赖管理 |
| **最低 iOS 版本** | 15.1 | Info.plist 配置 |

### 1.2 项目结构

```
rc-ios-custom/
├── app/                          # React Native 源码
│   ├── actions/                  # Redux Actions
│   │   └── videoConf.ts          # 视频通话 Action 定义
│   ├── sagas/                    # Redux Sagas
│   │   └── videoConf.ts          # 视频通话业务逻辑
│   ├── reducers/                 # Redux Reducers
│   │   └── videoConf.ts          # 通话状态管理
│   ├── views/                    # 页面组件
│   │   └── JitsiMeetView/        # Jitsi 会议 WebView
│   ├── containers/               # 容器组件
│   │   ├── InAppNotification/
│   │   │   └── IncomingCallNotification/  # 来电 UI
│   │   ├── CallHeader/           # 通话头部组件
│   │   └── Ringer/               # 铃声播放器
│   ├── lib/methods/              # 工具方法
│   │   ├── videoConf.ts          # 视频会议 UI 导航
│   │   └── callJitsi.ts          # Jitsi URL 生成
│   └── services/restApi/         # REST API 封装
├── ios/                          # iOS 原生代码
│   ├── AppDelegate.swift         # 应用入口
│   ├── Info.plist                # iOS 配置（已含 voip/audio 权限）
│   ├── ReplyNotification.swift  # 通知回复处理
│   └── Podfile                   # CocoaPods 依赖配置
└── package.json                  # Node.js 依赖
```

---

## 二、通话模块深度分析

### 2.1 核心文件路径

| 文件路径 | 作用 | 关键点 |
|---------|------|--------|
| `app/actions/videoConf.ts` | 视频/语音通话 Redux Action 定义 | 定义 `initVideoCall`、`acceptCall`、`cancelCall` 等 Action |
| `app/sagas/videoConf.ts` | 视频/语音通话业务逻辑（Saga） | 处理发起通话、接听、挂断、WebSocket 消息 |
| `app/reducers/videoConf.ts` | 通话状态管理（Reducer） | 管理通话列表 `calls` 和 `calling` 状态 |
| `app/lib/methods/videoConf.ts` | 视频会议 UI 导航逻辑 | `videoConfJoin()` 跳转到 JitsiMeetView |
| `app/views/JitsiMeetView/index.tsx` | Jitsi 会议 WebView 组件 | 使用 WebView 加载 Jitsi |
| `app/containers/InAppNotification/IncomingCallNotification/index.tsx` | 来电通知 UI | 自定义来电界面（非系统级） |
| `app/containers/CallHeader.tsx` | 通话头部组件 | 显示对方头像、姓名、音频/视频开关 |
| `app/lib/methods/callJitsi.ts` | Jitsi 会议 URL 生成 | 旧版本服务器的 Jitsi 集成 |

### 2.2 Redux 状态结构

```typescript
// app/reducers/videoConf.ts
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
- `calling`: 正在呼叫中（发起方）
- `accepted`: 已接受（等待对方确认）
- `confirmed`: 已确认（双方连接成功）
- `rejected`: 已拒绝
- `canceled`: 已取消
- `join`: 加入会议
- `end`: 通话结束

### 2.3 通话流程详解

#### 发起通话流程

```
用户点击 HeaderCallButton（电话图标）
    ↓
dispatch(initVideoCall({ mic, cam, direct, rid, uid }))
    ↓
Saga: initCall() (app/sagas/videoConf.ts)
    ↓
调用 API: videoConferenceStart(rid)
    ↓
检查结果:
    - 如果是直连通话 (direct && type === 'direct'):
        → dispatch(setVideoConfCall({ callId, rid, uid, action: 'calling' }))
        → Saga: callUser() (循环通知对方，最多 10 次，每次间隔 3 秒)
        → WebSocket: notifyUser(uid, { action: 'call', params: { uid, rid, callId } })
    - 如果是群组会议:
        → videoConfJoin(callId, cam, mic)
        → 直接跳转 JitsiMeetView
```

**关键代码**（`app/sagas/videoConf.ts`）：
```typescript
function* initCall({ payload: { mic, cam, direct, rid } }: { payload: TCallProps }) {
    yield put(setCalling(true));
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
}
```

#### 来电流程

```
WebSocket 收到消息 (notifyUser(uid, { action: 'call', params: {...} }))
    ↓
dispatch(handleVideoConfIncomingWebsocketMessages({ data }))
    ↓
Saga: handleVideoConfIncomingWebsocketMessages()
    ↓
switch (action):
    case 'call':
        → dispatch(setVideoConfCall({ callId, rid, uid, action: 'call' }))
        → 显示 IncomingCallNotification UI (自定义来电界面)
        → 播放铃声 (Ringer 组件)
    case 'accepted':
        → 更新状态为 'accepted'
        → WebSocket 通知对方
    case 'confirmed':
        → 移除通话记录
        → videoConfJoin(callId, false, true)
        → 跳转 JitsiMeetView
    case 'canceled':
        → 移除通话，隐藏通知
    case 'rejected':
        → showToast('Call_rejected')
        → 取消呼叫
```

**关键代码**（`app/sagas/videoConf.ts`）：
```typescript
function* handleVideoConfIncomingWebsocketMessages({ data }: { data: any }) {
    const { action, params } = data.action;
    const prop = { ...params, action };

    switch (action) {
        case 'call':
            yield call(onDirectCall, prop);  // 显示来电 UI
            break;
        case 'canceled':
            yield call(onDirectCallCanceled, prop);
            break;
        case 'accepted':
            yield call(onDirectCallAccepted, prop);
            break;
        case 'confirmed':
            yield call(onDirectCallConfirmed, prop);  // 跳转 Jitsi
            break;
        // ...
    }
}
```

#### 接听流程

```
用户点击 IncomingCallNotification 的"接听"按钮
    ↓
dispatch(acceptCall({ callId }))
    ↓
Saga: acceptCall()
    ↓
WebSocket: notifyUser(uid, { action: 'accepted', params: { uid, rid, callId } })
    ↓
更新状态为 'accepted'
    ↓
等待对方确认 (循环调用 notifyUser)
    ↓
收到 'confirmed' 消息
    ↓
dispatch(removeVideoConfCall({ callId }))
    ↓
videoConfJoin(callId, false, true)
    ↓
跳转 JitsiMeetView
```

#### 挂断流程

```
用户点击"拒绝"或"挂断"按钮
    ↓
dispatch(cancelCall({ callId }))
    ↓
Saga: cancelCall()
    ↓
找到当前通话记录
    ↓
WebSocket: notifyUser(uid, { action: 'rejected' 或 'canceled' })
    ↓
dispatch(removeVideoConfCall({ callId }))
    ↓
更新状态，隐藏 UI
```

### 2.4 JitsiMeetView 组件分析

**文件**: `app/views/JitsiMeetView/index.tsx`

**实现方式**：
1. 使用 `react-native-webview` 加载 Jitsi 网页
2. 通过 `CookieManager` 设置认证 Cookie (rc_uid, rc_token)
3. 监听 WebView 导航变化，检测会议加入/离开
4. 使用 `expo-keep-awake` 保持屏幕常亮
5. 支持跳转到原生 Jitsi Meet App（通过 URL Scheme）

**关键代码片段**：
```typescript
// 设置认证 Cookie
const setCookies = async () => {
    await CookieManager.set(serverUrl, {
        name: 'rc_uid',
        value: user.id,
        domain: serverUrl.replace(/^https?:\/\//, '').split(':')[0],
        expires: date.toISOString()
    });
    await CookieManager.set(serverUrl, {
        name: 'rc_token',
        value: user.token,
        ...
    });
};

// 加载 Jitsi WebView
<WebView
    source={{ uri: callUrl }}
    headers={{ Cookie: `rc_uid=${user.id}; rc_token=${user.token}` }}
    onNavigationStateChange={onNavigationStateChange}
    ...
/>
```

---

## 三、iOS 原生模块分析

### 3.1 AppDelegate.swift 分析

**文件**: `ios/AppDelegate.swift`

**初始化顺序**：
1. MMKVKeyManager.initialize() - 加密存储初始化
2. FirebaseApp.configure() - Firebase 初始化
3. Bugsnag.start() - 崩溃报告
4. ReplyNotification.configure() - 通知回复处理
5. SSLPinning().migrate() - SSL 证书固定
6. WatchConnection - Apple Watch 连接

**关键点**：
- **没有 CallKit 相关的初始化代码**
- 已经配置了 `voip` 后台模式（Info.plist 中）
- 已经配置了 `audio` 后台模式（Info.plist 中）

### 3.2 Info.plist 权限配置

```xml
<key>UIBackgroundModes</key>
<array>
    <string>audio</string>
    <string>fetch</string>
    <string>voip</string>
</array>

<key>NSMicrophoneUsageDescription</key>
<string>Use your microphone to record audio messages</string>

<key>NSCameraUsageDescription</key>
<string>Take photos to share with other users</string>
```

**现有权限**：
- ✅ `voip` - VoIP 后台模式（CallKit 需要）
- ✅ `audio` - 音频后台模式
- ✅ `NSMicrophoneUsageDescription` - 麦克风权限
- ✅ `NSCameraUsageDescription` - 摄像头权限

**结论**：Info.plist 已包含 CallKit 所需的基础权限，无需修改。

### 3.3 CocoaPods 依赖分析

**文件**: `ios/Podfile`

**关键依赖**：
```ruby
platform :ios, '15.1'
use_expo_modules!
use_react_native!(
    :path => config[:reactNativePath],
    :hermes_enabled => true
)
```

**CallKit 检查**：
```bash
grep -i callkit ios/Podfile.lock
# 无结果
```

**LiveKit 检查**：
```bash
grep -i livekit ios/Podfile.lock
# 无结果
```

**结论**：
- ❌ 没有安装 CallKit SDK（CallKit 是系统框架，无需 Pod）
- ❌ 没有安装 LiveKit iOS SDK
- ⚠️ 需要通过 SPM 添加 LiveKit SDK（Swift Package Manager）

### 3.4 ReplyNotification.swift 分析

**文件**: `ios/ReplyNotification.swift`

**功能**：
- 处理通知回复（REPLY_ACTION）
- 拦截 UNUserNotificationCenter 事件
- 原生发送消息到 Rocket.Chat

**与 CallKit 的关系**：
- 目前只处理文本回复
- **不处理通话相关的通知**
- 可以扩展以处理 CallKit 的来电通知

---

## 四、CallKit 集成可行性分析

### 4.1 现状总结

| 检查项 | 状态 | 说明 |
|--------|------|------|
| CallKit 依赖 | ❌ 未集成 | CallKit 是系统框架，无需 Pod |
| CallKit 代码 | ❌ 无 | 没有任何 CallKit 相关代码 |
| Info.plist voip | ✅ 已配置 | UIBackgroundModes 包含 voip |
| Info.plist audio | ✅ 已配置 | UIBackgroundModes 包含 audio |
| 麦克风权限 | ✅ 已配置 | NSMicrophoneUsageDescription |
| 摄像头权限 | ✅ 已配置 | NSCameraUsageDescription |
| 来电 UI | ❌ 自定义 | 使用 IncomingCallNotification（非系统级） |

### 4.2 集成方案

#### 方案一：原生 CallKit 模块（推荐）

**架构**：
```
React Native (Saga) ──Native Module───► CallKit Manager ──► 系统来电界面
                                   ↓
                            LiveKit Room
```

**实现步骤**：

1. **创建 iOS 原生模块 `RCCallKitManager`**
   - 文件：`ios/RCCallKitManager/RCCallKitManager.swift`
   - 实现 CXProvider 和 CXCallController
   - 暴露以下方法给 React Native：
     - `reportIncomingCall(callId, displayName, callerId)` - 报告来电
     - `reportOutgoingCall(callId, displayName)` - 报告去电
     - `endCall(callId)` - 结束通话
     - `configureAudioSession()` - 配置音频会话

2. **创建 iOS 原生模块 `RCLiveKitManager`**
   - 文件：`ios/RCLiveKitManager/RCLiveKitManager.swift`
   - 集成 LiveKit iOS SDK（通过 SPM）
   - 暴露以下方法给 React Native：
     - `joinRoom(token, roomId)` - 加入房间
     - `leaveRoom()` - 离开房间
     - `toggleMute()` - 切换静音
     - `toggleCamera()` - 切换摄像头

3. **修改 Redux Saga (`app/sagas/videoConf.ts`)**
   - 发起通话时调用 CallKit 报告去电
   - 收到来电时调用 CallKit 报告来电
   - 接听时连接 LiveKit
   - 挂断时断开 LiveKit 并调用 CallKit 结束通话

4. **替换 JitsiMeetView**
   - 创建 `LiveKitCallView` 组件
   - 使用 Native Modules 控制 LiveKit SDK
   - 保留现有的通话 UI 组件（CallHeader 等）

#### 方案二：React Native CallKit 库

**可用库**：
- `react-native-callkeep` - 最流行的 CallKit React Native 库
- 支持 iOS 和 Android
- 需要配置和原生代码桥接

**优缺点**：
- ✅ 避免编写原生代码
- ❌ 可能与 LiveKit 集成不兼容
- ❌ 需要额外的配置和学习成本

**推荐**：使用方案一（原生模块），更灵活且易于调试。

### 4.3 CallKit + LiveKit 集成详细方案

#### 4.3.1 创建 RCCallKitManager

**文件结构**：
```
ios/
├── RCCallKitManager/
│   ├── RCCallKitManager.swift
│   └── RCCallKitManagerBridge.m
```

**核心代码框架**（参考 Knowledge `922bbc1c-bf38-4a14-8087-44b92d5c7e5b`）：

```swift
// RCCallKitManager.swift
import CallKit
import React

@objc(RCCallKitManager)
class RCCallKitManager: NSObject, CXProviderDelegate {
    private var provider: CXProvider?
    private var callController: CXCallController?
    
    @objc static func requiresMainQueueSetup() -> Bool {
        return true
    }
    
    @objc func configure(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        let configuration = CXProviderConfiguration(localizedName: "Rocket.Chat")
        configuration.supportsVideo = true
        configuration.maximumCallGroups = 1
        configuration.maximumCallsPerCallGroup = 1
        
        provider = CXProvider(configuration: configuration)
        provider?.setDelegate(self, queue: nil)
        
        callController = CXCallController()
        
        resolve(true)
    }
    
    @objc func reportIncomingCall(_ callId: NSString, displayName: NSString, callerId: NSString,
                                   resolve: @escaping RCTPromiseResolveBlock,
                                   reject: @escaping RCTPromiseRejectBlock) {
        let uuid = UUID(uuidString: String(callId)) ?? UUID()
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: String(callerId))
        update.localizedCallerName = String(displayName)
        update.hasVideo = true
        
        provider?.reportNewIncomingCall(with: uuid, update: update) { error in
            if let error = error {
                reject("CALL_ERROR", error.localizedDescription, error)
            } else {
                resolve(true)
            }
        }
    }
    
    @objc func endCall(_ callId: NSString, resolve: @escaping RCTPromiseResolveBlock,
                       reject: @escaping RCTPromiseRejectBlock) {
        let uuid = UUID(uuidString: String(callId)) ?? UUID()
        let endCallAction = CXEndCallAction(call: uuid)
        let transaction = CXTransaction(action: endCallAction)
        
        callController?.request(transaction) { error in
            if let error = error {
                reject("CALL_ERROR", error.localizedDescription, error)
            } else {
                resolve(true)
            }
        }
    }
    
    // CXProviderDelegate methods
    func providerDidReset(_ provider: CXProvider) {
        // Provider reset
    }
    
    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        // 用户接听 - 连接 LiveKit
        action.fulfill()
        // 发送事件到 React Native
        RCTDeviceEmitterHelper.sendEvent(withName: "CallAnswered", body: ["callId": action.callUUID.uuidString])
    }
    
    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        // 用户挂断 - 断开 LiveKit
        action.fulfill()
        RCTDeviceEmitterHelper.sendEvent(withName: "CallEnded", body: ["callId": action.callUUID.uuidString])
    }
}
```

#### 4.3.2 创建 RCLiveKitManager

**文件结构**：
```
ios/
├── RCLiveKitManager/
│   ├── RCLiveKitManager.swift
│   └── RCLiveKitManagerBridge.m
```

**LiveKit SDK 集成**：
- 使用 Swift Package Manager 添加依赖
- Package URL: `https://github.com/livekit/client-sdk-swift.git`

**核心代码框架**（参考 Knowledge `922bbc1c-bf38-4a14-8087-44b92d5c7e5b`）：

```swift
// RCLiveKitManager.swift
import LiveKit
import React
import AVFoundation

@objc(RCLiveKitManager)
class RCLiveKitManager: NSObject, RoomDelegate {
    private var room: Room?
    private var audioSession: AVAudioSession?
    
    @objc static func requiresMainQueueSetup() -> Bool {
        return true
    }
    
    @objc func joinRoom(_ token: NSString, roomId: NSString, resolve: @escaping RCTPromiseResolveBlock,
                        reject: @escaping RCTPromiseRejectBlock) {
        let url = URL(string: "wss://livekit.yzrjc.cn")!
        
        room = Room()
        room?.delegate = self
        
        Task {
            do {
                try await room?.connect(url: url, token: String(token))
                resolve(["roomId": String(roomId)])
            } catch {
                reject("CONNECT_ERROR", error.localizedDescription, error)
            }
        }
    }
    
    @objc func leaveRoom(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        Task {
            await room?.disconnect()
            room = nil
            resolve(true)
        }
    }
    
    @objc func toggleMute(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        guard let room = room else {
            reject("NOT_IN_ROOM", "Not in a room", nil)
            return
        }
        
        if let track = room.localParticipant.camera.track as? LocalVideoTrack {
            track.isEnabled.toggle()
            resolve(track.isEnabled)
        }
    }
    
    @objc func toggleCamera(_ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        guard let room = room else {
            reject("NOT_IN_ROOM", "Not in a room", nil)
            return
        }
        
        Task {
            do {
                try await room.localParticipant.setCamera(enabled: !room.localParticipant.isCameraEnabled())
                resolve(room.localParticipant.isCameraEnabled())
            } catch {
                reject("CAMERA_ERROR", error.localizedDescription, error)
            }
        }
    }
    
    // RoomDelegate methods
    func room(_ room: Room, participantDidJoin participant: RemoteParticipant) {
        // 对方加入
        RCTDeviceEmitterHelper.sendEvent(withName: "ParticipantJoined", body: ["participantId": participant.sid])
    }
    
    func room(_ room: Room, participantDidLeave participant: RemoteParticipant) {
        // 对方离开
        RCTDeviceEmitterHelper.sendEvent(withName: "ParticipantLeft", body: ["participantId": participant.sid])
    }
}
```

#### 4.3.3 修改 Redux Saga

**文件**: `app/sagas/videoConf.ts`

**修改点**：

1. **导入 Native Modules**：
```typescript
import { NativeModules, NativeEventEmitter } from 'react-native';
const { RCCallKitManager, RCLiveKitManager } = NativeModules;
const callKitEmitter = new NativeEventEmitter(RCCallKitManager);
```

2. **修改 `initCall` Saga**：
```typescript
function* initCall({ payload: { mic, cam, direct, rid } }: { payload: TCallProps }) {
    yield put(setCalling(true));

    // ... 原有的 API 调用 ...

    if (direct && videoConfResponse.data.type === 'direct') {
        // 调用 CallKit 报告去电
        try {
            yield call(RCCallKitManager.reportOutgoingCall, videoConfResponse.data.callId, user.username, user.id);
        } catch (error) {
            log(error);
        }

        yield call(callUser, {
            rid,
            uid: videoConfResponse.data.calleeId,
            callId: videoConfResponse.data.callId
        });
    }
}
```

3. **修改 `onDirectCall` Saga**：
```typescript
function* onDirectCall(payload: ICallInfo) {
    const calls = yield* appSelector(state => state.videoConf.calls);
    const currentCall = calls.find(c => c.callId === payload.callId);

    if (currentCall) {
        yield put(setVideoConfCall(payload));

        // 调用 CallKit 报告来电
        try {
            const user = yield* call(getUserByUid, payload.uid);
            yield call(RCCallKitManager.reportIncomingCall, payload.callId, user.username, payload.uid);
        } catch (error) {
            log(error);
        }

        // 不再显示 IncomingCallNotification UI，使用系统来电界面
        // EventEmitter.emit(INAPP_NOTIFICATION_EMITTER, { ... }); // 注释掉
    }
}
```

4. **监听 CallKit 事件**：
```typescript
function* listenToCallKitEvents() {
    const channel = eventChannel(emit => {
        const answerSubscription = callKitEmitter.addListener('CallAnswered', (data) => {
            emit({ type: 'ANSWER', callId: data.callId });
        });
        const endSubscription = callKitEmitter.addListener('CallEnded', (data) => {
            emit({ type: 'END', callId: data.callId });
        });

        return () => {
            answerSubscription.remove();
            endSubscription.remove();
        };
    });

    while (true) {
        const action = yield take(channel);
        if (action.type === 'ANSWER') {
            // 连接 LiveKit
            const calls = yield* appSelector(state => state.videoConf.calls);
            const currentCall = calls.find(c => c.callId === action.callId);
            if (currentCall) {
                const token = yield* call(generateLiveKitToken, currentCall.callId);
                yield call(RCLiveKitManager.joinRoom, token, currentCall.callId);
            }
        } else if (action.type === 'END') {
            // 断开 LiveKit
            yield call(RCLiveKitManager.leaveRoom);
            yield put(removeVideoConfCall({ callId: action.callId }));
        }
    }
}

export default function* root(): Generator {
    // ... 原有的 watch ...
    yield fork(listenToCallKitEvents);
}
```

#### 4.3.4 创建 LiveKitCallView 组件

**文件**: `app/views/LiveKitCallView/index.tsx`

**功能**：
- 显示本地/远程视频流
- 音频/视频控制按钮
- 挂断按钮

**代码框架**：
```typescript
import React, { useEffect, useState } from 'react';
import { View, StyleSheet } from 'react-native';
import { NativeModules, NativeEventEmitter } from 'react-native';

const { RCLiveKitManager } = NativeModules;
const liveKitEmitter = new NativeEventEmitter(RCLiveKitManager);

const LiveKitCallView = ({ callId, token }: { callId: string; token: string }) => {
    const [isMuted, setIsMuted] = useState(false);
    const [isCameraEnabled, setIsCameraEnabled] = useState(false);

    useEffect(() => {
        // 加入房间
        RCLiveKitManager.joinRoom(token, callId);

        // 监听参与者事件
        const joinSubscription = liveKitEmitter.addListener('ParticipantJoined', (data) => {
            console.log('Participant joined:', data.participantId);
        });

        return () => {
            RCLiveKitManager.leaveRoom();
            joinSubscription.remove();
        };
    }, [callId, token]);

    const toggleMute = () => {
        RCLiveKitManager.toggleMute((enabled: boolean) => setIsMuted(!enabled));
    };

    const toggleCamera = () => {
        RCLiveKitManager.toggleCamera((enabled: boolean) => setIsCameraEnabled(enabled));
    };

    const endCall = () => {
        RCLiveKitManager.leaveRoom();
        navigation.goBack();
    };

    return (
        <View style={styles.container}>
            {/* 视频流组件（需原生实现） */}
            <View style={styles.controls}>
                <Button onPress={toggleMute} title={isMuted ? 'Unmute' : 'Mute'} />
                <Button onPress={toggleCamera} title={isCameraEnabled ? 'Camera Off' : 'Camera On'} />
                <Button onPress={endCall} title="End Call" />
            </View>
        </View>
    );
};
```

---

## 五、需要修改/新增的文件清单

### 5.1 新增文件

| 文件路径 | 说明 |
|---------|------|
| `ios/RCCallKitManager/RCCallKitManager.swift` | CallKit 原生模块 |
| `ios/RCCallKitManager/RCCallKitManagerBridge.m` | React Native 桥接 |
| `ios/RCLiveKitManager/RCLiveKitManager.swift` | LiveKit 原生模块 |
| `ios/RCLiveKitManager/RCLiveKitManagerBridge.m` | React Native 桥接 |
| `app/views/LiveKitCallView/index.tsx` | LiveKit 通话 UI |
| `app/views/LiveKitCallView/LocalVideoView.tsx` | 本地视频组件 |
| `app/views/LiveKitCallView/RemoteVideoView.tsx` | 远程视频组件 |
| `app/lib/native/RCCallKitManager.ts` | TypeScript 类型定义 |
| `app/lib/native/RCLiveKitManager.ts` | TypeScript 类型定义 |
| `app/lib/services/liveKitToken.ts` | LiveKit Token 生成服务 |

### 5.2 修改文件

| 文件路径 | 修改内容 |
|---------|---------|
| `app/sagas/videoConf.ts` | 集成 CallKit 和 LiveKit 调用 |
| `app/lib/methods/videoConf.ts` | 替换 JitsiMeetView 为 LiveKitCallView |
| `ios/Podfile` | 添加 LiveKit SDK 依赖（如使用 CocoaPods） |
| `ios/AppDelegate.swift` | 初始化 CallKit 和 LiveKit（可选） |
| `ios/RocketChatRN-Bridging-Header.h` | 添加头文件引用 |
| `package.json` | 添加 TypeScript 类型定义依赖 |

### 5.3 配置文件修改

| 文件 | 修改内容 |
|------|---------|
| `ios/RocketChatRN.xcodeproj/project.pbxproj` | 添加新文件到 Xcode 项目 |
| `ios/RocketChatRN.xcodeproj/xcshareddata/xcschemes/RocketChatRN.xcscheme` | 配置构建参数 |

---

## 六、预估工作量

### 6.1 开发阶段

| 阶段 | 任务 | 预估时间 |
|------|------|---------|
| **阶段 1：环境准备** | 添加 LiveKit SDK（SPM） | 0.5 天 |
| | 创建 Native Module 项目结构 | 0.5 天 |
| **阶段 2：CallKit 集成** | 实现 RCCallKitManager | 2 天 |
| | 测试 CallKit 来电/去电 | 1 天 |
| **阶段 3：LiveKit 集成** | 实现 RCLiveKitManager | 2 天 |
| | 实现视频流组件 | 2 天 |
| **阶段 4：业务逻辑修改** | 修改 Redux Saga | 1 天 |
| | 修改视频导航逻辑 | 0.5 天 |
| **阶段 5：测试与优化** | 端到端测试 | 2 天 |
| | 性能优化 | 1 天 |
| **总计** | | **12.5 天** |

### 6.2 风险评估

| 风险 | 影响 | 缓解措施 |
|------|------|---------|
| LiveKit SDK 与 React Native 兼容性 | 高 | 使用官方 React Native SDK 或原生封装 |
| CallKit 权限配置问题 | 中 | 仔细检查 Info.plist 和权限声明 |
| 音频会话冲突 | 高 | 使用 AVAudioSession 配置正确的音频模式 |
| 视频流性能问题 | 中 | 使用硬件加速，优化渲染 |
| 后台运行稳定性 | 高 | 配置正确的 UIBackgroundModes |
| 与现有代码冲突 | 低 | 使用条件编译，保留 Jitsi 作为备选方案 |

---

## 七、参考资源

### 7.1 官方文档

- **Rocket.Chat iOS 客户端**: https://github.com/RocketChat/Rocket.Chat.ReactNative
- **LiveKit iOS SDK**: https://docs.livekit.io/client-sdk-ios/
- **CallKit 文档**: https://developer.apple.com/documentation/callkit
- **React Native Native Modules**: https://reactnative.dev/docs/the-new-architecture/pillar-3-native-modules

### 7.2 内部参考

- **LiveKit Call iOS 项目骨架** (Knowledge `922bbc1c-bf38-4a14-8087-44b92d5c7e5b`)
  - 已实现的 CallKit + LiveKit 架构
  - SwiftUI + CallKit + LiveKit SDK
  - 可复用代码逻辑

- **Rocket.Chat React Native iOS 源码分析** (Knowledge `97aa7ed2-8a10-49b2-a185-20ec6abfd0e4`)
  - 本次分析的详细版本
  - 包含更多代码片段

### 7.3 LiveKit Server 配置

- **LiveKit Server**: `wss://livekit.yzrjc.cn`
- **Token 生成**: 需要在 LiveKit Server 上配置 API Key/Secret
- **Room 管理**: 使用 Rocket.Chat 的 callId 作为 roomId

---

## 八、结论

### 8.1 可行性

| 集成项 | 可行性 | 说明 |
|--------|--------|------|
| CallKit 集成 | ✅ 可行 | 已有 voip 权限，只需实现 Native Module |
| LiveKit 集成 | ✅ 可行 | LiveKit iOS SDK 成熟，有官方文档 |
| 与现有代码集成 | ✅ 可行 | Redux Saga 修改量适中，风险可控 |
| 系统来电界面 | ✅ 可行 | CallKit 提供原生来电体验 |

### 8.2 关键决策

1. **使用原生 Native Module** 而非第三方 React Native 库
   - 更灵活，易于调试
   - 可以直接使用 CallKit 和 LiveKit 官方 SDK

2. **保留 Jitsi 作为备选方案**
   - 使用条件编译或配置开关
   - 如果 LiveKit 集成遇到问题，可以快速回退

3. **CallKit 先于 LiveKit 初始化**
   - 来电时立即显示 CallKit 界面
   - 用户接听后再连接 LiveKit

4. **Token 生成在后端实现**
   - 不在客户端硬编码 API Secret
   - 使用 Rocket.Chat Server 生成 Token

### 8.3 下一步行动

1. **创建 RCCallKitManager 原生模块**
2. **添加 LiveKit SDK 到 Xcode 项目**
3. **创建 RCLiveKitManager 原生模块**
4. **修改 videoConf.ts Saga 集成两个模块**
5. **创建 LiveKitCallView UI**
6. **端到端测试**

---

**报告完成日期**: 2026-02-27
**分析人员**: 筑源（后台开发）
